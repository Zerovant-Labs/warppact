import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deserializePlutusScript,normalizePlutusScript,scriptHashToBech32} from '@meshsdk/core-cst';
import {ContractError,dataToCbor,parameterData,parseJson,schemas,sha256,type Descriptor,type Network} from '@warppact/v1';

export type ScriptInstance={code:string;scriptHash:string;address:string;ownerKeyHash:string;seedRef:string;blueprintHash:string;network:Network;genesisHash:string};
export type ScriptSource={derive:(ownerKeyHash:string,seedRef:string)=>Promise<ScriptInstance>;verify:(descriptor:Descriptor)=>Promise<ScriptInstance>};
type Blueprint={validators:{title:string;compiledCode:string;hash:string;parameters?:{title:string}[]}[]};
function parseBlueprint(text:string):Blueprint {
  const input=parseJson(text) as Partial<Blueprint>;
  if (!input || !Array.isArray(input.validators) || input.validators.length>128 || input.validators.some(v=>!v ||
      typeof v.title!=='string' || typeof v.hash!=='string' || !/^[0-9a-f]{56}$/.test(v.hash) ||
      typeof v.compiledCode!=='string' || v.compiledCode.length>65536 || !/^(?:[0-9a-f]{2})+$/.test(v.compiledCode))) {
    throw new ContractError('INVALID_INPUT','Invalid account blueprint');
  }
  return input as Blueprint;
}
function accountValidator(blueprint:Blueprint,applied:boolean) {
  const entries=blueprint.validators.filter(v=>['account.account.spend','account.account.mint'].includes(v.title));
  if (entries.length!==2 || entries[0].compiledCode!==entries[1].compiledCode || entries[0].hash!==entries[1].hash ||
      entries.some(v=>applied ? (v.parameters?.length??0)!==0 : !Array.isArray(v.parameters) ||
        v.parameters.length!==2 || v.parameters[0].title!=='owner' || v.parameters[1].title!=='seed')) {
    throw new ContractError('INVALID_INPUT','Account blueprint purposes or parameter order mismatch');
  }
  return entries[0];
}
function runAiken(args:string[]):Promise<string> {
  return new Promise((resolve,reject)=>execFile('aiken',args,{timeout:15000,maxBuffer:2*1024*1024},(error,stdout)=>
    error?reject(new ContractError('PROVIDER_UNAVAILABLE','Pinned Aiken parameter application is unavailable')):resolve(stdout)));
}
export async function createScriptSource(config:{blueprint:string;blueprintHash:string;network:Network;genesisHash:string}):Promise<ScriptSource> {
  if (!['preprod','devnet'].includes(config.network) || !/^[0-9a-f]{64}$/.test(config.genesisHash) ||
      await sha256(config.blueprint)!==config.blueprintHash) throw new ContractError('INVALID_INPUT','Blueprint or network identity mismatch');
  accountValidator(parseBlueprint(config.blueprint),false);
  const version=await runAiken(['--version']);
  if (!/^aiken v1\.1\.24\+/.test(version)) throw new ContractError('PROVIDER_UNAVAILABLE','Pinned Aiken 1.1.24 is required');
  const cache=new Map<string,ScriptInstance>();
  const derive=async(ownerKeyHash:string,seedRef:string):Promise<ScriptInstance>=>{
    const parameters=parameterData(ownerKeyHash,seedRef).map(dataToCbor),key=ownerKeyHash+':'+seedRef;
    const previous=cache.get(key);if (previous) return structuredClone(previous);
    const dir=await mkdtemp(join(tmpdir(),'wp-engine-apply-')),files=[join(dir,'source.json'),join(dir,'owner.json'),join(dir,'instance.json')];
    try {
      await writeFile(files[0],config.blueprint,{mode:0o600});
      for (let i=0;i<parameters.length;i++) await runAiken(['blueprint','apply','-i',files[i],'-m','account','-v','account','-o',files[i+1],parameters[i]]);
      const applied=accountValidator(parseBlueprint(await readFile(files[2],'utf8')),true);
      const code=normalizePlutusScript(applied.compiledCode,'DoubleCBOR');
      const scriptHash=deserializePlutusScript(code,'V3').hash().toString();
      if (scriptHash!==applied.hash) throw new ContractError('INVALID_INPUT','Applied script hash does not match Aiken');
      const result={code,scriptHash,address:String(scriptHashToBech32(scriptHash,undefined,0)),ownerKeyHash,seedRef,
        blueprintHash:config.blueprintHash,network:config.network,genesisHash:config.genesisHash};
      if (cache.size>=64) cache.delete(cache.keys().next().value!);
      cache.set(key,result);return structuredClone(result);
    } finally {
      for (const file of files) await unlink(file).catch(()=>{});
      await rmdir(dir).catch(()=>{});
    }
  };
  return {derive,async verify(input){
    const descriptor=schemas.descriptor.parse(input);
    if (descriptor.genesisHash!==config.genesisHash || !descriptor.accountId.startsWith(config.network+':')) throw new ContractError('NETWORK_MISMATCH','Descriptor network mismatch');
    const instance=await derive(descriptor.ownerKeyHash,descriptor.seedRef);
    if (descriptor.blueprintHash!==instance.blueprintHash || descriptor.scriptHash!==instance.scriptHash ||
        descriptor.accountId!==config.network+':'+instance.scriptHash+'.5750') throw new ContractError('INVALID_INPUT','Descriptor parameters do not reproduce account identity');
    return instance;
  }};
}
