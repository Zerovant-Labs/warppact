> Current V2 documentation: [platform guides](../../docs/v2/index.md), [API](../../docs/v2/api/reference.md) and [verification limits](../../docs/v2/gaps.md). The V0.1 material below is retained for historical context.

# @warppact/sdk

V2 client, CLI and MCP server: import `@warppact/sdk/v2`, guide in [src/v2/README.md](src/v2/README.md). The rest of this file describes V1.

Owner E05, WP-PLAN-R2. Typed client for the WarpPact agent API on loopback. It carries one scoped bearer token and holds no key: it cannot sign, administer an account or reach the chain.

Status: the MCP server and SDK are live-verified on Preprod for the direct ADA fallback only (G6). x402 commerce is incomplete (P0-07).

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

Direct ADA integration uses `verification/E05/E05-T03.test.mjs`. Its default run uses the real gateway with a scripted chain and merchant, including a lost submission acknowledgement, MCP restart, identical-key replay, denial and redaction. Every transaction in this mode is fabricated.

A direct payment of exactly the reference merchant's price to its address buys `report-v1`: the receipt then reports `delivery` and the resource hash. Any other direct payment has `delivery:"none"` and no resource. This is not x402.

The live path pays on Preprod and fails closed unless the ledger holds `G5-ACCEPTANCE` releasing E05-T03 and an approved `AUTH-E05-T03…` record naming the account, merchant and price, with the gateway running. Build first (`npm ci`, `just build`), then set `WP_E05_T03_RUN=preprod`, `WP_NETWORK=preprod`, `WP_E05_G5_SHA` (the G5 producer pin, already merged), `WP_E05_AUTH_ID`, `WP_E05_ACCOUNT`, `WP_E05_INTENT_KEY`, `WP_E05_DENIED_KEY`, `WP_E05_MARKER_FILE`, `WP_AGENT_TOKEN_FILE`, `WP_E05_READ_TOKEN_FILE` and `WP_GATEWAY_PORT`, and run from the repository root:

```sh
node --test verification/E05/E05-T03.test.mjs
```

The intent keys are distinct persisted UUIDv4 values. The read token belongs to a separate read-only principal on the same account. The marker file is created just before the payment and binds the authorization to its key: keep it, and after any interrupted or unknown outcome run again with the same settings, which only replays that request.
