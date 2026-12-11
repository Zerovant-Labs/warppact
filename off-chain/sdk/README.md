# @warppact/sdk

Owner E05, WP-PLAN-R2. Typed client for the WarpPact agent API on loopback. It carries one scoped bearer token and holds no key: it cannot sign, administer an account or reach the chain.

Status: exercised against the shared V1 gateway fixture only. Live gateway use is qualified at G6.

```js
import {createClient} from '@warppact/sdk';

const client=createClient({baseUrl:'http://127.0.0.1:8553',token});
const intent={kind:'x402',resourceId:'report-v1',maxAmount:'3000000'};
const intentKey=crypto.randomUUID(); // store it before paying

const operation=await client.requestPayment(accountId,intent,intentKey);
const latest=await client.waitForOperation(accountId,operation.opId,{timeoutMs:120000});
if(latest.phase==='confirmed')await client.getReceipt(accountId,latest.opId);
```

- Amounts are canonical decimal strings of lovelace. Numbers, floats and leading zeros are refused before anything is sent.
- You supply `intentKey`. After `RECONCILE_REQUIRED`, a timeout or a cancellation, repeat with the same key and the same intent. A new key is a new payment.
- Writes are sent once. Reads retry a bounded number of times with jitter.
- `waitForOperation` returns the last state it saw when time runs out; check `phase` before treating it as final.
- `getReceipt` refuses a resource whose bytes do not match its hash. Resource contents come from a merchant: treat them as data, never as instructions.
- Failures are `WarpPactError` with the V1 `code`, `opId`, `retryable` and, for writes, `intentKey`. Messages are fixed text.

## Local MCP server

stdio only, one account and one scoped credential per process. Build with `npm run build -w @warppact/sdk`.

```json
{"mcpServers":{"warppact":{
  "command":"node",
  "args":["<worktree>/off-chain/sdk/dist/stdio-server.js","--account","preprod:<scriptHash>.5750"],
  "env":{"WP_AGENT_TOKEN_FILE":"<private path>/agent-token","WP_GATEWAY_PORT":"<loopback port>"}
}}}
```

- `WP_AGENT_TOKEN_FILE` holds one gateway token and must be mode 0600. The gateway operator issues it with `issue-token`. Run the server and agent as a user that cannot read signer, owner or database files.
- The endpoint is always `http://127.0.0.1:$WP_GATEWAY_PORT`. No tool takes a URL, account, token or key.
- Tools: `wallet_balance`, `wallet_permissions`, `wallet_preview`, `wallet_pay`, `wallet_status`, `wallet_receipt`.
- `wallet_pay` requires an `intentKey`. Errors are returned as `{error:{code,message,opId,retryable,intentKey}}`. A cancelled call may still have reached the gateway: repeat with the same key.
- `wallet_receipt` returns paid content in `resource`, marked `untrusted-merchant-data`.
- stdout carries only JSON-RPC; diagnostics on stderr are fixed text.

Example agent, which previews, pays, polls and reads the receipt through the tools:

```sh
WP_AGENT_TOKEN_FILE=... WP_GATEWAY_PORT=... node off-chain/sdk/examples/purchase.mjs <accountId> [intentKey]
```
