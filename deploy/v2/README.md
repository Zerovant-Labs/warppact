# WarpPact V2 Deployment Runbook

## Prerequisites

1. Copy `.env.example` to `.env` and set `NETWORK=preprod`, `WARPPACT_GENESIS_HASH` (verified 64-char Preprod Shelley genesis digest), and `WARPPACT_PROVIDER_PROFILE`.
2. Create local secret files inside `./secrets/` (outside git tracking, strict permissions, never committed):
   - `pg_password.txt` (PostgreSQL role password; readable by UID `70` for `postgres` and UID `1000` for `observer`/`api`)
   - `provider_api_key.txt` (Cardano provider API credential; readable by UID `1000`)
   - `api_hmac_key.txt` (32+ byte org API HMAC key; readable by UID `1000`)
   - `delegate_keystore.enc` (encrypted delegate keystore; readable only by UID `1000` on `gateway`)
   - `gateway_sealing_key.txt` (32-byte AES-256-GCM sealing key for SQLite `signed_ref`; readable only by UID `1000` on `gateway`)
   - `merchant_hmac_key.txt` (merchant HMAC verification secret; readable only by UID `1000` on `merchant`)
3. Owner keys never enter container secret mounts. Owner signing executes in the browser via CIP-30 or offline via the local owner recovery CLI.
4. Before `M14` release seal, replace the `@sha256:0000...` digest-pin placeholders in `compose.yaml` with verified registry `@sha256` image digests recorded in `release/v2` deployment manifest.

## Clean Checkout Verification and Start

Validate Compose syntax and non-root volume prep first:

```sh
docker compose -f deploy/v2/compose.yaml config --quiet
```

When starting the full integrated runtime after Wave B (`M05B`/`M06B`/`M07B`/`M08B`/`M13B` service entrypoints wired):

```sh
npm ci
npm run build:v2
docker compose -f deploy/v2/compose.yaml up -d --wait
```

Note on `gateway_sqlite` volume ownership: `off-chain/gateway/src/v2/index.ts` requires `WARPPACT_SQLITE_DIR` to be owned by UID `1000` with `0700` permissions. Ensure the `gateway_sqlite` volume mount (`/var/lib/warppact-gateway`) is owned by UID `1000:1000` before `gateway` starts so `gateway` creates `/var/lib/warppact-gateway/vaults` with mode `0700`.

## Service Roles, Non-Root UIDs, and Isolation

| Service | Non-Root UID:GID | Network | Security & Secret Posture |
|---|---|---|---|
| `postgres` | `70:70` | `db_internal` (no internet egress) | `read_only`, `cap_drop: ALL`, `pg_password` mount only |
| `observer` | `1000:1000` | `db_internal`, `app_net` | `read_only`, `WARPPACT_OBSERVER_MODE: read-only`, zero signing keys |
| `api` | `1000:1000` | `db_internal`, `app_net` | `read_only`, `cap_drop: ALL`, org RBAC and PG projections |
| `gateway` | `1000:1000` | `app_net` | `read_only`, isolated SQLite WAL outbox, 4-vault FIFO router |
| `merchant` | `1000:1000` | `app_net` | `read_only`, reference x402 / merchant settlement verifier |
| `web` | `1000:1000` | `app_net` | `read_only`, V1 + V2 console server, zero secret mounts |
| `site` | `101:101` | `app_net` | `read_only`, unprivileged `nginx-site.conf` on port `8080`, zero signing endpoints |

## Monitoring and Mismatch Recovery

Monitor four operational signals continuously (`14-DEPLOYMENT-AND-RELEASE.md`):

1. Observer chain tip lag (`WARPPACT_TIP_MAX_LAG_SLOTS`, fail-closed stale threshold `120` slots).
2. Unresolved gateway operation age in SQLite `operation` table.
3. Worker container `/health` status across all seven services.
4. SQLite outbox unacked sequence gaps relative to PostgreSQL `inbox`.

On ledger/projection mismatch:

1. Pause gateway queues immediately (`SUSPEND` / stop new executions) and preserve SQLite + PostgreSQL snapshots as evidence.
2. Reconcile directly against an independent synced Cardano node.
3. Revert only the application container image digest with a compatible database schema; never restore stale signing state.
4. For gateway-off owner exit without backend services, run `warppact-v2 recovery-plan --input ./recovery-input.json` against an independent node readback.
