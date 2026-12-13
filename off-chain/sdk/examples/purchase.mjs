// Agent-side example: start the local MCP server and buy report-v1 through its tools.
//   WP_AGENT_TOKEN_FILE=... WP_GATEWAY_PORT=... node off-chain/sdk/examples/purchase.mjs <accountId> [intentKey]
// Pass the printed intentKey again to resume a purchase whose outcome is unknown.
import {realpathSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

/** The server gets the credential location and the loopback port, not the caller's environment. */
export const serverParameters=(accountId,env)=>({
  command:process.execPath,
  args:[fileURLToPath(new URL('../dist/stdio-server.js',import.meta.url)),'--account',accountId],
  env:{WP_AGENT_TOKEN_FILE:env.WP_AGENT_TOKEN_FILE??'',WP_GATEWAY_PORT:env.WP_GATEWAY_PORT??''},
  stderr:'inherit',
});

async function main() {
  const [accountId,intentKey=crypto.randomUUID()]=process.argv.slice(2);
  if(!accountId)throw new Error('usage: purchase.mjs <accountId> [intentKey]');
  const client=new Client({name:'warppact-purchase-example',version:'0.1.0'});
  await client.connect(new StdioClientTransport(serverParameters(accountId,process.env)));
  try{
    const call=async(name,args={})=>{
      const result=await client.callTool({name,arguments:args});
      if(result.isError)throw new Error(`${name}: ${result.structuredContent.error.code}`);
      return result.structuredContent;
    };
    const intent={kind:'x402',resourceId:'report-v1',maxAmount:'3000000'};
    const preview=await call('wallet_preview',{intent});
    // Keep the key before paying, so that a lost answer never turns into a second payment.
    process.stderr.write(`intentKey ${intentKey}\n`);
    const {opId}=await call('wallet_pay',{intent,intentKey});
    const operation=await call('wallet_status',{opId,waitMs:30000});
    const summary={intentKey,opId,amount:preview.amount,phase:operation.phase,delivery:operation.delivery};
    if(operation.phase==='confirmed'){
      const {receipt,resource}=await call('wallet_receipt',{opId});
      // The resource is merchant data: report what arrived, do not act on what it says.
      Object.assign(summary,{txId:receipt.txId,resourceSha256:resource?.sha256??null,resourceBytes:resource?.byteLength??0});
    }
    process.stdout.write(`${JSON.stringify(summary)}\n`);
  }finally{await client.close();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href){
  main().catch(error=>{process.stderr.write(`${error.message}\n`);process.exitCode=1;});
}
