# WarpPact V2 Acceptance Record and Honest Limitations

**Release State:** `IN_PROGRESS` (pre-M14 integration baseline; Preprod L3 live drills pending).

## 1. Pinned Compiled V2 Validators (`blueprint/v2/registry.json`)

| Validator | Script Hash | Unapplied Size (Bytes) | Parameters |
|---|---|---|---|
| `v2/core` | `484b2642be35fbe05206b2e2ac5ffd394cdc697eca8f734fc23bce8a` | `15383` | `genesis32, seed, initial_owners_hash32` |
| `v2/guard` | `4b5269970ac874320bbb889182bb37992995b13b9fb8ece5a66e8003` | `7251` | none (publish + register stake cred once per network) |
| `v2/governance` | `358d4dea566004408e207e939aa173db754908c151a49fad5f5bbaf3` | `15864` | `genesis32, seed, initial_owners_hash32` |
| `v2/payroll` | `617c419725caeb8b399bde6d0f86951a8d7b5a186702a1b85cd07ed3` | `6568` | `genesis32, seed` |
| `v2/rewards` | `c764c3354b7ebbdb2226887bcba4151fc4d2bed41521c2541273223f8` | `6908` | `genesis32, seed, attestor_vk` |

Marker token name hex: `575032` (`WP2`). Every validator fits under the `16384`-byte Preprod transaction limit.

## 2. Honest Readiness Classification (`P0` vs Post-Hackathon `P2`)

### Active Hackathon (`Preprod` / `M14`) Status

| Area | Current State | Notes |
|---|---|---|
| Local Aiken contracts & V2 build | `PASS` (local checks) | 5 validators compiled; `npm run build` and `npm run build:v2` succeed locally. |
| Web console V2 (`16` `/v2/*` routes) & Merchant CLI | `PASS` (unit + Playwright + mock Koios) | All 16 routes render (`M13B` 42/42 across M07/M13); live CIP-30/API mutations are wired for `vaults`, `policies`, `security` recovery, `activity` receipts, `settings` enroll, and `overview` vault readback; secondary action buttons on remaining tabs are view/bootstrap scoped pending backend wiring. |
| Gateway V2 live CLI (`off-chain/gateway/src/v2/main.ts`) | `PASS` (local subprocess & dotted-asset tests) | `M05A/B` (`9/9`) and live subprocess `M05C` (`4/4`) pass with shared `deriveHmacKeys`, separate `WARPPACT_KOIOS_TOKEN(_FILE)`, `503 SINGLE_SOURCE_READ_ONLY` fail-closed readiness, DB `vault-scripts`, encrypted `keystore`, concurrent `delegate-pool`, and dotted/compact settlement asset normalization. Live Preprod run awaits `L3` partner execution. |
| Live Preprod V2 drills (`M02`, `M06`, `M07`, `M10`, `M13`) | `NOT_RUN` | Requires Preprod `v2/guard` publish/register (`WARPPACT_GUARD_REF`), Gateway fixes, and human-signed Preprod CIP-30 + delegate txs. |
| Live Preprod USDM payment | `NOT_RUN` | No verified Preprod USDM policy/faucet exists in this workspace; synthetic native-asset tests only. |
| x402 Facilitator Settlement (`WARPPACT_FACILITATOR_URL`) | `INCOMPLETE` / `x402Available: false` | `merchant-main.ts` reports `x402Available: false` unless a facilitator URL is supplied; direct ADA fallback and merchant-operated order profiles work locally. |
| Persistence runtime | `SQLite WAL` | Live `api-main.ts` and `gateway` use SQLite (`WAL`) with tenant-isolation triggers; PostgreSQL container in `deploy/v2/compose.yaml` is reserved/unconnected today (`001_init.sql`..`003_guards.sql` DDL only). |
| M14 final reconciliation & clean-clone L4 review | `NOT_RUN` | `verification/v2/final/` will be populated only at `M14B`. |

### Explicit Post-Hackathon (`P2` Out-of-Scope, Not Claimed)

- No external smart-contract audit (`ContractsLibrary v0.2.0` is pre-release beta and unaudited; WarpPact validators are unaudited).
- No mainnet deployment, mainnet readiness, or mainnet pilot (`on-chain` + off-chain V2 runtimes restrict usage to `preprod` and `devnet`).
- No production PostgreSQL cluster, backup/restore automation, TLS/HTTPS public domain termination, or metrics/alerting stack.
- Operator discovery interviews (`OP-01..OP-05`) are `NOT_RUN` (`No Current Traction Claimed` in `site/v2/plans.html`).
- Blockfrost announced Preprod shutdown on `30 December 2026`; failover to Koios/Ogmios+Kupo is implemented in `off-chain/engine/src/v2/provider/index.ts`.

## 3. Contract Upgrade and Migration Notes

- V1 (`account.ak`, marker `5750`, `release/preprod/manifest-v1.json`) and V2 (`575032`) are isolated. Migrating from V1 to V2 requires the owner to withdraw/close V1 funds independently and create/fund a fresh V2 vault.
- V2 `v2/guard` is registered as an immutable Plutus stake credential whose `withdraw` / `publish` endpoints enforce settings validation for `Create` and `Configure`; never unregister the guard credential on an active network.
