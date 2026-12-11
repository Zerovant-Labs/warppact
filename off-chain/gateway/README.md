# @warppact/gateway

Owner E04, WP-PLAN-R2. Local, single-instance agent gateway: scoped authentication, durable operations in SQLite, an isolated signer socket and chain reconciliation. The ledger remains the authority; the gateway only narrows what an agent may ask for.

**Status: E04-T01, fixture-backed.** The wallet engine and merchant are injected ports. No live provider, key, chain or merchant is wired, and `serve`, `signer` and `startLive` fail closed with `PROVIDER_UNAVAILABLE`.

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

## Owner activity (read-only)

The operator registers a public descriptor and runs `pair`. The console sends the code to `POST /owner/v1/session` (`{"code":"…"}`, exact `Origin`) and gets a 15-minute `HttpOnly; SameSite=Strict` cookie and `{accountId, expiresAtMs}`. Then `GET /owner/v1/accounts` and `GET /owner/v1/activity/{accountId}?cursor=`. It cannot sign or administer anything.

## Operator commands

Set `WP_DB` (inside a mode-0700 directory) and `WP_NETWORK`, build, then `node off-chain/gateway/dist/main.js` with no arguments for usage. Tokens are written only to a new mode-0600 file. The token and session hashing key is `$WP_DB.key`.

## Signer process

`startSignerWorker` serves one method, `authorizePay(draft, preview)`, on a private Unix socket with HMAC challenge and response, a 128 KiB frame limit and an account allowlist. The key-holding, body-verifying backend is injected; live use takes it from the wallet engine (E04-T02) and runs the worker as a separate OS user. `socketMode: 0o660` and a group-readable (0640) IPC secret allow that split.

### Signer environment

Three different non-root users run the signer, the gateway and the agent. One IPC group exists only for this socket: the gateway is its only added member, it is nobody's primary group, and the agent is not in it.

|Path|Owner:group|Mode|
|---|---|---|
|signer directory (`signer.sock`, `ipc.key`)|signer:IPC|02750|
|`ipc.key`|signer:IPC|0640, from `create-ipc-secret`|
|`signer.sock`|signer:IPC|0660|
|delegate key, in a directory only the signer can write|signer|0600|
|gateway data directory|gateway|0700|

Generate a delegate key under `umask 077` or write it with `writeSecretFile`; never narrow it with `chmod` afterwards. Start each role with an empty environment plus its own variables (`env -i`), and the signer with `--disable-sigusr1`. Both live entry points (E04-T02) call `prepareSignerEnvironment` first, which refuses wrong users, groups, modes, owners, links and inherited credentials. The environment check only catches accidents: code injected through `NODE_OPTIONS` has already run by then, so `env -i` is the control. Mode checks do not see ACLs, and membership of the IPC group has to be checked when the users are provisioned.

## Assumptions on the wallet port

For E04-T02 to hold, `observe` must report `depth` as confirmations of the evidence for `included`, `expiredUnspent` and `conflicting`; `expiredUnspent`/`conflicting` release a reservation only at depth 2 or more. `point.slot` for `unseen` must be the current view slot, which bounds same-bytes replay.

## Test adapter for E05/E06

`node verification/E04/fixture-server.mjs <empty-private-directory> [console-origin]` runs this gateway over a scripted chain. Everything it returns is fabricated.

## Checks

`node --test verification/E04/E04-T01.test.mjs` (local fixtures, no chain).
