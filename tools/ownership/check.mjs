import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {BRANCHES,ownerFor,normalized} from './policy.mjs';
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trimEnd();
const args=process.argv.slice(2),options={};
try {
 for(let i=0;i<args.length;i++){
  const key=args[i];if(['--staged','--inventory','--foundation'].includes(key)){options[key]=true;continue;}
  if(!['--owner','--base','--head'].includes(key)||!args[i+1]||args[i+1].startsWith('--'))throw new Error('Invalid ownership arguments');
  options[key]=args[++i];
 }
 const registry=JSON.parse(readFileSync('tools/ownership/registry.json','utf8'));
 if(registry.revision!=='WP-PLAN-R2')throw new Error('Unexpected ownership revision');
 for(const [p,owner] of Object.entries(registry.paths))if(ownerFor(p,registry.scaffoldPaths)!==owner)throw new Error(`Registry disagrees with partition: ${p}`);
 if(options['--inventory']){
  const files=git('ls-files','-z','--cached','--others','--exclude-standard').split('\0').filter(Boolean);
  for(const p of files){normalized(p);if(!Object.hasOwn(registry.paths,p))throw new Error(`Path missing from literal registry: ${p}`);}
  console.log(`Ownership inventory: ${new Set(files).size} paths, one owner each`);
 }else{
  const branch=git('branch','--show-current');
  const inferred=Object.keys(BRANCHES).find(x=>BRANCHES[x]===branch);
  const owner=options['--owner']??inferred;
  if(!owner||!Object.hasOwn(BRANCHES,owner)||inferred!==owner)throw new Error('Owner does not match the approved branch');
  if(options['--foundation']&&(owner!=='lead'||branch!=='foundation/f0'))throw new Error('Foundation override requires the serialized lead branch');
  if(Boolean(options['--staged'])===Boolean(options['--base']))throw new Error('Select --staged or --base/--head');
  if(options['--base']&&!options['--head'])throw new Error('PR check needs --head');
  const raw=options['--staged']?git('diff','--cached','--name-status','--no-renames','-z'):git('diff','--name-status','--no-renames','-z',`${options['--base']}...${options['--head']}`);
  const tokens=raw.split('\0').filter(Boolean),violations=[];
  for(let i=0;i<tokens.length;i+=2){
   const status=tokens[i],p=tokens[i+1];if(!/^[AMDT]$/.test(status)||!p)throw new Error('Unresolved or unsupported diff entry');
   const assigned=ownerFor(p,registry.scaffoldPaths);
   if(!assigned||!options['--foundation']&&assigned!==owner)violations.push(`${p}: ${assigned??'UNASSIGNED'}, requested ${owner}`);
  }
  if(violations.length)throw new Error(violations.join('\n'));
  console.log(`Ownership ${options['--staged']?'index':'PR'}: ${tokens.length/2} paths accepted for ${owner}${options['--foundation']?' (serialized F0)':''}`);
 }
}catch(error){console.error(error.message);process.exitCode=1;}
