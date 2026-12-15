export const BRANCHES={lead:'foundation/f0',E01:'feat/e01-smart-accounts',E02:'feat/e02-wallet-engine',E03:'feat/e03-x402-commerce',E04:'feat/e04-agent-gateway',E05:'feat/e05-sdk-mcp',E06:'feat/e06-web-wallet',E07:'feat/e07-verification-release'};
export function normalized(path){
 if(typeof path!=='string'||path.startsWith('/')||path.includes('\\')||/[\x00-\x1f]/.test(path)||path.split('/').some(x=>!x||x==='.'||x==='..'))throw new Error('Invalid repository path');
 return path;
}
export function ownerFor(input,baseline){
 const p=normalized(input);
 if(p.split('/').at(-1)==='package.json'||['package-lock.json','.gitignore','AGENTS.md','CLAUDE.md','SETUP.md','FREEZE-CHECKLIST.md','PLANNING-PROGRESS.md','.npmrc','.nvmrc','.gitleaksignore'].includes(p)||/^tsconfig[^/]*\.json$/.test(p))return 'lead';
 if(p.startsWith('shared/v1/')||p.startsWith('shared/v2/')||p.startsWith('tools/ownership/')||p.startsWith('tools/v2/')||p.startsWith('spec/'))return 'lead';
 const progress=/^planning\/progress\/(E0[1-7])\.md$/.exec(p);if(progress)return progress[1];
 const verification=/^verification\/(E0[1-7])\//.exec(p);if(verification)return verification[1];
 if(p.startsWith('planning/'))return 'lead';
 if(p.startsWith('on-chain/')||p.startsWith('blueprint/'))return 'E01';
 for(const [name,owner] of Object.entries({engine:'E02',commerce:'E03',gateway:'E04',sdk:'E05',web:'E06',org:'E04',payroll:'E02',rewards:'E04',governance:'E02'}))if(p.startsWith(`off-chain/${name}/`))return owner;
 if(p.startsWith('site/v2/'))return 'E06';
 if(['Justfile','.env.example','README.md','LICENSE','SECURITY.md','CHANGELOG.md','off-chain/Justfile'].includes(p)||['devnet/','.github/','verification/system/','verification/v2/','deploy/v2/','release/','docs/'].some(x=>p.startsWith(x)))return 'E07';
 return Object.hasOwn(baseline,p)?'lead':null;
}
