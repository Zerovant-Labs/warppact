# WarpPact V2 Acceptance Record and Honest Limitations

**Release State:** `PREPROD_CORE_GATEWAY_PAYROLL_VERIFIED` (`M14B` documentation, `OP-01..OP-05` reconciliation, and `preprod-manifest-v2.json` populated with `sha: "PENDING_M14B_SEAL_MERGE"`; clean-clone `L4` replay and final release seal pending).

See reconciled `M14B` release artifacts:
- [`release-status.md`](release-status.md) (`REP-01..REP-10` audit reconciliation)
- [`requirements-matrix.md`](requirements-matrix.md) (`116/116` requirement-level traceability)
- [`known-limitations.md`](known-limitations.md) (security, operational, and scope disclosures)
- [`operator-validation-report.md`](operator-validation-report.md) (honest `OP-01..OP-05` status and Preprod cost parameters)
- [`preprod-manifest-v2.json`](preprod-manifest-v2.json) and [`preprod-evidence-v2.json`](preprod-evidence-v2.json)

## 1. Pinned Compiled V2 Validators (`blueprint/v2/registry.json`)

| Validator | Script Hash | Unapplied Size (Bytes) | Parameters |
|---|---|---|---|
| `v2/core` | `484b2642be35fbe05206b2e2ac5ffd394cdc697eca8f734fc23bce8a` | `15383` | `genesis32, seed, initial_owners_hash32` |
| `v2/guard` | `4b5269970ac874320bbb889182bb37992995b13b9fb8ece5a66e8003` | `7251` | none (publish + register stake cred once per network) |
| `v2/governance` | `358d4dea566004408e207e939aa173db754908c151a49fad5f5bbaf3` | `15864` | `genesis32, seed, initial_owners_hash32` |
| `v2/payroll` | `617c419725caeb8b399bde6d0f86951a8d7b5a186702a1b85cd07ed3` | `6568` | `genesis32, seed` |
| `v2/rewards` | `c764c3354b7ebbdb2226887bcba4151fc4d2bed41521c2541273223f8` | `6908` | `genesis32, seed, attestor_vk` |

Marker token name hex: `575032` (`WP2`). Every unapplied validator compiles under the `16384`-byte Preprod transaction limit; parameterized `v2/core` publication signed on Preprod measured `15750` bytes (`30b761e7...`, `origin/ops/v2-l3-host` `bcd9158`), while parameterized `v2/governance` Preprod publish tx size has not yet been measured on chain.

## 2. Honest Readiness Classification (`P0` vs Post-Hackathon `P2`)

### Active Hackathon (`Preprod` / `M14`) Status

| Area | Current State | Notes |
|---|---|---|
| Local Aiken contracts & V2 build | `PASS` (local checks) | 5 validators compiled; `npm run build` and `npm run build:v2` succeed locally. |
| Web console V2 (`16` `/v2/*` routes) & Merchant CLI | `PASS` (unit + Playwright + mock Koios) | All 16 routes render (`M13B` 42/42 across M07/M13); live CIP-30/API mutations are wired for `vaults`, `policies`, `security` recovery, `activity` receipts, `settings` enroll, and `overview` vault readback; secondary action buttons on remaining tabs are view/bootstrap scoped pending backend wiring. |
| Gateway V2 live CLI (`off-chain/gateway/src/v2/main.ts`) | `PASS` (Preprod + local subprocess) | `M05A/B` (`9/9`) and live subprocess `M05C` (`4/4`) pass with shared `deriveHmacKeys`, separate `WARPPACT_KOIOS_TOKEN(_FILE)`, `503 SINGLE_SOURCE_READ_ONLY` fail-closed readiness, DB `vault-scripts`, encrypted `keystore`, concurrent `delegate-pool`, and dotted/compact settlement asset normalization; live Preprod payment `af465f2b...` confirmed. |
| Live Preprod V2 drills (`M02`, `M06`, `M10`, `M13` core lifecycle) | `PASS` (confirmed on Cardano Preprod, `depth >= 3`) | Dual Blockfrost+Koios read/write verified (`5b354a3a...#0` `v2/guard` publish, partner `bcd9158` `fadbed5d...` `v2/guard` stake registration + `68b85635...#0` guard publish + `30b761e7...#0` `15,750`-byte `v2/core` publish, Lead `46300b3a...#0` `v2/core` publish for vault `8676113560168905b8a7c22cc276b9c3364e937765c16f11822bc6f2`), `Create` (`f0eb978a...`), `Fund` 100 tADA (`dadb9fed...`), `Configure` (`0eeeee4b...`), live HTTP Gateway `Pay` 2 tADA + 6 tADA over-cap `422 POLICY` refusal + idempotent replay (`af465f2b...`), `Revoke` (`37af3669...`) + post-revoke refusal (`POLICY_VIOLATION`), Gateway-OFF `Withdraw` 50 tADA (`7ea8276c...`), Gateway-OFF `Close` burning `WP2` (`a7cebed7...`), and M10 Payroll `CreateLock` (`f99e8158...`, script `7c0602c4c3c385ff30a2a04edbd2b1180850bff98a3c2520d4c2b618`) + `Claim` 3 tADA (`678dcf71...`). |
| Live Preprod USDM payment | `NOT_RUN` | No verified Preprod USDM policy/faucet exists in this workspace; synthetic native-asset tests only. |
| x402 Facilitator Settlement (`WARPPACT_FACILITATOR_URL`) | `INCOMPLETE` / `x402Available: false` | `merchant-main.ts` reports `x402Available: false` unless a facilitator URL is supplied; local M07 merchant-operated order profiles and direct ADA fallback pass, and live Preprod gateway direct ADA settlement is confirmed (`af465f2b...`). |
| Live Preprod `v2/rewards` & `v2/governance` transactions | `NOT_RUN` on Preprod (local checks pass) | M11 Rewards (`M11-prep`, `M11A`, `M11B`) and M12 Governance (`M12-prep`, `M12B`) pass local Aiken/off-chain suites; live Preprod transactions were scoped to core vault, guard, gateway, and payroll. Full Preprod tx hashes and slots are recorded in [`preprod-evidence-v2.json`](preprod-evidence-v2.json). |
| Persistence runtime | `SQLite WAL` | Live `api-main.ts` and `gateway` use SQLite (`WAL`) with tenant-isolation triggers; PostgreSQL container in `deploy/v2/compose.yaml` is reserved/unconnected today (`001_init.sql`..`003_guards.sql` DDL only). |
| M14 reconciliation & Compose verification | `VERIFIED_PREPROD_DEVNET_AND_COMPOSE` | `M14B` reporting reconciled, batched Yaci `S1`/`S2` (`ok: true`), `M14B.test.mjs` (`5/5`), and full 7-container Docker Compose boot (`postgres`, `observer`, `api`, `gateway`, `merchant`, `web`, `site` all `healthy` + restart persistence + Playwright `6/6` site / `16/16` web routes in `verification/v2/deployment/compose-health.json`) passed; external `OP-01..OP-05` interviews, live USDM, hosted x402, and independent clean-clone L4 replay remain honestly open. |

### Explicit Post-Hackathon (`P2` Out-of-Scope, Not Claimed)

- No external smart-contract audit (`ContractsLibrary v0.2.0` is pre-release beta and unaudited; WarpPact validators are unaudited).
- No mainnet deployment, mainnet readiness, or mainnet pilot (`on-chain` + off-chain V2 runtimes restrict usage to `preprod` and `devnet`).
- No production PostgreSQL cluster, backup/restore automation, TLS/HTTPS public domain termination, or metrics/alerting stack.
- Operator discovery interviews (`OP-01..OP-05`) are `NOT_RUN` (`0` external interviews, `0` paid pilots, `No Current Traction Claimed` in [`operator-validation-report.md`](operator-validation-report.md) and `site/v2/plans.html`).
- Blockfrost announced Preprod shutdown on `30 December 2026`; failover to Koios/Ogmios+Kupo is implemented in `off-chain/engine/src/v2/provider/index.ts`.

## 3. Contract Upgrade and Migration Notes

- V1 (`account.ak`, marker `5750`, `release/preprod/manifest-v1.json`) and V2 (`575032`) are isolated. Migrating from V1 to V2 requires the owner to withdraw/close V1 funds independently and create/fund a fresh V2 vault.
- V2 `v2/guard` is registered as an immutable Plutus stake credential whose `withdraw` / `publish` endpoints enforce settings validation for `Create` and `Configure`; never unregister the guard credential on an active network.
