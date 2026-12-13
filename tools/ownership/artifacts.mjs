import {readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const walk=p=>readdirSync(p,{withFileTypes:true}).flatMap(e=>['dist','node_modules','manifest-v1.json'].includes(e.name)?[]:e.isDirectory()?walk(`${p}/${e.name}`):[`${p}/${e.name}`]);
const files=Object.fromEntries([...walk('shared/v1'),'package-lock.json','on-chain/aiken.lock'].sort().map(p=>[p,hash(p)]));
const manifest={revision:'WP-PLAN-R2',schemaVersion:'1.0.0',algorithm:'SHA-256 over exact file bytes',files};
const text=JSON.stringify(manifest,null,2)+'\n',path='shared/v1/manifest-v1.json';
if(process.argv[2]==='--write'){writeFileSync(path,text);console.log(`Wrote ${Object.keys(files).length} artifact hashes`);}
else if(process.argv[2]==='--check'){if(readFileSync(path,'utf8')!==text)throw new Error('V1 artifact/lock digest mismatch');console.log(`Verified ${Object.keys(files).length} artifact hashes; manifest ${hash(path)}`);}
else throw new Error('Use --write or --check');
