import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve,relative,dirname} from 'node:path';
import ts from 'typescript';
import {routes} from './routes.mjs';
import {createTypeSchemas} from './type-schema.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');process.chdir(root);
const read=p=>readFileSync(resolve(root,p),'utf8');
const put=(p,s)=>{mkdirSync(dirname(resolve(root,p)),{recursive:true});writeFileSync(resolve(root,p),p.endsWith('.md')?s.trimEnd()+'\n':s)};
const files=[
 'shared/v2/index.ts','off-chain/sdk/src/v2/codecs.ts','off-chain/sdk/src/v2/client.ts',
 'off-chain/sdk/src/v2/cli.ts','off-chain/sdk/src/v2/mcp.ts','off-chain/sdk/src/v2/remote-mcp.ts','off-chain/sdk/src/v2/commerce.ts','off-chain/sdk/src/v2/recovery.ts',
 'off-chain/org/src/base/http.ts','off-chain/org/src/base/rbac.ts','off-chain/org/src/base/credentials.ts','off-chain/org/src/base/projection.ts',
 'off-chain/org/src/treasury/service.ts','off-chain/org/src/treasury/allocations.ts','off-chain/org/src/treasury/expenses.ts',
 'off-chain/payroll/index.ts','off-chain/payroll/tx.ts','off-chain/payroll/vesting.ts','off-chain/payroll/consent.ts','off-chain/payroll/treasury.ts',
 'off-chain/rewards/src/index.ts','off-chain/rewards/src/crypto.ts','off-chain/rewards/src/integration/tx.ts','off-chain/rewards/src/integration/treasury.ts',
 'off-chain/governance/index.ts','off-chain/governance/governance.ts','off-chain/governance/recovery.ts',
 'off-chain/web/src/v2/owner-tx.ts','off-chain/web/src/v2/recovery.ts','off-chain/commerce/src/v2/owner-auth.ts','off-chain/commerce/src/v2/http.ts'
];
const trees=new Map(files.map(p=>[p,ts.createSourceFile(p,read(p),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS)]));
const schemas={},defs=new Map();
const obj=(properties,required=Object.keys(properties),closed=true)=>({type:'object',properties,required,additionalProperties:!closed});
const str={type:'string'};
const uint={type:'string',pattern:'^(0|[1-9][0-9]{0,18})$',description:'Canonical decimal uint63, <= 9223372036854775807; checked by runtime bigint comparison.'};
const pos={...uint,pattern:'^[1-9][0-9]{0,18}$'};
const hash={type:'string',pattern:'^[a-f0-9]{64}$'},key={type:'string',pattern:'^[a-f0-9]{56}$'};
const uuid={type:'string',pattern:'^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'};
const ref=n=>({'$ref':'#/components/schemas/'+n});
for(const [p,prefix] of [['shared/v2/index.ts',''],['off-chain/sdk/src/v2/codecs.ts','sdk.']]){
 const tree=trees.get(p);
 for(const s of tree.statements)if(ts.isVariableStatement(s))for(const d of s.declarationList.declarations)if(ts.isIdentifier(d.name)&&d.initializer)defs.set(prefix+d.name.text,{node:d.initializer,prefix,p});
}
const known={amount:uint,positive:pos,'sdk.positiveAmount':pos,'sdk.hexHash':hash,'sdk.hexKey':key,'sdk.uuidV4':uuid,'sdk.strictBool':{type:'boolean'},'sdk.strictPlainJsonObject':{type:'object',additionalProperties:true},'sdk.pageCursor':str,'sdk.evenHex':{type:'string',pattern:'^(?:[a-f0-9]{2})*$'},'sdk.utxoRef':{type:'string',pattern:'^[a-f0-9]{64}#(0|[1-9][0-9]{0,4})$'},'sdk.addressHex':{type:'string',pattern:'^(?:[a-f0-9]{2}){29,128}$'}};
Object.assign(schemas,known);
function regex(n){const raw=n.getText();return raw.startsWith('/')?raw.slice(1,raw.lastIndexOf('/')):''}
function shape(n,prefix){if(!n||!ts.isObjectLiteralExpression(n))return {};return Object.fromEntries(n.properties.filter(x=>ts.isPropertyAssignment(x)||ts.isShorthandPropertyAssignment(x)).map(x=>[x.name.getText().replace(/^['"]|['"]$/g,''),expr(ts.isShorthandPropertyAssignment(x)?x.name:x.initializer,prefix)]))}
function ensure(name){
 if(schemas[name])return ref(name);
 if(known[name]){schemas[name]=known[name];return ref(name)}
 const d=defs.get(name);if(!d)return {description:'Source type/decoder '+name+'; see generated source interface reference.','x-source-type':name};
 schemas[name]={};schemas[name]={...expr(d.node,d.prefix),'x-source':d.p};return ref(name);
}
function expr(n,prefix=''){
 if(!n)return {};
 if(ts.isIdentifier(n))return ensure(prefix+n.text);
 if(ts.isPropertyAccessExpression(n)&&n.expression.getText()==='c')return ensure(n.name.text);
 if(ts.isParenthesizedExpression(n))return expr(n.expression,prefix);
 if(ts.isCallExpression(n)){
 const fn=n.expression.getText(),a=n.arguments;
 if(['record','strictRecord'].includes(fn))return obj(shape(a[0],prefix));
 if(fn==='strictObject')return obj({...shape(a[0],prefix),...shape(a[1],prefix)},Object.keys(shape(a[0],prefix)));
 if(['list','strictList'].includes(fn))return {type:'array',items:expr(a[0],prefix),maxItems:Number(a[1]?.getText()??100),minItems:Number(a[2]?.getText()??0)};
 if(['maybe','strictMaybe'].includes(fn))return {anyOf:[expr(a[0],prefix),{type:'null'}]};
 if(['choice','strictChoice'].includes(fn)&&a.every(ts.isStringLiteral))return {type:'string',enum:a.map(x=>x.text)};
 if(['text','strictText'].includes(fn)&&a[0]&&ts.isRegularExpressionLiteral(a[0]))return {type:'string',pattern:regex(a[0])};
 }
 if(n.getText()==='bool')return {type:'boolean'};
 return {description:'Validated by source decoder; additional semantic constraints apply.','x-source-decoder':n.getText()};
}
schemas.bool={type:'boolean'};
schemas.asset=obj({policy:{type:'string',pattern:'^(?:[a-f0-9]{56})?$'},name:{type:'string',pattern:'^(?:[a-f0-9]{2}){0,32}$'}});
schemas.intent={...expr(defs.get('rawIntent').node),description:'direct requires null resource and quoteId; x402/merchant require non-null resource and quoteId.'};
for(const n of ['scope','state','envelope','preview','operation','receipt','lock','pool','owners','grant','settings','rules','point'])ensure(n);
// Action schema comes directly from the shared action decoder map.
const acts=defs.get('actions').node;
schemas.Action={oneOf:acts.properties.map(p=>{const s=expr(p.initializer);return {...s,properties:{name:{const:p.name.getText()},...s.properties},required:['name',...s.required]}})};
schemas.action=ref('Action');
schemas.Failure=obj({code:{type:'string',enum:['INVALID','AUTH','SCOPE','ABSENT','CONFLICT','POLICY','STALE','UNKNOWN']},op:{anyOf:[uuid,{type:'null'}]},retryable:{type:'boolean'}});
schemas.PaymentRequest=obj({intent:ref('intent'),digest:hash});schemas.Page=obj({items:{type:'array',items:{}},next:{anyOf:[str,{type:'null'}]}});
// Decode record field lists in runtime validators. Preserve exact source, including semantic validators.
const bodies=new Map();
for(const [p,tree]of trees){
 function walk(n){
 if(ts.isCallExpression(n)&&['assertPlainRecord','closedObject'].includes(n.expression.getText())&&n.arguments[1]&&ts.isArrayLiteralExpression(n.arguments[1])){
 const a=n.arguments,allowed=a[1].elements.filter(ts.isStringLiteral).map(x=>x.text);
 const required=a[2]&&ts.isArrayLiteralExpression(a[2])?a[2].elements.filter(ts.isStringLiteral).map(x=>x.text):allowed;
 const label=a[3]&&ts.isStringLiteral(a[3])?a[3].text:null;
 if(label){let owner=n;while(owner.parent&&!ts.isFunctionDeclaration(owner))owner=owner.parent;
 const text=owner.getText();
 const properties=Object.fromEntries(allowed.map(k=>{
  let schema={};
  const escaped=k.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const match=text.match(new RegExp('(assert[A-Za-z0-9]+)\\(body\\.'+escaped+'(?:,|\\))'));
  if(match){const fn=match[1];if(/Uuid/.test(fn))schema=uuid;else if(/Hex32/.test(fn))schema=hash;else if(/KeyHex|Hex56/.test(fn))schema=key;else if(/PositiveAmount/.test(fn))schema=pos;else if(/Amount/.test(fn))schema=uint;else if(/Asset/.test(fn))schema=ref('asset');else if(/Ref/.test(fn))schema=ensure('ref');else schema={...str,'x-validator':fn};}
  return [k,schema];
 }));
 bodies.set(label,{...obj(properties,required),'x-source':p,'x-source-validator':ts.isFunctionDeclaration(owner)?owner.name?.getText()??label:label});
 }
 }
 ts.forEachChild(n,walk);
 }walk(tree);
}
for(const [n,s]of bodies)if(!schemas[n])schemas[n]=s;
// Shared SDK record decoders define transport contracts; response functions normalize compatible shapes.
for(const [name]of defs)if(name.startsWith('sdk.')&&name.endsWith('Schema'))ensure(name);
schemas['sdk.orgEnrollmentRequestSchema']=ensure('sdk.enrollmentRequestSchema');
schemas['sdk.orgEnrollmentResponseSchema']={oneOf:[ensure('sdk.orgCreateResponseSchema'),ensure('sdk.enrollmentResponseSchema')]};
schemas['sdk.vaultManifestPageSchema']=obj({items:{type:'array',items:ensure('sdk.vaultManifestSchema'),maxItems:100},next:{anyOf:[str,{type:'null'}]}},['items']);
schemas.VaultPageWrite={oneOf:[ensure('sdk.registerVaultRequestSchema'),ensure('sdk.pageMetadataUpsertRequestSchema')]};
schemas.MemberPageWrite={oneOf:[ensure('sdk.addMemberRequestSchema'),ensure('sdk.pageMetadataUpsertRequestSchema')]};
schemas.MerchantPageWrite={oneOf:[ensure('sdk.registerMerchantRequestSchema'),ensure('sdk.pageMetadataUpsertRequestSchema')]};
schemas.proposal={oneOf:[schemas.proposal,obj({...schemas.proposal.properties,digest:hash},['digest','action','expiry'])]};
schemas.projectRequest=obj({scope:ref('scope'),event:{type:'string'},version:uint,op:ref('operation')});
schemas.projectBatch=obj({events:{type:'array',minItems:1,maxItems:100,items:ref('projectRequest')}});
schemas.SessionRequest=obj({token:{type:'string',pattern:'^wph2\\.'}});
schemas.NodeSubmitRequest=obj({signedTxCborHex:{type:'string',pattern:'^(?:[0-9a-fA-F]{2})+$'}},['signedTxCborHex'],false);
schemas.MerchantOrderRequest=obj({tx:hash,signedTxBase64:{type:'string',maxLength:Number(read('off-chain/commerce/src/v2/codec.ts').match(/MAX_TX_BASE64 = ([0-9]+)/)[1])}},['tx']);
schemas.OwnerChallengeRequest=obj({scope:ensure('scope'),ownerKeyHash:key,origin:str},['scope','ownerKeyHash']);
schemas.OwnerProof={oneOf:[obj({scheme:{const:'ed25519'},nonce:str,publicKeyHex:str,signatureHex:str}),obj({scheme:{const:'cip30-cose'},nonce:str,coseKeyHex:str,coseSign1Hex:str})]};
schemas.OwnerReceiptListRequest=obj({scope:ensure('scope'),proof:ref('OwnerProof'),origin:str,limit:{type:'integer',minimum:1,maximum:200}},['scope','proof']);
schemas.OwnerReceiptRequest=obj({network:hash,proof:ref('OwnerProof'),origin:str},['network','proof']);
schemas.FacilitatorEnvelope=obj({x402Version:{const:2},paymentPayload:{type:'object'},paymentRequirements:{type:'object'}});
schemas.JsonRpcRequest={type:'object',properties:{jsonrpc:{const:'2.0'},id:{type:['string','number','null']},method:{enum:['initialize','ping','tools/list','tools/call']},params:{type:'object'}},required:['jsonrpc','method'],additionalProperties:true};
// Exact owner input properties come from TypeScript declarations; referenced provider types stay explicit.
function typeSchema(n){
 if(!n)return {};
 if(n.kind===ts.SyntaxKind.StringKeyword)return str;if(n.kind===ts.SyntaxKind.BooleanKeyword)return {type:'boolean'};if(n.kind===ts.SyntaxKind.NumberKeyword)return {type:'number'};
 if(ts.isLiteralTypeNode(n)){if(ts.isStringLiteral(n.literal))return {const:n.literal.text};if(n.literal.kind===ts.SyntaxKind.NullKeyword)return {type:'null'};}
 if(ts.isUnionTypeNode(n))return {anyOf:n.types.map(typeSchema)};
 if(ts.isArrayTypeNode(n))return {type:'array',items:typeSchema(n.elementType)};
 if(ts.isTypeOperatorNode(n))return typeSchema(n.type);
 if(ts.isTypeLiteralNode(n))return obj(Object.fromEntries(n.members.filter(ts.isPropertySignature).map(m=>[m.name.getText(),typeSchema(m.type)])),n.members.filter(m=>ts.isPropertySignature(m)&&!m.questionToken).map(m=>m.name.getText()),false);
 const name=n.getText();const names={Scope:'scope',Read:'Read',State:'state',Action:'Action',Draft:'Draft',Witness:'Witness'};
 return names[name]?ref(names[name]):{'x-typescript':name,description:'Source type '+name+'; see developer/interfaces.md.'};
}
schemas.Read=obj({state:ref('state'),ref:ensure('ref'),point:ensure('point'),confidence:{enum:['pending','confirmed','stale']}});
schemas.Draft=obj({preview:ref('preview'),bodyHex:str,bodyHash:hash});schemas.Witness=obj({bodyHash:hash,witnessSetHex:str});
for(const [p,tree]of trees)for(const s of tree.statements)if(ts.isTypeAliasDeclaration(s)&&['BuildOwnerUnsignedTxInput','PublishOwnerCoreScriptInput','ReadOwnerVaultInput','AssembleOwnerSignedTxInput','WebRecoveryPlanInput'].includes(s.name.text))schemas[s.name.text]={...typeSchema(s.type),'x-source':p};
const inferResponse=createTypeSchemas([...files,'off-chain/org/src/treasury/reports.ts','off-chain/org/src/treasury/reconciliation.ts'],schemas);
const responseFunctions={
 'departments': ['allocations','listDepartments','upsertDepartment'],
 'pools':['allocations','listBudgetPools','upsertBudgetPool'],
 'allocations':['allocations','listAllocations','requestAllocation'],
 'expense-policies':['expenses','listExpensePolicies','upsertExpensePolicy'],
 'expenses/evaluate':['expenses',null,'evaluateExpensePolicy'],
 'expenses':['expenses','listExpenses','submitExpense'],
 'history':['reconciliation','getIndependentTreasuryHistory'],
 'internal-audit':['reconciliation','verifyInternalNetZero'],
 'reports':['reports','generateTreasuryReport'],
 'available':['allocations','getAvailableTreasury'],
 'accounting':['reconciliation','getVaultTreasuryAccounting'],
 'reconcile':['reconciliation',null,'reconcileTreasuryState'],
 'allocations/confirm':['allocations',null,'confirmAllocation'],
 'allocations/{allocationId}/submit':['allocations',null,'submitAllocationWithEngine'],
 'allocations/{allocationId}/cancel':['allocations',null,'cancelAllocation'],
 'expenses/{expenseId}/approve':['expenses',null,'approveExpense'],
 'expenses/{expenseId}/reject':['expenses',null,'rejectExpense'],
 'expenses/{expenseId}/dispute':['expenses',null,'disputeExpense'],
 'expenses/{expenseId}/reconcile':['expenses',null,'reconcileExpense']
};
for(const route of routes){
 const effective=route.upstream??route.service;
 if(effective==='treasury'){
  const path=route.path.split('/treasury/').at(-1),entry=responseFunctions[path];
  if(entry){const func=entry[route.method==='get'?1:2];if(func){const name='Response_'+func;schemas[name]??=inferResponse('off-chain/org/src/treasury/'+entry[0]+'.ts',func);route.response=name;}}
 }
 if(route.service==='web'&&!route.upstream){const fn={'/v2/api/owner/tx/publish-script':'publishOwnerCoreScriptV2','/v2/api/owner/tx/build':'buildOwnerUnsignedTxV2','/v2/api/owner/tx/assemble':'assembleOwnerSignedTxV2','/v2/api/owner/vault/read':'readOwnerVaultV2'}[route.path];if(fn){const name='Response_'+fn;schemas[name]??=inferResponse('off-chain/web/src/v2/owner-tx.ts',fn);route.response=name;}}
}
const effects={read:'Read only; no ledger mutation.',preview:'Build/evaluate only; no signature or ledger submission.',metadata:'Organization metadata/proposal/credential mutation only; no ledger submission.',projection:'Projection/journal reconciliation; no ledger payment.',reservation:'Durable allocation intent/reservation. No agent payment.',payment:'May sign/submit a constrained Pay and reserve principal; exact replay is idempotent.',settlement:'May submit/coordinate an already authorized signed settlement; confirmation and delivery remain distinct.',commerce:'May issue quote/order or deliver paid resource; payment proof required for delivery.',session:'Sets/clears human session cookie; not on-chain authority.','signed-submit':'Forwards supplied already signed CBOR to the configured node; does not sign or establish owner authorization. Ledger checks apply; this is a web surface, not a gateway verb.','owner-submit':'May submit a matching externally signed allocation through the owner-authorized injected adapter; no owner private key is accepted.',adapter:'Exported embeddable handler, not an automatically deployed service.'};
const specs={};
for(const route of routes){
 const source=read(route.source);if(!source.includes(route.anchor))throw Error('Missing route witness '+route.path+' '+route.anchor);
 if(route.request&&!schemas[route.request])throw Error('Missing request schema '+route.request);
 if(route.response&&!schemas[route.response])throw Error('Missing response schema '+route.response);
 const service=route.service;
 specs[service]??={openapi:'3.1.0',info:{title:'WarpPact V2 '+service+' API',version:'2',description:'Source-reviewed routes at 2e2ebe4. Structural OpenAPI and route witnesses validated; not a claim of full live conformance. Semantic signature, tenant and chain checks remain in linked source.'},servers:[{url:'http://127.0.0.1:'+({gateway:8083,org:8082,treasury:8082,merchant:8084,observer:8091,web:8080,mcp:8099}[service]),description:service==='mcp'?'Illustrative origin for an embedded handler; no Compose listener':'Default loopback origin'}],paths:{},components:{schemas,securitySchemes:{bearer:{type:'http',scheme:'bearer',description:'Service-specific wp2, wph2, wps2 or scoped OAuth bearer. Not interchangeable.'},humanCookie:{type:'apiKey',in:'cookie',name:'wp_v2_human'}}}};
 const parameters=[...route.path.matchAll(/\{([^}]+)\}/g)].map(m=>({name:m[1],in:'path',required:true,schema:m[1]==='network'?hash:['org','principal','userId','opId','receiptId','quoteId','allocationId','expenseId'].includes(m[1])?uuid:m[1]==='account'?key:['tx','digest'].includes(m[1])?hash:str}));
 for(const name of route.query)parameters.push({name,in:'query',schema:name==='limit'?{type:'integer',minimum:1,maximum:100}:str});
 if(route.service==='gateway'&&route.path.endsWith('/operations')&&route.method==='post')parameters.push({name:'Idempotency-Key',in:'header',required:false,schema:uuid,description:'If present must equal intent.key; optional unless server requireIdempotencyKeyHeader=true.'});
 const success=['payment','settlement','commerce'].includes(route.effect)?['200','202']:route.method==='options'?['204']:route.method==='post'&&['metadata','reservation'].includes(route.effect)?['200','201']:['200'];
 const errorSchema=(route.upstream??route.service)==='merchant'?obj({error:ref('Failure')}):ref('Failure');
 const responses=Object.fromEntries(success.map(status=>[status,{description:effects[route.effect],...(status==='204'?{}:{content:{'application/json':{schema:route.response?ref(route.response):{description:'Service-specific source result; see linked route handler and source interfaces.'}}}})}]));
 for(const status of ['400','401','403','404','409','422','503'])responses[status]={description:'Applicable validation/auth/scope/policy/readiness failure; see source and API error table.',content:{'application/json':{schema:errorSchema}}};
 if(route.path.endsWith('/reports')||route.path.endsWith('/reports/journal'))responses['200'].content['text/csv']={schema:str};
 if(route.path==='/{resourcePath}'){parameters.push({name:'PAYMENT-SIGNATURE',in:'header',required:false,schema:{type:'string',maxLength:65536},description:'Canonical base64 JSON X402PaymentPayload; no signing key.'});}
 if(route.path==='/{resourcePath}')responses['402']={description:'Payment required; PAYMENT-REQUIRED header and priced requirements',headers:{'PAYMENT-REQUIRED':{schema:str}}};
 const id=service+'_'+route.method+'_'+route.path.replace(/[^a-zA-Z0-9]+/g,'_');
 const op={operationId:id,summary:route.summary,description:effects[route.effect]+' Authorization: '+route.auth+'. Source: '+route.source+'. '+(route.upstream?'Proxy preserves upstream validation; '+route.upstream+' service. ':''),parameters,responses,security:['none','owner-proof','adapter','web'].includes(route.auth)?[]:[{bearer:[]}],'x-source':route.source,'x-source-anchor':route.anchor,'x-authorization':route.auth,'x-financial-effect':route.effect};
 if(route.auth==='adapter')op.servers=[{url:'http://127.0.0.1:8098',description:'Illustrative loopback embedding origin; not started by Compose'}];
 if(route.auth==='web')op.description+=' Same-origin/Host checks apply. Human session only where required by upstream; owner builder itself never signs. This is not an agent API.';
 if(route.request)op.requestBody={required:true,content:{'application/json':{schema:ref(route.request)}}};
 specs[service].paths[route.path]??={};specs[service].paths[route.path][route.method]=op;
}
// Merge organization and treasury into the actual API service; separate document origins avoid /health conflicts.
for(const [path,ops]of Object.entries(specs.treasury.paths))Object.assign(specs.org.paths[path]??={},ops);
delete specs.treasury;specs.org.info.title='WarpPact V2 Organization and Treasury API';
for(const [name,spec]of Object.entries(specs))put(`docs/v2/api/${name==='gateway'?'openapi':name+'.openapi'}.json`,JSON.stringify(spec,null,2)+'\n');
put('docs/v2/api/routes.json',JSON.stringify(routes,null,2)+'\n');
const pre=`# Registered V2 HTTP API reference\n\nGenerated from the reviewed [route inventory](../../tools/routes.mjs) with source-anchor checks. Source commit: \`2e2ebe4\`. API calls use JSON unless CSV/resource content is explicit. Services have different origins; equal paths on two services are different APIs.\n\n## Authentication, authorization and safety\n\nGateway calls use scoped bearer identity, immutable genesis/org/vault/principal and \`wallet.*\` verbs. Human organization calls use a trusted \`wph2\` session plus RBAC; agent \`wp2\` tokens are refused for human administration. Internal \`wps2\` relay tokens constrain org/network/account, with network-level rollback requirements. Owner receipt calls use a separate origin-bound Ed25519 or CIP-30 proof, and reject agent credentials. Optional merchant pairing bearer is not an owner signature.\n\nThe shipped API entrypoint wires the treasury router without live \`executionDeps\`; allocation submission requires an embedded engine/builder adapter. Organization proposal execute changes database state only. Extended SDK payroll/campaign page calls are not registered here. Web unsigned builders and signed node submission are owner/browser surfaces with same-origin checks, separate from gateway agent verbs. Remote MCP/facilitator handlers are opt-in embeddable interfaces, not extra services started by Compose. Advertised OAuth authorize/token URLs are not registered handlers.\n\n## Errors and retries\n\nCanonical failure: \`{code,op,retryable}\` with nullable operation UUID. INVALID 400; AUTH 401; SCOPE 403; ABSENT 404; CONFLICT 409; POLICY 422; STALE/UNKNOWN 503. Some infrastructure/observer errors use a service-specific envelope, and merchant order rejection may be 403; see handler. A retryable flag never authorizes a new commercial key. Host/Origin checks, body limits, duplicate/unknown-query rejection and source semantic checks also apply.\n\nPayment \`intent.key\` is durable idempotency identity. The optional Idempotency-Key header must match it (configurable requirement). Changed intent/digest conflicts. Allocation uses body \`idempotencyKey\`; metadata uses version/CAS or unique record identifiers, not universal payment idempotency. No general Idempotency-Key guarantee exists for other mutations.\n\n## OpenAPI documents\n\n- [Gateway](openapi.json)\n- [Organization and treasury](org.openapi.json)\n- [Merchant and optional facilitator](merchant.openapi.json)\n- [Observer](observer.openapi.json)\n- [Web and finite upstream proxies](web.openapi.json)\n- [Embedded remote MCP](mcp.openapi.json)\n\nEach operation has request shape, applicable responses/errors, authorization, financial-effect and source extensions. [Schema reference](schemas.md) preserves exact validator definitions for semantic constraints. Generated structural schemas retain \`x-typescript\`/\`x-source-decoder\` when an arbitrary callback/provider type cannot be represented completely; this specification is not a proof of runtime-equivalent validation.\n\n## Endpoint inventory\n\n`;
let md=pre;
for(const service of ['gateway','org','treasury','merchant','observer','web','mcp']){
 md+=`### ${service}\n\n| Method / path | Authorization | Request → response | Financial effect / result | Source |\n|---|---|---|---|---|\n`;
 for(const rt of routes.filter(x=>x.service===service))md+=`| \`${rt.method.toUpperCase()} ${rt.path}\` | ${rt.auth} | ${rt.request??'none'} → ${rt.response??'handler result'} | ${effects[rt.effect]} | [handler](../../../${rt.source}) |\n`;
 md+='\n';
}
md+='## Assets, UI routes and resource paths\n\nThe static site and documentation serve checked-in files rather than financial APIs. Web UI GET routes are defined in [routes.ts](../../../off-chain/web/src/v2/routes.ts); rewards/recovery aliases redirect to campaigns/vaults. Web assets include `/v2/assets/styles.css`, `/v2/assets/app.js`, `/assets/styles.css` and `/favicon.ico`. Priced merchant paths are configured by [catalog](../../../deploy/v2/merchant-catalog.json), not an arbitrary wildcard payment API. Observer proxy paths `/read`, `/tip`, `/utxo`, `/manifest` are allowlisted but are not all implemented by the standalone observer; absent upstream paths can return 404.\n';
const consoleTree=ts.createSourceFile('routes.ts',read('off-chain/web/src/v2/routes.ts'),ts.ScriptTarget.Latest,true);
let consoleTable='| Route | Catalog label | Declared focus (not a completion claim) |\n|---|---|---|\n';
for(const statement of consoleTree.statements)if(ts.isVariableStatement(statement))for(const d of statement.declarationList.declarations)if(d.name.getText()==='V2_PAGE_CATALOG'&&ts.isObjectLiteralExpression(d.initializer))for(const item of d.initializer.properties){const fields=Object.fromEntries(item.initializer.properties.filter(ts.isPropertyAssignment).map(x=>[x.name.getText(),x.initializer]));consoleTable+='| `/v2/'+item.name.getText()+'` | '+fields.label.text+' | '+fields.subtitle.text+' |\n';}
md+='\n## V2 console HTML routes\n\n'+consoleTable+'\nAll are GET HTML pages. `/v2/rewards` redirects to `/v2/campaigns`; `/v2/recovery` redirects to `/v2/vaults`. Displayed write-role metadata does not replace API RBAC or ledger signatures.\n';
let authorization='\n## Exact organization RBAC source matrix\n\nThese database permissions do not grant Cardano signatures. Active membership, tenant scope and applicable department assignment are checked in addition. Dynamic status/expense permission selection is preserved as a source expression below.\n\n| Role | Permissions |\n|---|---|\n';
const rbacTree=trees.get('off-chain/org/src/base/rbac.ts');let allPermissions;
for(const st of rbacTree.statements)if(ts.isVariableStatement(st))for(const d of st.declarationList.declarations)if(d.name.getText()==='ALL_PERMISSIONS')allPermissions=d.initializer;
for(const st of rbacTree.statements)if(ts.isVariableStatement(st))for(const d of st.declarationList.declarations)if(d.name.getText()==='ROLE_MATRIX')for(const role of d.initializer.properties){const arg=role.initializer.arguments[0];const list=ts.isIdentifier(arg)?allPermissions:arg;authorization+='| `'+role.name.getText()+'` | '+list.elements.map(n=>'`'+n.text+'`').join(', ')+' |\n';}
authorization+='\n### Permission checks in implementation functions\n\nThe endpoint inventory links its handler; these are the actual downstream authorization calls, including conditional checks. They are source expressions, not a claim that alternatives are all required simultaneously.\n\n| Source function | Authorization expressions |\n|---|---|\n';
for(const [file,tree]of trees){if(!file.includes('/org/'))continue;for(const fn of tree.statements){if(!ts.isFunctionDeclaration(fn)||!fn.body)continue;const checks=[];function scan(n){if(ts.isCallExpression(n)&&['authorizeMember','authorizeAnyMemberPermission'].includes(n.expression.getText()))checks.push(n.arguments.slice(3).map(a=>a.getText().replace(/\s+/g,' ')).join(', '));ts.forEachChild(n,scan);}scan(fn.body);if(checks.length)authorization+='| ['+fn.name.getText()+'](../../../'+file+') | '+[...new Set(checks)].map(t=>'`'+t+'`').join('; ')+' |\n';}}
const permissionFunctions=trees.get('off-chain/org/src/base/projection.ts').statements.filter(n=>ts.isFunctionDeclaration(n)&&['pageReadPermission','pageWritePermission'].includes(n.name?.text));authorization+='\n### Generic page permissions\n\n```ts\n'+permissionFunctions.map(n=>n.getText()).join('\n\n')+'\n```\n';
md+=authorization;
put('docs/v2/api/reference.md',md);
put('docs/v2/developer/console.md','# Web console integration\n\nThe console is a human owner/member interface. The server builds unsigned core owner actions, assembles matching CIP-30 witnesses, proxies selected authenticated reads and forwards supplied signed CBOR to a configured node. The node relay does not sign or prove owner authorization itself; ledger validation is authoritative. This relay is separate from the agent gateway and absent from MCP tools.\n\n'+consoleTable+'\nThe catalog describes intended page focus. Actual browser mutation wiring includes vault creation/funding/withdrawal/close, policy configuration/revocation, receipt activity, recovery and settings enrollment. Secondary tabs remain view/bootstrap scoped where noted in [release limitations](../../../release/v2/known-limitations.md). Payroll/campaign labels do not establish working organization page APIs. A local browser test is not a live CIP-30 Preprod session.\n\nUse [API reference](../api/reference.md) for exact same-origin proxy allowlists, session-cookie handling, owner proof routes and submission side effects. Sessions are HttpOnly/SameSite=Strict; callers still need correct upstream authority and actual wallet signatures. No owner secret is accepted by the console. Read confidence and pending/confirmed/delivery states separately.\n');
let schemaDoc='# Wire schemas and source validation\n\nGenerated from actual shared decoders, SDK decoders and runtime validator field lists. Exact JSON shape does not grant signing authority; canonical sorting, bigint range, signature, address, expiry and state-machine checks remain in source. See [OpenAPI](openapi.json) for machine-readable structural schemas.\n\n';
for(const p of ['shared/v2/index.ts','off-chain/sdk/src/v2/codecs.ts'])schemaDoc+=`## ${p}\n\n[Source](../../../${p})\n\n\`\`\`ts\n${read(p)}\n\`\`\`\n\n`;
for(const [name,s]of bodies)schemaDoc+=`## ${name}\n\nSource: [${s['x-source']}](../../../${s['x-source']}). Allowed: ${Object.keys(s.properties).map(x=>'`'+x+'`').join(', ')}. Required: ${s.required.map(x=>'`'+x+'`').join(', ')}.\n\n`;
put('docs/v2/api/schemas.md',schemaDoc);
let interfaces='# Generated developer interfaces\n\nGenerated from source at `2e2ebe4`. These are existing exports, not claims that every interface is deployed. Exported helpers requiring provider/treasury dependencies must be embedded with those dependencies. See [SDK authority/gaps](sdk.md), [MCP status](mcp.md) and [API registrations](../api/reference.md).\n\n';
for(const [p,tree]of trees){
 if(p.includes('/base/')||p.includes('/treasury/')&&p.includes('/org/'))continue;
 interfaces+=`## ${p}\n\n[Source](../../../${p})\n\n`;
 for(const s of tree.statements){
 if(!s.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword)&&!ts.isExportDeclaration(s))continue;
 let text='';
 if(ts.isFunctionDeclaration(s)){text=s.getText();if(s.body)text=text.slice(0,text.indexOf(s.body.getText()))+';';}
 else if(ts.isClassDeclaration(s)){text=`export class ${s.name?.text} { /* see source for methods */ }`;}
 else if(ts.isVariableStatement(s)){text=s.getText();}
 else text=s.getText();
 interfaces+='```ts\n'+text+'\n```\n\n';
 }
}
put('docs/v2/developer/interfaces.md',interfaces);
// Extract CLI's complete command set and exact dispatch requirements rather than expanding stale help text.
const cli=read('off-chain/sdk/src/v2/cli.ts');
const cliDoc=`# CLI reference\n\nRun from the repository root using Node 22.22.0:\n\n\`\`\`sh\nnode off-chain/sdk/src/v2/cli.ts help\nnode off-chain/sdk/src/v2/cli.ts balance --network "$DOC_NETWORK" --org "$DOC_ORG" --account "$DOC_ACCOUNT"\n\`\`\`\n\nThere is no installed global \`warppact-v2\` bin in package.json. \`WP_GATEWAY_URL\` or \`WP_GATEWAY_PORT\` chooses one service origin. \`WP_TOKEN_FILE\` takes precedence over \`WP_AGENT_TOKEN_FILE\`; the existing token file must be private (0600 on POSIX). For human commands select the organization API origin and a human session file. Agent credentials never gain business administration through CLI flags.\n\nSeven agent commands: select, balance, permissions, preview, pay, status, receipt. Select supports cursor/limit. Other commands require vault scope. Preview/pay take one of --intent or --intent-file; pay also requires --digest. Status takes --op and optional --wait-ms; receipt takes --receipt. Output defaults to JSON; --format human is available. No secret/token/signing-key flags are allowed.\n\n\`recovery-plan --input file\` is local plan generation without gateway credentials, and \`payroll-claimable --input lock.json --at-ms timestamp\` calculates claimability. Neither submits transactions.\n\n## Extended commands and dispatch\n\nThe source command enum and dispatcher below are generated verbatim so each accepted flag/input maps to the actual SDK method. Some convenience commands target unregistered extended page URLs; [SDK gaps](sdk.md) apply. Proposal-execute marks database state only.\n\n\`\`\`ts\n${cli.slice(cli.indexOf('export const EXTENDED_CLI_VERBS'),cli.indexOf('export type ExtendedCliVerb'))}\n\`\`\`\n\n\`\`\`ts\n${cli.slice(cli.indexOf("    case 'org-enroll':"),cli.indexOf('export function loadCliEnvConfig'))}\n\`\`\`\n`;
put('docs/v2/developer/cli.md',cliDoc);
console.log(JSON.stringify({routes:routes.length,openapiDocuments:Object.keys(specs),schemas:Object.keys(schemas).length}));
