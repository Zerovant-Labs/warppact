> Current V2 documentation: [platform guides](../../docs/v2/index.md), [API](../../docs/v2/api/reference.md) and [verification limits](../../docs/v2/gaps.md). The V0.1 material below is retained for historical context.

# @warppact/gateway

Owner E04, WP-PLAN-R2. Local, single-instance agent gateway: scoped authentication, durable operations in SQLite, an isolated signer socket and chain reconciliation. The ledger remains the authority; the gateway only narrows what an agent may ask for.

**Status: E04-T03 code, real wallet, direct ADA merchant.** `serve` runs the gateway over E02's wallet engine and Blockfrost provider, and `signer` runs E02's delegate signer. Only direct payments work. x402 is incomplete (P0-07): x402 requests get `COMMERCE_UNAVAILABLE`. Tested on a local Blockfrost-shaped chain with the published validator, and with one live direct purchase on Preprod at `1ea5aa6` (`fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314`).

## Agent API

Loopback HTTP JSON, V1 shapes from `@warppact/v1`, `Authorization: Bearer <token>`. Requests with an `Origin` header or a foreign `Host` are refused.

|Request|Scope|Result|
|---|---|---|
|`GET /health`|none|`Health`|
|`GET /v1/accounts/{accountId}`|read|`Account`, with this gateway's reservations subtracted|
|`GET …/permissions`|read|`{policy, allowedKinds}`|
|`POST …/previews` (`Intent`)|preview|`Preview`|
|`POST …/operations` (`Intent`, `Idempotency-Key: <UUIDv4>`)|pay|202 new, 200 replay, 202 while reconciliation is required|
|`GET …/operations/{opId}`|read|`Operation`|
|`GET …/operations/{opId}/receipt`|read|`Receipt`, or 409 `NOT_CONFIRMED`|

Rules a client must follow:

- Retry a write only with the same key and intent. A new key is a new payment.
- A refusal returns an error with `opId`. That operation is terminal; replaying the key returns it.
- `reconciliation_required` means the outcome is unknown. Poll; do not pay again.
- One unresolved attempt per account. Others get `BUSY`.
- Payment (`phase`) and delivery (`delivery`) are separate facts.

## Buying the report with a direct payment

A direct payment of exactly 2000000 lovelace to the reference merchant (`PROBE_TERMS` in `@warppact/commerce`) buys `report-v1`, the current Preprod protocol parameters. This is the direct ADA fallback (decision D13), not x402.

1. Before signing, the merchant freezes the report. If it cannot, the request ends with `COMMERCE_UNAVAILABLE` and nothing is paid.
2. The operation shows `delivery: waiting`. After the payment is confirmed the merchant reads the chain itself and releases the frozen bytes. The receipt then has `delivery: delivered`, `resourceId`, `resourceHash` and `resource`.
3. A lost merchant answer leaves the payment `confirmed` and the delivery `waiting`. It is asked again on every pass. The account is free for other payments.
4. After a rollback the delivery is `disputed` and the delivered bytes stay in the receipt.

Any other amount or destination is a plain payment with `delivery: none`. The merchant runs inside the gateway process and keeps its records in `merchant/` beside the database. It never receives signed bytes.

## Owner activity (read-only)

The operator registers a public descriptor and runs `pair`. The console sends the code to `POST /owner/v1/session` (`{"code":"…"}`, exact `Origin`) and gets a 15-minute `HttpOnly; SameSite=Strict` cookie and `{accountId, expiresAtMs}`. Then `GET /owner/v1/accounts` and `GET /owner/v1/activity/{accountId}?cursor=`. It cannot sign or administer anything.

## Operator commands

Set `WP_DB` (inside a mode-0700 directory) and `WP_NETWORK`, build, then `node off-chain/gateway/dist/main.js` with no arguments for usage. Tokens are written only to a new mode-0600 file. The token and session hashing key is `$WP_DB.key`.

### Live start (Preprod)

Before the first start: the account has a confirmed `Set`, `signer-launch.mjs config` (E02) has written `signer-config.json`, the three users exist (below), and pinned Aiken 1.1.24 is on `PATH`. Build all packages, then:

1. As the gateway user: `register-account <descriptor.json>`, `add-principal`, `issue-token`.
2. As the signer user, under `env -i`: `node --disable-sigusr1 off-chain/gateway/dist/main.js signer`. It prints when its 241 s quarantine starts and ends. Use this or E02's `signer-launch.mjs start`, never both.
3. As the gateway user, under `env -i`: `node off-chain/gateway/dist/main.js serve`.

`GET /health` is `ready: true` only when the provider answers for the right network and the signer is out of quarantine. It waits up to 12 s, because the provider check is several reads with retries. If that is not enough, a good provider answer from the last minute stands; the signer is always asked. `serve` prints why it is not ready: `provider_timeout`, `provider_unavailable`, `network_mismatch`, `signer_busy` or `signer_unavailable`. A client should allow 15 s. `serve` needs exactly one account in `signer-config.json`; a missing setting stops it by name.

### Delegate operating inputs

`signer-config.json` lists 1 to 8 fee inputs and one separate collateral. Before each payment the gateway re-reads them and spends the largest fee input that is still unspent. Every input must be plain ADA at the delegate address, and all live inputs together may not exceed 10 ADA. A fee input is used once: the change of a payment is not in the signer's list. When the list is used up, payments stop with `PROVIDER_UNAVAILABLE` until the operator writes a new config and restarts the signer. Nothing refills it.

The engine needs room for its fee bound and change, so a 2 ADA input is refused with `COST_LIMIT`; 3 ADA works in the tests.

## Signer process

`startSignerWorker` serves one method, `authorizePay(draft, preview)`, on a private Unix socket with HMAC challenge and response, a 128 KiB frame limit and an account allowlist. The key-holding, body-verifying backend is injected; live use takes it from the wallet engine and runs the worker as a separate OS user. `socketMode: 0o660` and a group-readable (0640) IPC secret allow that split.

### Signer environment

Three different non-root users run the signer, the gateway and the agent. One IPC group exists only for this socket: the gateway is its only added member, it is nobody's primary group, and the agent is not in it.

|Path|Owner:group|Mode|
|---|---|---|
|signer directory (`signer.sock`, `ipc.key`)|signer:IPC|02750|
|`ipc.key`|signer:IPC|0640, from `create-ipc-secret`|
|`signer.sock`|signer:IPC|0660|
|delegate key, in a directory only the signer can write|signer|0600|
|gateway data directory|gateway|0700|

Generate a delegate key under `umask 077` or write it with `writeSecretFile`; never narrow it with `chmod` afterwards. Start each role with an empty environment plus its own variables (`env -i`), and the signer with `--disable-sigusr1`. `serve` and `signer` call `prepareSignerEnvironment` first, which refuses wrong users, groups, modes, owners, links and inherited credentials. The environment check only catches accidents: code injected through `NODE_OPTIONS` has already run by then, so `env -i` is the control. Mode checks do not see ACLs, and membership of the IPC group has to be checked when the users are provisioned.

## Sending and reconciliation

- Nothing is signed when the local clock is more than 2 s behind the chain tip, or the tip is more than 120 s old.
- A committed attempt is sent once by the engine. After a lost answer or a restart the gateway sends the same stored bytes again while they are valid, and only if the chain has not seen them.
- The validity bound is read from the gateway database, so an attempt that expired while the gateway was down is released after two blocks of evidence. The signer holds the same account input for 30 s more and answers `BUSY`.
- The chain is read every 20 s. A confirmed or failed attempt is read every 10 minutes until finality, to catch a rollback.

## Assumptions on the wallet port

`observe` must report `depth` as confirmations of the evidence for `included`, `expiredUnspent` and `conflicting`; `expiredUnspent`/`conflicting` release a reservation only at depth 2 or more. `point.slot` for `unseen` must be the current view slot, which bounds same-bytes replay.

## Test adapter for E05/E06

`node verification/E04/fixture-server.mjs <empty-private-directory> [console-origin]` runs this gateway over a scripted chain. Everything it returns is fabricated.

## Checks

`node --test verification/E04/E04-T01.test.mjs` (local fixtures, no chain) and `node --test verification/E04/E04-T02.test.mjs` (real engine and signer, local chain, needs pinned Aiken). `verification/E04/E04-T03.test.mjs` adds the merchant in the same way. All need Linux or macOS and a non-root user. The last T02 case repeats the restart, lost answer and concurrency checks on a real local devnet and is skipped otherwise:

```sh
yaci-devkit up --enable-yaci-store            # own terminal; ports 8080, 10000, 3001
WP_E04_DEVNET=1 node --test verification/E04/E04-T02.test.mjs
```
