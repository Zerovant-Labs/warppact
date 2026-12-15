// Reviewed runtime registration inventory. Anchors are checked against source on every generation.
const B='/v2/{network}/orgs/{org}', V=B+'/vaults/{account}';
export const routes=[];
const src={gateway:'off-chain/gateway/src/v2/index.ts',org:'off-chain/org/src/base/http.ts',treasury:'off-chain/org/src/treasury/service.ts',merchant:'off-chain/commerce/src/v2/http.ts',observer:'off-chain/engine/src/v2/observer-main.ts',web:'off-chain/web/src/v2/server.ts',mcp:'off-chain/sdk/src/v2/remote-mcp.ts'};
function add(service,method,path,anchor,summary,request=null,response=null,effect='read',auth='human',query=[]){routes.push({service,method,path,source:src[service],anchor,summary,request,response,effect,auth,query});}
for(const p of ['/health','/healthz'])add('gateway','get',p,"rawPath === '/health'",'Gateway health',null,null,'read','none');
add('gateway','get',B+'/vaults','segments.length === 5','Select allowed vault manifests',null,'sdk.vaultManifestPageSchema','read','wallet.select',['after','limit']);
for(const [p,verb,res] of [['balance','balance','sdk.balanceSnapshotSchema'],['permissions','permissions','sdk.permissionsSnapshotSchema'],['operations/{opId}','status','operation'],['operations/{opId}/receipt','receipt','receipt'],['receipts/{receiptId}','receipt','receipt']])add('gateway','get',V+'/'+p,`// GET ${V.replace('{network}','{network}').replace('{account}','{account}')}/${p}`.replace('{opId}','{opId}'),'Read '+verb,null,res,'read','wallet.'+verb);
add('gateway','post',V+'/preview',"segments[6] === 'preview'",'Preview bounded payment','intent','preview','preview','wallet.preview');
add('gateway','post',V+'/operations',"segments[6] === 'operations'",'Execute idempotent delegated payment','PaymentRequest','operation','payment','wallet.pay');
add('org','get','/healthz',"path === '/healthz'",'Organization router liveness',null,null,'read','none');
add('org','get','/health',"path === '/healthz'",'API entrypoint liveness',null,null,'read','none');
add('org','post','/v2/orgs',"path === '/v2/orgs'",'Enroll organization','sdk.orgEnrollmentRequestSchema','sdk.orgEnrollmentResponseSchema','metadata');
for(const [p,s] of [['project','projectRequest'],['project/batch','projectBatch'],['rollback','rollback'],['blocks','cursorBlock']])add('org','post','/internal/'+p,`path === '/internal/${p}'`,'Internal '+p,s,null,'projection','internal');
for(const page of ['members','vaults','agents','merchants','overview','treasury','policies','analytics','reports','security','settings']){
 add('org','get',B+'/'+page,'HUMAN_PAGES','List '+page+' read model',null,'Page','read','human',['after','limit','account',...(page==='reports'?['format']:[])]);
 add('org','post',B+'/'+page,'upsertOrgPageMetadata','Upsert '+page+' metadata',page==='vaults'?'VaultPageWrite':page==='members'?'MemberPageWrite':page==='merchants'?'MerchantPageWrite':'sdk.pageMetadataUpsertRequestSchema',null,'metadata');
}
add('org','get',B+'/health',"tail === '/health'",'Tenant health',null,'sdk.orgHealthSchema');
add('org','get',B+'/reports/journal',"tail === '/reports/journal'",'Journal JSON or CSV',null,'Page','read','human',['after','limit','account','format']);
for(const [p,anchor,req,res] of [
 ['members/{userId}/assignment','assignMatch','sdk.memberAssignRequestSchema','sdk.memberAssignResponseSchema'],
 ['members/{userId}/status','memberStatusMatch','sdk.memberStatusRequestSchema','sdk.memberStatusResponseSchema'],
])add('org','post',B+'/'+p,anchor,'Update '+p,req,res,'metadata');
for(const [p,req,res,auth] of [
 ['authorize','sdk.agentAuthorizeRequestSchema','sdk.agentAuthorizeResponseSchema','agent'],
 ['agents','sdk.registerAgentRequestSchema','sdk.registerAgentResponseSchema','human'],
 ['agents/{principal}/provision','sdk.provisionCredentialRequestSchema','sdk.provisionCredentialResponseSchema','human'],
 ['agents/{principal}/rotate','sdk.rotateCredentialRequestSchema','sdk.rotateCredentialResponseSchema','human'],
 ['agents/{principal}/status','sdk.agentStatusRequestSchema','sdk.agentStatusResponseSchema','human'],
 ['credentials/rotate','sdk.rotateVaultCredentialRequestSchema','sdk.rotateCredentialResponseSchema','human'],
 ['proposals','proposal','sdk.proposalCreateResponseSchema','human'],
 ['proposals/{digest}/votes','vote','sdk.proposalVoteResponseSchema','human'],
 ['proposals/{digest}/execute',null,'sdk.proposalExecuteResponseSchema','human'],
 ['proposals/{digest}/cancel',null,'sdk.proposalCancelResponseSchema','human'],
 ['rotate','sdk.vaultRotateOwnersRequestSchema','sdk.vaultRotateOwnersResponseSchema','human'],
 ['policy','sdk.policySnapshotRequestSchema','sdk.policySnapshotResponseSchema','human'],
 ['expenses','expense',null,'human'],['journal','journalLegs',null,'human']
]){
 const a=p==='authorize'?'agentAuthMatch':p.includes('/provision')?'provMatch':p.includes('/rotate')&&p.startsWith('agents')?'rotMatch':p.includes('/status')?'statusMatch':p.includes('/votes')?'voteMatch':p.includes('/execute')?'execMatch':p.includes('/cancel')?'cancelMatch':`vTail === '/${p}'`;
 add('org','post',V+'/'+p,a,'Organization '+p,req,res,'metadata',auth);
}
for(const [p,res] of [['agents','sdk.agentItemSchema'],['projections','sdk.projectionItemSchema'],['proposals','sdk.proposalItemSchema'],['expenses','sdk.expenseItemSchema']])add('org','get',V+'/'+p,`vTail === '/${p}'`,'List vault '+p,null,'Page','read','human',['after','limit']);
for(const [p,req,query] of [
 ['departments','department',['after','limit','account']],['pools','budgetPool',['after','limit','account','departmentId']],
 ['allocations','treasuryAllocation',['after','limit','account','status']],['expense-policies','expensePolicy',['after','limit','account']]
]){
 add('treasury','get',B+'/treasury/'+p,`tail === '/treasury/${p}'`,'List treasury '+p,null,'Page','read','human',query);
 add('treasury','post',B+'/treasury/'+p,`tail === '/treasury/${p}'`,'Record treasury '+p,req,null,'metadata');
}
for(const [p,q] of [['expenses',['after','limit','account','status']],['history',['after','limit','account','assetPolicy','assetName','fromSlot','toSlot','includeOrphaned']],['internal-audit',[]],['reports',['account','departmentId','costCenter','fromSlot','toSlot','format']]])add('treasury','get',B+'/treasury/'+p,`tail === '/treasury/${p}'`,'Read treasury '+p,null,null,'read','human',q);
add('treasury','post',B+'/treasury/expenses/evaluate',"tail === '/treasury/expenses/evaluate'",'Evaluate off-chain expense policy','expensePolicyEvaluation',null,'preview');
for(const [p,req,effect] of [['allocations','allocationRequest','reservation'],['allocations/confirm','allocationConfirm','projection'],['allocations/{allocationId}/cancel',null,'metadata'],['allocations/{allocationId}/submit','allocationSubmit','owner-submit'],['expenses','expenseSubmit','metadata'],['expenses/{expenseId}/approve',null,'metadata'],['expenses/{expenseId}/reject','expenseReject','metadata'],['expenses/{expenseId}/dispute','expenseDispute','metadata'],['expenses/{expenseId}/reconcile','expenseReconcile','projection'],['reconcile',null,'projection']]){
 let a=p.includes('{allocationId}')?(p.endsWith('/cancel')?'cancelAllocMatch':'submitAllocMatch'):p.includes('{expenseId}')?({approve:'approveMatch',reject:'rejectMatch',dispute:'disputeMatch',reconcile:'recExpMatch'}[p.split('/').at(-1)]):`vTail === '/${p}'`;
 add('treasury','post',V+'/treasury/'+p,a,'Treasury '+p,req,null,effect);
}
for(const p of ['available','accounting'])add('treasury','get',V+'/treasury/'+p,`vTail === '/${p}'`,'Read treasury '+p,null,null,'read','human',p==='available'?['policy','name']:[]);
for(const p of ['health','readiness'])add('observer','get','/'+p,`url.pathname === '/${p}'`,'Observer '+p,null,null,'read','none');
add('observer','get','/tx/{tx}',"const txMatch =",'Independent transaction observation',null,null,'read','none');
add('merchant','get','/health',"urlPath === '/health'",'Merchant health and x402 availability',null,null,'read','none');
for(const [p,req] of [['/owner/receipts/challenge','OwnerChallengeRequest'],['/owner/receipts','OwnerReceiptListRequest'],['/owner/receipts/{quoteId}','OwnerReceiptRequest'],['/owner/receipts/{quoteId}/download','OwnerReceiptRequest']]){
 add('merchant','post',p,p.includes('{')?(p.endsWith('download')?'ownerDownloadMatch':'ownerReceiptMatch'):`urlPath === '${p}'`,'Owner receipt '+p,req,null,'read','owner-proof');
 add('merchant','options',p,'isOwnerRoute','Owner receipt CORS preflight',null,null,'read','none');
}
for(const method of ['get','post'])add('merchant',method,'/merchant/orders/{quoteId}','merchantOrderMatch','Merchant order '+method,method==='post'?'MerchantOrderRequest':null,null,method==='post'?'settlement':'read','merchant');
add('merchant','get','/{resourcePath}','resourcePathSet.has(urlPath)','Configured priced resource (catalog paths only)',null,null,'commerce','merchant');
for(const [p,m,req,e] of [['supported','get',null,'read'],['verify','post','FacilitatorEnvelope','preview'],['settle','post','FacilitatorEnvelope','settlement']])add('merchant',m,'/'+p,`urlPath === '/${p}'`,'Optional self-hosted facilitator '+p,req,null,e,'adapter');
for(const [p,m,req,e] of [['config','get',null,'read'],['session','post','SessionRequest','session'],['session','delete',null,'session'],['recovery/plan','post','WebRecoveryPlanInput','preview'],['owner/tx/publish-script','post','PublishOwnerCoreScriptInput','preview'],['owner/tx/build','post','BuildOwnerUnsignedTxInput','preview'],['owner/tx/assemble','post','AssembleOwnerSignedTxInput','preview'],['owner/vault/read','post','ReadOwnerVaultInput','read'],['node/submit','post','NodeSubmitRequest','signed-submit']])add('web',m,'/v2/api/'+p,`path === '/v2/api/${p}'`,'Web '+p,req,null,e,'web');
add('web','get','/health',"path === '/health'",'Web health; strict=1 checks upstreams',null,null,'read','none',['strict']);
for(const p of ['health','readiness','read','tip','utxo','manifest','tx/{tx}'])add('web','get','/v2/api/observer/'+p,'isAllowedObserverReadPath','Read-only observer proxy; upstream may return ABSENT',null,null,'read','web',p==='read'?['network','org','account']:[]);
for(const [p,a] of [['/.well-known/oauth-protected-resource','none'],['/.well-known/oauth-authorization-server','none'],['/v2/mcp','oauth']])add('mcp',p==='/v2/mcp'?'post':'get',p,`req.path === '${p}'`,'Embedded remote MCP handler',p==='/v2/mcp'?'JsonRpcRequest':null,null,'adapter',a);
// The web application has finite proxy allowlists. Expand only registered upstream routes.
for(const route of [...routes]){
 let prefix;
 if(['org','treasury'].includes(route.service)&&!route.path.startsWith('/internal')&&route.path.startsWith('/v2/'))prefix='/v2/api/org';
 if(route.service==='gateway'&&route.path.startsWith('/v2/')&&!(route.method==='post'&&route.path.endsWith('/operations')))prefix='/v2/api/gateway';
 if(route.service==='merchant'&&route.method==='post'&&route.path.startsWith('/owner/'))prefix='/v2/api/merchant';
 if(prefix)routes.push({...route,service:'web',path:prefix+route.path,source:src.web,anchor:prefix==='/v2/api/org'?'isAllowedOrgUpstreamPath':prefix==='/v2/api/gateway'?'isAllowedGatewayUpstreamPath':'isAllowedMerchantOwnerPath',summary:'Proxy: '+route.summary,upstream:route.service});
}
export {src};

for (const r of routes) { if(r.service==="mcp"&&r.path==="/v2/mcp")r.anchor="req.path !== \'/v2/mcp\'"; if(r.service==="org"&&r.path==="/health"){r.source="off-chain/org/src/base/api-main.ts";r.anchor="url.pathname === \'/health\'";} }
