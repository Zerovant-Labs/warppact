import {execFileSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {ownerFor} from './policy.mjs';
const root='17559462a85b7fcbdba5f9c8489b6e06626edd64';
const scaffoldPaths=Object.fromEntries(execFileSync('git',['ls-tree','-r','--name-only',root],{encoding:'utf8'}).trim().split('\n').map(p=>[p,'lead']));
const files=execFileSync('git',['ls-files','-z','--cached','--others','--exclude-standard'],{encoding:'utf8'}).split('\0').filter(Boolean);
const paths=Object.fromEntries([...new Set([...files,'tools/ownership/registry.json'])].sort().map(p=>{const owner=ownerFor(p,scaffoldPaths);if(!owner)throw new Error(`Assign unknown path before inventory: ${p}`);return [p,owner];}));
writeFileSync('tools/ownership/registry.json',JSON.stringify({revision:'WP-PLAN-R2',scaffoldSha:root,scaffoldPaths,paths},null,2)+'\n');
console.log(`Inventoried ${Object.keys(paths).length} paths`);
