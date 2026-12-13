# Changelog

All notable changes to WarpPact are documented in this file.

## Unreleased (V2 Integration)

### On-Chain (`on-chain/validators/v2`, `blueprint/v2/registry.json`)
- Added V2 Aiken v1.1.24 Plutus V3 validators (`v2/core`, shared `v2/guard` stake validator, `v2/governance`, `v2/payroll`, `v2/rewards`) using `WP2` (`575032`) marker tokens and `genesis32 + seed + initial_owners_hash32` parameterization.
- Reduced `v2/core` (`15383` B) and `v2/governance` (`15864` B) under the `16384`-byte Preprod transaction limit via the shared `v2/guard` settings validator, while aligning `v2/governance` budget/counter checks with `v2/core`.

### Off-Chain Engine, Gateway, Org & Commerce (`off-chain/*/src/v2`)
- **Engine (`@warppact/engine`)**: Added dual-observer failover (`blockfrost-koios`, `ogmios-kupo-koios`, fail-closed single-source read-only mode), V2 settlement transaction builder (`Create`, `Fund`, `Configure`, `Pay`, `Revoke`, `Close`, `Withdraw`), owner recovery planner, dotted-to-compact provider UTxO asset normalization, and `observeConfirmedTx` depth verification for Blockfrost address UTxO reads.
- **Gateway (`@warppact/gateway`)**: Added live CLI runtime (`off-chain/gateway/src/v2/main.ts`), shared `deriveHmacKeys` pepper/session derivation, AES-256-GCM encrypted delegate keystore (`keystore.ts`, `seal-keystore.ts`), DB-verified `vault-scripts.ts`, concurrent `delegate-pool.ts`, and fail-closed `503 SINGLE_SOURCE_READ_ONLY` enforcement.
- **Org (`@warppact/org`)**: Added multi-tenant RBAC, agent registration, credential provisioning, and SQLite WAL tenant-isolation runtime (`api-main.ts`) alongside PostgreSQL migration DDL (`001..003.sql`).
- **Commerce (`@warppact/commerce`)**: Added x402 order/quote/delivery CLI (`merchant-main.ts`) with merchant-operated and facilitator verification profiles plus direct-ADA fallback (`x402Available: false` when `WARPPACT_FACILITATOR_URL` is unset).
- **SDK, CLI, MCP & Web (`@warppact/sdk`, `@warppact/web`, `site/v2`, `deploy/v2`)**: Exposed `@warppact/sdk/v2` client/CLI/stdio+OAuth MCP adapters, 16 `/v2/*` console routes with CIP-30 multiwallet actions on `vaults`/`policies`/`security`/`activity`/`settings`, static landing/demo/pricing pages (`site/v2/`), and digest-pinned 7-service Docker Compose deployment (`deploy/v2/compose.yaml`).

### Documentation & Security
- Added root `LICENSE`, package licenses, `SECURITY.md`, `on-chain/THIRD-PARTY-NOTICES.md`, `release/v2/acceptance-record-v2.md`, `release/v2/preprod-manifest-v2.template.json`, and updated `README.md`.
- Note: V1 CI (`tools/ownership/check.mjs`, `.github/workflows/verify.yml`) remains scoped to V1 paths until `M14B` V2-inventory update; Preprod V2 live drills (`M02/M06/M07/M10/M13`) await operator execution.

## V0.1 (Cardano DevX Hackathon V1 Baseline)

- Initial V1 Aiken smart-account validator (`account.ak`, marker `5750`), `@warppact/v1` shared schemas, `@warppact/engine`, `@warppact/commerce`, `@warppact/gateway`, `@warppact/sdk`, `@warppact/web`, and Preprod deployment artifacts under `release/preprod/`.
