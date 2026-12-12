# @warppact/sdk

Owner E05, WP-PLAN-R2. Typed client for the WarpPact agent API on loopback. It carries one scoped bearer token and holds no key: it cannot sign, administer an account or reach the chain.

Status: exercised against the shared V1 gateway fixture only. Live gateway use is qualified at G6.

```js
import {createClient} from '@warppact/sdk';

const client=createClient({baseUrl:'http://127.0.0.1:8553',token});
const intent={kind:'direct',amount:'2000000',payTo,asset:'lovelace'};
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

The example below exercises the x402-shaped fixture path. It does not demonstrate live x402 support:

```sh
WP_AGENT_TOKEN_FILE=... WP_GATEWAY_PORT=... node off-chain/sdk/examples/purchase.mjs <accountId> [intentKey]
```

Direct ADA integration uses `verification/E05/E05-T03.test.mjs`. Its default run uses the real gateway with a scripted chain, including a lost submission acknowledgement, MCP restart, identical-key replay, denial and redaction. Every transaction in this mode is fabricated. A direct receipt has `delivery:"none"` and null resource/hash fields; it does not establish merchant delivery.

The live path requires an accepted G5 ledger record releasing E05-T03, its full producer SHA already merged locally, and the E04 operator's tested devnet handoff. Set `WP_E05_T03_RUN=devnet`, `WP_NETWORK=devnet`, `WP_E05_G5_SHA`, `WP_E05_ACCOUNT`, `WP_E05_AMOUNT`, `WP_E05_PAY_TO`, `WP_E05_INTENT_KEY`, `WP_E05_DENIED_KEY`, `WP_AGENT_TOKEN_FILE`, `WP_E05_READ_TOKEN_FILE` and `WP_GATEWAY_PORT` in the operator shell, then run:

```sh
node --test verification/E05/E05-T03.test.mjs
```

The intent keys must be distinct persisted UUIDv4 values. The read token must belong to a separate read-only principal on the same account. The runner rejects Preprod and missing release settings before connecting. It prints a sanitized summary; keep the original payment key after any interrupted or unknown outcome. Resource delivery and live fault-injected reconciliation still require E04's separate handoff evidence; this runner cannot qualify them from a direct receipt.
