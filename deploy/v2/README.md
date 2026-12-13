# WarpPact V2 Deployment Runbook

## Prerequisites

1. Copy `.env.example` to `.env` and set `NETWORK=preprod`, `WARPPACT_GENESIS_HASH`, and `WARPPACT_PROVIDER_PROFILE`.
2. Create local secret files inside `./secrets/` (mode `0600`, never committed to git):
   - `pg_password.txt`
   - `provider_api_key.txt`
   - `api_hmac_key.txt`
   - `delegate_keystore.enc`
   - `merchant_hmac_key.txt`
3. Owner keys never enter container secret mounts; owner signing uses CIP-30 or the local offline recovery CLI.

## Clean Checkout Start

```sh
npm ci
npm run build:v2
docker compose -f deploy/v2/compose.yaml up -d --wait
```

## Service Roles and Isolation

- `postgres`: transactional projection and journal store.
- `observer`: read-only chain observer with zero signing secrets.
- `api`: authenticated tenant/org API and report projections.
- `gateway`: isolated scoped agent execution router with local SQLite outbox.
- `merchant`: reference x402 / merchant settlement verifier.
- `web`: V1 and V2 console server.
- `site`: static public documentation, plans, showcase, and read-only replay demo with zero signing endpoints.

## Mismatch and Rollback Procedure

1. On observer/journal mismatch, pause gateway queues and preserve SQLite + PostgreSQL evidence.
2. Reconcile directly against an independent synced Cardano node.
3. Revert only the application image digest with a compatible database schema; never restore stale signing state.
4. For independent owner exit without the gateway, run `warppact-v2 recovery-plan --input ./recovery-input.json`.
