# WarpPact V2 Known Limitations & Honest Disclosures

This document records all verified technical, operational, security, and commercial limitations of WarpPact V2 as of the `M14B` pre-seal reconciliation (`2026-12-13`).

## 1. Smart Contract Audit & Mainnet Status

- **No external security audit:** Upstream `@contracts-library` (`input-output-hk/contracts-library-aiken v0.2.0` and `@contracts-library/meshjs 0.2.0`) is pre-release software, and WarpPact V1/V2 Aiken validators (`on-chain/validators/`) have not undergone an independent external security audit.
- **No mainnet support:** Off-chain V2 engines, gateway runtimes, and configuration checks restrict operation to `preprod` and local `devnet`. Mainnet deployment is explicitly out of prototype scope and unsupported.

## 2. Live Preprod Protocol & Commerce Gaps

- **USDM Preprod settlement (`NOT_RUN`):** Synthetic native-asset accounting and integer roundtrip tests (`M06-prep`, `M06B`) pass locally, but live Preprod USDM settlement was not run because no verified Preprod USDM policy or faucet exists in this workspace.
- **Hosted x402 facilitator settlement (`INCOMPLETE`):** `off-chain/commerce/src/v2/merchant-main.ts` reports `x402Available: false` unless `WARPPACT_FACILITATOR_URL` is configured. Local `M07` merchant-operated and simulated x402 suites pass, and live Preprod gateway direct-ADA settlement is confirmed (`af465f2b...`), but hosted x402 facilitator Preprod script-payer settlement remains incomplete (the V1 hosted Preprod facilitator check previously returned `invalid_exact_cardano_payload_phase1_invalid`).
- **Preprod `v2/rewards` and `v2/governance` transactions (`NOT_RUN`):** `M11` Rewards (`v2/rewards`, `36/36` Aiken checks, `15/15` off-chain checks) and `M12` Governance (`v2/governance`, `18/18` Aiken checks, `9/9` off-chain checks) pass locally, but live Preprod transactions were scoped to `v2/guard`, `v2/core` (full vault lifecycle), and `v2/payroll` (`CreateLock`/`Claim`).
- **Transaction size compatibility scope:** All five unapplied validators compile below `16,384` bytes (`v2/core` `15,383` B, `v2/governance` `15,864` B, `v2/guard` `7,251` B, `v2/payroll` `6,568` B, `v2/rewards` `6,908` B), and parameterized `v2/core` publication (`30b761e7...`) measured `15,750` bytes signed on Preprod. Parameterized `v2/governance` publication tx size has not yet been measured in a live Preprod transaction.

## 3. Infrastructure, Persistence & Provider Sunset

- **SQLite WAL live runtime vs reserved PostgreSQL container:** Live `api-main.ts` and `gateway` use SQLite (`WAL`) with tenant-isolation triggers (`WARPPACT_API_SQLITE_PATH`, `WARPPACT_SQLITE_DIR`). The `postgres` container in `deploy/v2/compose.yaml` and `off-chain/org/db/migrations/001..003.sql` DDL are reserved for future multi-instance cutover; no `pg` runtime driver is wired today.
- **Blockfrost Preprod sunset (`30 December 2026`):** Live Preprod runs used `blockfrost-koios` (`BLOCKFROST_PROJECT_ID` + Koios). Because Blockfrost announced Preprod sunset on `30 December 2026`, post-sunset operators must switch `WARPPACT_PROVIDER_PROFILE` to `ogmios-kupo` or `koios-preprod` (noting `gateway` fails closed with `503 SINGLE_SOURCE_READ_ONLY` when only a single provider is configured).
- **7-container Docker Compose boot & backups:** `docker compose -f deploy/v2/compose.yaml config --quiet` validates cleanly and image digests are pinned, and the 5 V2 services plus 26 UI routes were verified as local processes (`verification/v2/deployment/`), but the Docker Desktop daemon was unavailable on the verification host so the full 7-container Compose boot was not run (`BLOCKED`, partner Mac run pending), TLS/HTTPS public domain termination, automated backup/restore drills, and external Prometheus/Grafana alerting remain unverified/post-hackathon (`P2`).

## 4. Verification, CI & Console Coverage

- **Batched Yaci `S1`/`S2` (`PASS`, devnet only) and clean-clone `L4` (`NOT_RUN`):** `tools/v2/chain.mjs` ran batched `S1` (`M03..M07`) and `S2` (`M09..M12`) on a local Yaci DevKit (WSL Ubuntu) with `ok: true` in `verification/v2/devnet/s1-report.json` and `s2-report.json`. Devnet only, not Preprod. A clean-clone `L4` replay by an independent reviewer has not been done.
- **CI/ownership & Wave 2 snapshot scope:** Until final `M14B` CI/inventory alignment before merging `v2/integration -> develop -> main`, `just test-foundation`, `tools/ownership/check.mjs`, and `.github/workflows/verify.yml` remain scoped to the frozen V1 inventory, and the Wave 2 `M01B.test.mjs` snapshot (`7/13` pass on current `HEAD`) still pins pre-`lead-glue` package digests, pre-shrink `transition.ak` snippets, and pre-`M07B` import lists; current `HEAD` builds and licenses are verified by `npm run build:v2`, `tools/v2/check.mjs M00B`, and `tools/v2/lead-glue.test.mjs` (`6/6`).
- **Web console live Preprod CIP-30 coverage:** All 16 `/v2/*` routes pass local Playwright + mock Koios tests (`M13B` `42/42`), with live CIP-30/API mutations wired on `vaults`, `policies`, `security` recovery, `activity` receipts, and `settings` enrollment; secondary convenience controls on remaining tabs are view/bootstrap scoped, and live browser CIP-30 wallet signing on Preprod was not executed separately from the settlement CLI/gateway run.

## 5. Commercial Validation

- **Zero external traction claimed:** `OP-01..OP-05` external operator interviews are `NOT_RUN` (`0` paid pilots, `No Current Traction Claimed`). Monthly tier prices (`$29`, `$79`, `$299`, `Custom`) are unvalidated hypotheses. See [`operator-validation-report.md`](operator-validation-report.md).
