import {ContractError} from './models.js';
export function parseJson(text:string):unknown {
  const fail=():never=>{throw new ContractError('INVALID_INPUT','Invalid or duplicate-key JSON');};
  if(typeof text!=='string'||new TextEncoder().encode(text).length>131072)fail();
  let i=0;
  const ws=()=>{while(/[\t\n\r ]/.test(text[i]??'!'))i++;};
  const string=():string=>{
    const start=i++;while(i<text.length){const c=text[i++];if(c==='"'){try{return JSON.parse(text.slice(start,i));}catch{fail();}}if(c==='\\')i++;}return fail();
  };
  function value(depth:number):unknown {
    if(depth>32)fail();ws();const c=text[i];
    if(c==='"')return string();
    if(c==='{'||c==='[') {
      const object=c==='{',end=object?'}':']';i++;ws();const result:Record<string,unknown>={};const list:unknown[]=[];const keys=new Set<string>();
      if(text[i]===end){i++;return object?result:list;}
      while(i<text.length) {
        ws();let key='';if(object){if(text[i]!=='"')fail();key=string();if(keys.has(key)||['__proto__','prototype','constructor'].includes(key))fail();keys.add(key);ws();if(text[i++]!==':')fail();}
        const parsed=value(depth+1);if(object)result[key]=parsed;else list.push(parsed);ws();
        const separator=text[i++];if(separator===end)return object?result:list;if(separator!==',')fail();
      }return fail();
    }
    const token=/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i));
    if(!token)fail();i+=token![0].length;return JSON.parse(token![0]);
  }
  const result=value(0);ws();if(i!==text.length)fail();return result;
}
