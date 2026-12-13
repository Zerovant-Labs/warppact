# WarpPact V2 Deployment Runbook

Use this runbook to configure and start the V2 services. See the [release verification guide](../../release/v2/README.md#verify-the-release) for replay commands and the [Preprod manifest](../../release/v2/preprod-manifest-v2.json) for recorded deployment identities.

## Prerequisites

1. Copy `.env.example` to `.env` and set `NETWORK=preprod`, `WARPPACT_GENESIS_HASH` (`162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86` for Preprod), `WARPPACT_PROVIDER_PROFILE`, and `WARPPACT_BLOCKFROST_URL` matching your API key (`https://cardano-preprod.blockfrost.io/api/v0` or Demeter `/api/v0`).
2. Create local secret files inside `./secrets/` (outside git tracking, strict permissions, never committed):
   - `pg_password.txt` (PostgreSQL role password for future PG container bootstrap; readable by UID `70` for `postgres` and UID `1000` for `observer`/`api`)
   - `provider_api_key.txt` (Cardano provider API credential; readable by UID `1000` for `observer`/`gateway`/`web`)
   - `api_hmac_key.txt` (32+ byte org API HMAC key; readable by UID `1000` for `api`/`gateway`)
   - `delegate_keystore.enc` (encrypted delegate keystore; readable only by UID `1000` on `gateway`)
   - `gateway_sealing_key.txt` (32-byte AES-256-GCM sealing key for SQLite `signed_ref`; readable only by UID `1000` on `gateway`)
   - `merchant_hmac_key.txt` (merchant HMAC verification secret; readable only by UID `1000` on `merchant`)
3. Owner keys never enter container secret mounts. Owner signing executes in the browser via CIP-30 or offline via the local owner recovery CLI.
4. Publish and register `v2/guard` once on Preprod (`buildDeployScriptTx` with `loadCoreGuard()` + `buildRegisterGuardTx` in `on-chain/lib/v2/core/tx-builder.ts`) and set `WARPPACT_GUARD_REF` in `.env` to that unspent reference script UTxO (`txHash#index`) before building `Create` or `Configure` transactions on Preprod. Also verify `WARPPACT_CATALOG_FILE` (default `./merchant-catalog.json` inside `deploy/v2/`). Digest-pinned images in `compose.yaml` use exact `@sha256:...` digests for `postgres:16.8-alpine`, `node:22.22.0-alpine`, and `nginx:1.27.4-alpine`.
5. Compile the Aiken blueprint (`on-chain/plutus.json` is gitignored and read by `tx-builder.ts` at runtime): `(cd on-chain && aiken build)`.

## Clean Checkout Verification and Start

Validate Compose syntax and non-root volume prep first:

```sh
docker compose -f deploy/v2/compose.yaml config --quiet
```

When starting the full integrated runtime:

```sh
npm ci --ignore-scripts
(cd on-chain && aiken build)
npm run build:v2
docker compose -f deploy/v2/compose.yaml up -d --wait
```

Note on `gateway_sqlite` volume ownership: `off-chain/gateway/src/v2/index.ts` requires `WARPPACT_SQLITE_DIR` to be owned by UID `1000` with `0700` permissions. Ensure the `gateway_sqlite` volume mount (`/var/lib/warppact-gateway`) is owned by UID `1000:1000` before `gateway` starts so `gateway` creates `/var/lib/warppact-gateway/vaults` with mode `0700`.

## Service Roles, Non-Root UIDs, and Isolation

| Service | Non-Root UID:GID | Network | Security & Secret Posture |
|---|---|---|---|
| `postgres` | `70:70` | `db_internal` (no internet egress) | `read_only`, `cap_drop: ALL`, `pg_password` mount only (reserved service; live persistence uses SQLite today) |
| `observer` | `1000:1000` | `db_internal`, `app_net` | `read_only`, `WARPPACT_OBSERVER_MODE: read-only`, zero signing keys |
| `api` | `1000:1000` | `db_internal`, `app_net` | `read_only`, `cap_drop: ALL`, org RBAC and SQLite persistence (`WARPPACT_API_SQLITE_PATH` on `api_data`) |
| `gateway` | `1000:1000` | `app_net` | `read_only`, isolated SQLite WAL outbox, 4-vault FIFO router, reads `api_data` + `api_hmac_key` |
| `merchant` | `1000:1000` | `app_net` | `read_only`, loads `WARPPACT_CATALOG_FILE`; reports `x402Available: false` without `WARPPACT_FACILITATOR_URL` |
| `web` | `1000:1000` | `app_net` | `read_only`, V1 + V2 console server with `provider_api_key` only (zero owner keys) |
| `site` | `101:101` | `app_net` | `read_only`, unprivileged `nginx-site.conf` on port `8080`, zero signing endpoints |

## Monitoring and Mismatch Recovery

Monitor four operational signals continuously (`14-DEPLOYMENT-AND-RELEASE.md`):

1. Observer chain tip lag (`WARPPACT_TIP_MAX_LAG_SLOTS`, fail-closed stale threshold `120` slots).
2. Unresolved gateway operation age in SQLite `operation` table.
3. Worker container `/health` status across all seven services.
4. SQLite outbox state consistency between `api_data` and `gateway_sqlite` backups.

On ledger/projection mismatch:

1. Pause gateway queues immediately (`SUSPEND` / stop new executions) and preserve `api_data` and `gateway_sqlite` SQLite snapshots as evidence.
2. Reconcile directly against an independent synced Cardano node.
3. Revert only the application container image digest with a compatible database schema; never restore stale signing state.
4. For gateway-off owner exit without backend services, run `warppact-v2 recovery-plan --input ./recovery-input.json` (invoked directly in this repository via `node off-chain/sdk/src/v2/cli.ts recovery-plan --input ./recovery-input.json`) against an independent node readback.
