# Environment and provider configuration

Network labels accepted by live entrypoints are preprod/devnet; API scope uses the exact genesis digest. Mainnet is unsupported. Preprod requires independently funded owner, delegate fee/collateral and beneficiary test identities as applicable. No provider key or faucet access is implied by an example.

## Required deployment inputs

Use [deployment template](../../../deploy/v2/.env.example) and [Compose](../../../deploy/v2/compose.yaml). Secret filenames: pg_password.txt (reserved Postgres), provider_api_key.txt, api_hmac_key.txt, delegate_keystore.enc, gateway_sealing_key.txt, merchant_hmac_key.txt. Keys must be externally provisioned in the expected format with restricted permissions; empty files are not valid configuration. [Deployment runbook](../../../deploy/v2/README.md) defines mounts/ownership.

Provider profiles include blockfrost-koios, koios-preprod and ogmios-kupo. Execution requires independent agreeing observations; single-source Koios mode is read-only and gateway returns 503 SINGLE_SOURCE_READ_ONLY. Verify genesis, protocol parameters, current tip and output hydration. A profile name alone does not provide two working sources. The release records a Blockfrost Preprod sunset announcement for 30 December 2026; treat that as a dated operator dependency and recheck service availability before use.

Default external loopback ports are web 8080, site 8081, API 8082, gateway 8083, merchant 8084; observer 8091 is internal in Compose. Host port overrides do not change the container listening port. WARPPACT_GUARD_REF must identify the correct registered/published unspent Guard reference for owner Create/Configure. WARPPACT_FACILITATOR_URL is optional and never establishes x402 verification by itself.

Live SQLite state uses WARPPACT_API_SQLITE_PATH and WARPPACT_SQLITE_DIR; merchant state uses WARPPACT_MERCHANT_DATA_DIR. PostgreSQL host/user variables are reserved plumbing; no pg runtime driver is active. Secret backups must preserve matching sealing/HMAC keys and encrypted keystore alongside consistent database snapshots.

## Source-derived variable inventory

The list below is extracted from actual environment accesses and Compose keys. Consult each parser for defaults, format and conditional requirements. SDK WP_* names differ from service WARPPACT_* names. Do not assume a variable read by a parser is forwarded by Compose.

| Source | Variables |
|---|---|
| [deploy/v2/compose.yaml](../../../deploy/v2/compose.yaml) | `NETWORK`, `NODE_OPTIONS`, `POSTGRES_DB`, `POSTGRES_PASSWORD_FILE`, `POSTGRES_USER`, `WARPPACT_ALLOWED_HOSTS`, `WARPPACT_ALLOW_LOOPBACK_HTTP`, `WARPPACT_API_HOST`, `WARPPACT_API_PORT`, `WARPPACT_API_SQLITE_PATH`, `WARPPACT_API_URL`, `WARPPACT_AUTH_HMAC_FILE`, `WARPPACT_BLOCKFROST_URL`, `WARPPACT_CATALOG_FILE`, `WARPPACT_DB_HOST`, `WARPPACT_DB_NAME`, `WARPPACT_DB_PORT`, `WARPPACT_DB_USER`, `WARPPACT_DELEGATE_KEY_FILE`, `WARPPACT_FACILITATOR_URL`, `WARPPACT_GATEWAY_HOST`, `WARPPACT_GATEWAY_PORT`, `WARPPACT_GATEWAY_URL`, `WARPPACT_GENESIS_HASH`, `WARPPACT_GUARD_REF`, `WARPPACT_KOIOS_URL`, `WARPPACT_KUPO_URL`, `WARPPACT_MERCHANT_ALLOWED_HOSTS`, `WARPPACT_MERCHANT_DATA_DIR`, `WARPPACT_MERCHANT_HMAC_FILE`, `WARPPACT_MERCHANT_HOST`, `WARPPACT_MERCHANT_PORT`, `WARPPACT_MERCHANT_URL`, `WARPPACT_MIN_CONFIRM_BLOCKS`, `WARPPACT_OBSERVER_HOST`, `WARPPACT_OBSERVER_MODE`, `WARPPACT_OBSERVER_PORT`, `WARPPACT_OBSERVER_URL`, `WARPPACT_OGMIOS_URL`, `WARPPACT_PG_PASSWORD_FILE`, `WARPPACT_PROVIDER_KEY_FILE`, `WARPPACT_PROVIDER_PROFILE`, `WARPPACT_SEALING_KEY_FILE`, `WARPPACT_SECRETS_DIR`, `WARPPACT_SITE_PORT`, `WARPPACT_SQLITE_DIR`, `WARPPACT_TIP_MAX_LAG_SLOTS`, `WARPPACT_VAULT_READ_URL`, `WARPPACT_WEB_HOST`, `WARPPACT_WEB_PORT` |
| [deploy/v2/.env.example](../../../deploy/v2/.env.example) | `NETWORK`, `WARPPACT_API_PORT`, `WARPPACT_BLOCKFROST_URL`, `WARPPACT_CATALOG_FILE`, `WARPPACT_FACILITATOR_URL`, `WARPPACT_GATEWAY_PORT`, `WARPPACT_GENESIS_HASH`, `WARPPACT_GUARD_REF`, `WARPPACT_KOIOS_TOKEN`, `WARPPACT_KOIOS_URL`, `WARPPACT_MERCHANT_PORT`, `WARPPACT_MIN_CONFIRM_BLOCKS`, `WARPPACT_PROVIDER_PROFILE`, `WARPPACT_SECRETS_DIR`, `WARPPACT_SITE_PORT`, `WARPPACT_TIP_MAX_LAG_SLOTS`, `WARPPACT_WEB_PORT` |
| [off-chain/engine/src/v2/observer-main.ts](../../../off-chain/engine/src/v2/observer-main.ts) | `BLOCKFROST_PROJECT_ID`, `NETWORK`, `WARPPACT_BLOCKFROST_URL`, `WARPPACT_GENESIS_HASH`, `WARPPACT_KOIOS_TOKEN`, `WARPPACT_KOIOS_TOKEN_FILE`, `WARPPACT_KOIOS_URL`, `WARPPACT_KUPO_URL`, `WARPPACT_MIN_CONFIRM_BLOCKS`, `WARPPACT_OBSERVER_HOST`, `WARPPACT_OBSERVER_MODE`, `WARPPACT_OBSERVER_PORT`, `WARPPACT_OGMIOS_URL`, `WARPPACT_PG_PASSWORD_FILE`, `WARPPACT_PROVIDER_KEY_FILE`, `WARPPACT_PROVIDER_PROFILE`, `WARPPACT_TIP_MAX_LAG_SLOTS` |
| [off-chain/org/src/base/api-main.ts](../../../off-chain/org/src/base/api-main.ts) | `NETWORK`, `WARPPACT_API_HOST`, `WARPPACT_API_PORT`, `WARPPACT_API_SQLITE_PATH`, `WARPPACT_AUTH_HMAC_FILE`, `WARPPACT_GENESIS_HASH`, `WARPPACT_OBSERVER_URL`, `WARPPACT_PG_PASSWORD_FILE` |
| [off-chain/gateway/src/v2/main.ts](../../../off-chain/gateway/src/v2/main.ts) | `BLOCKFROST_PROJECT_ID`, `NETWORK`, `WARPPACT_ALLOWED_HOSTS`, `WARPPACT_ALLOW_EPHEMERAL_SEALING_KEY`, `WARPPACT_API_SQLITE_PATH`, `WARPPACT_API_URL`, `WARPPACT_AUTH_HMAC_FILE`, `WARPPACT_BLOCKFROST_URL`, `WARPPACT_DELEGATE_KEY_FILE`, `WARPPACT_GATEWAY_HOST`, `WARPPACT_GATEWAY_PORT`, `WARPPACT_GENESIS_HASH`, `WARPPACT_KOIOS_TOKEN`, `WARPPACT_KOIOS_TOKEN_FILE`, `WARPPACT_KOIOS_URL`, `WARPPACT_KUPO_URL`, `WARPPACT_MIN_CONFIRM_BLOCKS`, `WARPPACT_OBSERVER_URL`, `WARPPACT_OGMIOS_URL`, `WARPPACT_PROVIDER_KEY_FILE`, `WARPPACT_PROVIDER_PROFILE`, `WARPPACT_SEALING_KEY_FILE`, `WARPPACT_SQLITE_DIR` |
| [off-chain/commerce/src/v2/merchant-main.ts](../../../off-chain/commerce/src/v2/merchant-main.ts) | `NETWORK`, `WARPPACT_ALLOWED_HOSTS`, `WARPPACT_ALLOW_LOOPBACK_HTTP`, `WARPPACT_CATALOG_FILE`, `WARPPACT_FACILITATOR_URL`, `WARPPACT_GENESIS_HASH`, `WARPPACT_MERCHANT_ACCESS_TOKEN_FILE`, `WARPPACT_MERCHANT_ALLOWED_HOSTS`, `WARPPACT_MERCHANT_ALLOWED_ORIGINS`, `WARPPACT_MERCHANT_DATA_DIR`, `WARPPACT_MERCHANT_HMAC_FILE`, `WARPPACT_MERCHANT_HOST`, `WARPPACT_MERCHANT_PORT`, `WARPPACT_MERCHANT_PROFILE`, `WARPPACT_MERCHANT_RESOURCE_PATH`, `WARPPACT_NODE_SUBMIT_URL`, `WARPPACT_OBSERVER_URL`, `WARPPACT_VAULT_OWNERS_FILE`, `WARPPACT_VAULT_READ_URL` |
| [off-chain/web/src/v2/server-main.ts](../../../off-chain/web/src/v2/server-main.ts) | `BLOCKFROST_PROJECT_ID`, `NETWORK`, `WARPPACT_ALLOWED_HOSTS`, `WARPPACT_API_URL`, `WARPPACT_BLOCKFROST_URL`, `WARPPACT_GATEWAY_URL`, `WARPPACT_GENESIS_HASH`, `WARPPACT_GUARD_REF`, `WARPPACT_KOIOS_TOKEN`, `WARPPACT_KOIOS_TOKEN_FILE`, `WARPPACT_KOIOS_URL`, `WARPPACT_KUPO_URL`, `WARPPACT_MERCHANT_URL`, `WARPPACT_NODE_SUBMIT_URL`, `WARPPACT_OBSERVER_URL`, `WARPPACT_OGMIOS_URL`, `WARPPACT_PROVIDER_KEY_FILE`, `WARPPACT_PROVIDER_PROFILE`, `WARPPACT_WEB_HOST`, `WARPPACT_WEB_PORT` |
| [off-chain/sdk/src/v2/cli.ts](../../../off-chain/sdk/src/v2/cli.ts) | `WP_AGENT_TOKEN_FILE`, `WP_GATEWAY_PORT`, `WP_GATEWAY_URL`, `WP_TOKEN_FILE` |

## Current template (verbatim)

```dotenv
# WarpPact V2 environment configuration template (zero secrets stored here)
# Copy to deploy/v2/.env before starting the stack; never commit deploy/v2/.env.
NETWORK=preprod
# Verified 64-char lowercase hex Preprod Shelley genesis digest.
WARPPACT_GENESIS_HASH=162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86
WARPPACT_PROVIDER_PROFILE=blockfrost-koios
# Optional overrides for Preprod providers (e.g. https://cardano-preprod.blockfrost.io/api/v0 or Demeter mirror), shared guard script UTxO (txHash#index), catalog, and x402 facilitator
WARPPACT_BLOCKFROST_URL=
# WARPPACT_KOIOS_URL=https://preprod.koios.rest/api/v1
# WARPPACT_KOIOS_TOKEN=
WARPPACT_GUARD_REF=
WARPPACT_CATALOG_FILE=/app/deploy/v2/merchant-catalog.json
WARPPACT_FACILITATOR_URL=

# Fail-closed observer thresholds (slots lag and canonical block depth)
WARPPACT_TIP_MAX_LAG_SLOTS=120
WARPPACT_MIN_CONFIRM_BLOCKS=3

# Loopback-bound service ports
WARPPACT_WEB_PORT=8080
WARPPACT_SITE_PORT=8081
WARPPACT_API_PORT=8082
WARPPACT_GATEWAY_PORT=8083
WARPPACT_MERCHANT_PORT=8084

# Local file secret mounts directory (mode 0600/0400 files, never commit secrets/)
WARPPACT_SECRETS_DIR=./secrets
```
