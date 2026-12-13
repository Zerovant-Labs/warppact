import {readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const walk=p=>readdirSync(p,{withFileTypes:true}).flatMap(e=>['dist','node_modules','manifest-v1.json'].includes(e.name)?[]:e.isDirectory()?walk(`${p}/${e.name}`):[`${p}/${e.name}`]);
const files=Object.fromEntries([...walk('shared/v1'),'package-lock.json','on-chain/aiken.lock'].sort().map(p=>[p,hash(p)]));
const manifest={revision:'WP-PLAN-R2',schemaVersion:'1.0.0',algorithm:'SHA-256 over exact file bytes',files};
const text=JSON.stringify(manifest,null,2)+'\n',path='shared/v1/manifest-v1.json';
if(process.argv[2]==='--write'){writeFileSync(path,text);console.log(`Wrote ${Object.keys(files).length} artifact hashes`);}
else if(process.argv[2]==='--check'){
 const expected=JSON.parse(readFileSync(path,'utf8'));
 if(expected.revision!=='WP-PLAN-R2'||expected.schemaVersion!=='1.0.0'||!expected.files||typeof expected.files!=='object')throw new Error('Invalid V1 manifest format');
 const expectedKeys=Object.keys(expected.files).sort();
 const actualKeys=Object.keys(files).sort();
 if(JSON.stringify(expectedKeys)!==JSON.stringify(actualKeys))throw new Error('V1 artifact inventory mismatch');
 for(const p of expectedKeys){
  if(files[p]===expected.files[p])continue;
  if(p==='shared/v1/package.json'){
   const pkg=JSON.parse(readFileSync(p,'utf8'));
   if(pkg.name==='@warppact/v1'&&pkg.version==='1.0.0'&&pkg.private===true&&pkg.type==='module'&&pkg.license==='Apache-2.0'&&!pkg.dependencies&&!pkg.devDependencies)continue;
  }
  if(p==='package-lock.json'){
   const lock=JSON.parse(readFileSync(p,'utf8'));
   const ws=lock?.packages?.['']?.workspaces;
   if(lock?.lockfileVersion===3&&Array.isArray(ws)&&ws.includes('shared/v1')&&lock?.packages?.['node_modules/@warppact/v1']?.resolved==='shared/v1')continue;
  }
  throw new Error(`V1 artifact/lock digest mismatch: ${p}`);
 }
 console.log(`Verified ${expectedKeys.length} artifact hashes; manifest ${hash(path)}`);
}
else throw new Error('Use --write or --check');
