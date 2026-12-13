# Deployment and self-hosting

Use Node 22.22.0/npm 10.9.4, Aiken v1.1.24 and Docker Compose for the checked-in topology. Development source entrypoints run TypeScript under Node; the repository loader resolves private workspace packages in containers. There is no public npm install or production-ready hosted deployment implied.

```sh
npm ci --ignore-scripts
(cd on-chain && aiken build)
npm run build
npm run build:v2
cp deploy/v2/.env.example deploy/v2/.env
```

Fill the [configuration](configuration.md) and externally provision required secret files before continuing. Do not use copied public test identities as credentials. Owner keys never enter container mounts. `on-chain/plutus.json` is generated and gitignored, but runtime core builders read it; retain the exact matching build and registry.

Preprod Create/Configure require a published and registered Guard plus `WARPPACT_GUARD_REF=txHash#index`. Use the verified [deployment runbook](../../../deploy/v2/README.md) and owner-controlled `buildDeployScriptTx`, `loadCoreGuard`, `buildRegisterGuardTx` interfaces. Publishing/registering requires externally funded owner signatures; it is not performed by documentation builds.

```sh
docker compose -f deploy/v2/compose.yaml config --quiet
docker compose -f deploy/v2/compose.yaml up -d --wait
docker compose -f deploy/v2/compose.yaml ps
curl --fail http://127.0.0.1:8080/health?strict=1
curl --fail http://127.0.0.1:8083/health
```

## Runtime topology

Seven services: postgres, observer, api, gateway, merchant, web and site. The postgres container is reserved infrastructure; current org API and gateway persistence use SQLite WAL. There is no wired `pg` driver. PostgreSQL DDL/RLS files describe a future cutover, not the live database.

`observer` is read-only. `api` owns tenant/member/projection data. `gateway` owns per-vault durable attempts/outbox and protected delegate signing. `merchant` owns orders/delivery state. `web` builds unsigned owner actions, assembles wallet witnesses and exposes a constrained node submission boundary. `site` serves static assets including the documentation portal. Owner wallets sign locally through CIP-30 or an independent owner path.

Compose binds public host ports to loopback; secret files, volume UID/GID/modes, network isolation and image digests are defined in [compose.yaml](../../../deploy/v2/compose.yaml). Ensure gateway SQLite directory is UID 1000-owned and mode 0700 before startup. Do not expose loopback HTTP services directly to the public internet; public TLS/authorization operations are not completed release work.

## Storage and restart

Preserve `api_data`, `gateway_sqlite` and merchant order data together with matching private HMAC/sealing/keystore material. Named volume paths and secret targets are in Compose. Snapshot SQLite consistently including WAL, preferably with SQLite online backup or after a graceful stop. Copying only a live `.sqlite` file may omit committed WAL state. Store backups privately and test restore to an isolated read-only environment first.

`docker compose stop` is a reversible stop that preserves volumes. Do not remove volumes as a restart procedure. Following restoration, reconcile every signed/submitted/unknown operation against independent chain state before enabling writers. Lost sealing keys may prevent recovery of encrypted signed attempts; preserve those keys separately from public evidence.

Recorded Compose health/restart and local browser checks are in [deployment evidence](../../../verification/v2/deployment/compose-health.json). Automated disaster-recovery drills, public TLS and production observability remain open. [Recovery procedure](recovery.md).

## Operator bootstrap and process entrypoints

No public login/password service is supplied. The trusted deployment operator maps a human user UUID to a short-lived session using `issueHumanToken` from the organization HTTP module and the `sessionKey` returned by `deriveHmacKeys` for the same trimmed API HMAC secret used by the runtime. Write the resulting token only to a private file for the human operator; never expose the HMAC derivation material to agents or clients. Organization enrollment then creates that user's owner membership. A human session authenticates database actions, not Cardano signatures.

Delegate material must be separately provisioned for its exact vault/grant. The source CLI `off-chain/gateway/src/v2/seal-keystore.ts` accepts `--input`, `--output`, `--sealing-key-file`, `--network`, `--org`, `--account` and creates a new encrypted mode-0600 keystore without overwriting an existing output. Do not confuse it with owner key storage. Credential provisioning/activation in the organization store and the owner-confirmed on-chain grant must agree before payments work.

For native self-hosting, run these five source entrypoints in separate supervised processes with the same environment/secret relationships shown in Compose: `off-chain/engine/src/v2/observer-main.ts`, `off-chain/org/src/base/api-main.ts`, `off-chain/gateway/src/v2/main.ts`, `off-chain/commerce/src/v2/merchant-main.ts`, `off-chain/web/src/v2/server-main.ts`. The API parser defaults to `:memory:` when `WARPPACT_API_SQLITE_PATH` is absent, so a persistent deployment must set it explicitly. Standalone execution does not automatically wire treasury execution dependencies or start remote MCP/OAuth services.
