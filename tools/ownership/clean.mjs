import {rmSync,lstatSync,existsSync,realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
const root=realpathSync(process.cwd());
if(realpathSync(execFileSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8'}).trim())!==root)throw new Error('Run clean at the repository root');
for(const packagePath of ['shared/v1','off-chain/engine','off-chain/commerce','off-chain/gateway','off-chain/sdk','off-chain/web']){
 const parent=resolve(root,packagePath);
 if(!existsSync(resolve(parent,'package.json'))||realpathSync(parent)!==parent)throw new Error('Unexpected workspace path');
 const target=resolve(parent,'dist');
 if(existsSync(target)&&lstatSync(target).isSymbolicLink())throw new Error('Refusing symlink build output');
 rmSync(target,{recursive:true,force:true});
}
console.log('Removed shared and product workspace build artifacts');
