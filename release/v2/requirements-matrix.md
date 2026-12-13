# WarpPact V2 Requirements Traceability Matrix (`02-REQUIREMENTS.md`)

**Canonical Source:** [`planning/v2/02-REQUIREMENTS.md`](../../planning/v2/02-REQUIREMENTS.md) (`116` total rows)  
**Reconciliation Date:** `2026-12-13` (`v2/integration` `914b275` + `origin/ops/v2-l3-host` `bcd9158` + `M14B` audit)  
**Status Legend:** `PASS` (verified at required scope), `PARTIAL` (local or core Preprod verified, remaining sub-scope pending), `INCOMPLETE` (blocked by missing external dependency such as facilitator/USDM), `NOT_RUN` (not executed)

## Summary Coverage (`116` Canonical Requirements)

| Register Group | Count | `PASS` | `PARTIAL` | `INCOMPLETE` | `NOT_RUN` |
|---|---:|---:|---:|---:|---:|
| `FIX-01..20` | 20 | 9 | 10 | 1 | 0 |
| `GAP-01..24` | 24 | 19 | 4 | 1 | 0 |
| `V2-01..15` | 15 | 8 | 7 | 0 | 0 |
| `BIZ-01..12` | 12 | 7 | 5 | 0 | 0 |
| `P0-01..12` | 12 | 6 | 5 | 1 | 0 |
| `WP-01..16` | 16 | 15 | 1 | 0 | 0 |
| `INV-01..17` | 17 | 17 | 0 | 0 | 0 |
| **Total** | **116** | **81** | **32** | **3** | **0** |

---

## 1. `FIX-01..FIX-20`

| ID | Gate | Owner | Summary | Levels | Evidence Source | Env Observed | Status | Caveats |
|---|---|---|---|---|---|---|---|---|
| `FIX-01` | `M07` | `W04` | Actual x402 settlement and resource delivery; track hosted facilitator vs merchant-operated separately | `123` | `off-chain/commerce/src/v2/checks/M07B.test.mjs`, `preprod-evidence-v2.json` (`af465f2b...`) | `Local`, `Preprod` | `INCOMPLETE` | Local M07 merchant-operated/simulated x402 pass and Preprod direct ADA gateway payment (`af465f2b...`) confirmed; hosted x402 facilitator Preprod settlement is `NOT_RUN` (`x402Available: false`). |
| `FIX-02` | `M13` | `W09` | Live owner wallet connect/create/fund and correct account selection | `13` | `off-chain/web/src/v2/checks/M13B.test.mjs`, `preprod-evidence-v2.json` (`f0eb978a...`, `dadb9fed...`) | `Local`, `Preprod` | `PARTIAL` | `Create` and `Fund` 100 tADA confirmed on Preprod (`914b275`) and 16 `/v2/*` routes + CIP-30 UI pass Playwright locally (`42/42`); live browser CIP-30 Preprod session not separately run. |
| `FIX-03` | `M13` | `W09` | Live owner grant and permitted update with counter preservation | `13` | `off-chain/web/src/v2/checks/M13B.test.mjs`, `preprod-evidence-v2.json` (`0eeeee4b...`) | `Local`, `Preprod` | `PARTIAL` | `Configure` confirmed on Preprod (`0eeeee4b...`) and UI policy flow passes Playwright locally; live browser CIP-30 Preprod mutation not separately run. |
| `FIX-04` | `M13` | `W09` | Live revoke and expiry; confirmed on-chain authority | `13` | `off-chain/web/src/v2/checks/M13B.test.mjs`, `preprod-evidence-v2.json` (`37af3669...`) | `Local`, `Preprod` | `PARTIAL` | On-chain `Revoke` (`37af3669...`) + post-revoke `POLICY_VIOLATION` refusal confirmed on Preprod; live browser CIP-30 Preprod revoke not separately run. |
| `FIX-05` | `M13` | `W09` | Live withdrawal, close, and independent gateway-off recovery | `13` | `off-chain/web/src/v2/checks/M13B.test.mjs`, `preprod-evidence-v2.json` (`7ea8276c...`, `a7cebed7...`) | `Local`, `Preprod` | `PARTIAL` | Gateway-OFF `Withdraw` 50 tADA (`7ea8276c...`) and `Close` burning `WP2` (`a7cebed7...`) confirmed on Preprod; live browser CIP-30 Preprod recovery not separately run. |
| `FIX-06` | `M07` | `W04` | Owner-authorized receipt retrieval separate from agent credentials | `13` | `off-chain/commerce/src/v2/checks/M07A.test.mjs`, `M07B.test.mjs`, `M13B.test.mjs` | `Local` | `PARTIAL` | Enforced and tested across commerce + web console locally; live deployed 7-container receipt flow not separately run on Preprod. |
| `FIX-07` | `M14` | `W10` | Independent live acceptance of mandatory previously incomplete flows | `4` | `release/v2/release-status.md`, `preprod-evidence-v2.json` | `Preprod` | `PARTIAL` | Core vault, gateway, and payroll confirmed on Preprod; batched `S1`/`S2` archive, clean-clone `L4` (`verification/v2/final/`), USDM, and hosted x402 remain open. |
| `FIX-08` | `M13` | `W09` | Pending/confirmed/stale UI semantics | `1` | `off-chain/web/src/v2/checks/M13B.test.mjs`, `pages.ts` (`#wp-v2-unobserved-banner`) | `Local` | `PASS` | Verified in `M13B` Playwright suite (`42/42`). |
| `FIX-09` | `M05` | `W05` | Gateway commerce dependency declaration and isolated build | `1` | `off-chain/gateway/src/v2/checks/M05A.test.mjs`, `M05B.test.mjs`, `npm run build:v2` | `Local` | `PASS` | Isolated package build and `M05A/B/C` pass. |
| `FIX-10` | `M06` | `W03` | Canonical typed Bech32/CBOR reference conversion | `1` | `off-chain/engine/src/v2/settlement/checks/M06-prep.test.mjs`, `M06B.test.mjs` | `Local` | `PASS` | Verified in `M06` settlement suites (`10/10`). |
| `FIX-11` | `M02` | `W03` | Yaci deterministic lifecycle, readiness, exclusive host, scoped retries | `12` | `off-chain/engine/src/v2/provider/checks/M02A.test.mjs`, `M02B.test.mjs`, `tools/v2/chain.test.mjs` | `Local`, `Devnet` | `PASS` | `chain.test.mjs` (`7/7`) and WSL Yaci smoke pass. |
| `FIX-12` | `M01` | `W10` | Dependency advisory disposition and applicable mitigation | `01` | `verification/v2/legacy/advisories.json`, `M01B.test.mjs` | `Local` | `PARTIAL` | Passed `22/22` at Wave 2 (`adffc980`); on current `HEAD`, `M01B` snapshot check flags post-Wave-2 `blakejs` import in `merchant-main.ts` pending L4 allowlist refresh. |
| `FIX-13` | `M02` | `W03` | Patched provider readiness (cache age vs fail-closed execution) | `13` | `M02B.test.mjs`, `M05C.test.mjs` (`503 SINGLE_SOURCE_READ_ONLY`), `preprod-evidence-v2.json` | `Local`, `Preprod` | `PASS` | Fail-closed single-source read-only verified locally and dual `blockfrost-koios` verified on Preprod. |
| `FIX-14` | `M02` | `W03` | Provider migration before `30 Dec 2026` Blockfrost Preprod sunset | `13` | `off-chain/engine/src/v2/provider/index.ts`, `M02B.test.mjs`, `preprod-evidence-v2.json` | `Local`, `Preprod` | `PASS` | `blockfrost-koios`, `koios-preprod`, and `ogmios-kupo` profiles implemented; Koios hydration fixed in `914b275`. |
| `FIX-15` | `M01` | `W10` | Review and incorporate deferred `E01` evidence | `01` | `verification/v2/legacy/e01-supplements.json`, `M01B.test.mjs` | `Local` | `PARTIAL` | Passed `13/13` at Wave 2 (`adffc980`); on current `HEAD`, `M01B` snippet check needs refresh after `v2/core` shrink (`4ca1925`). |
| `FIX-16` | `M01` | `W10` | Reconcile stale progress, optional auth, and acceptance records | `0` | `verification/v2/legacy/reconciliation.json`, `release/v2/release-status.md` | `Local` | `PASS` | Reconciled in `M01B` and `M14B` (`release-status.md`). |
| `FIX-17` | `M01` | `W10` | Separate manifests and evidence map for `E07-D`, `E02-P`, and V2 | `0` | `verification/v2/legacy/manifests-index.json`, `release/v2/preprod-manifest-v2.json` | `Local` | `PASS` | V1 `manifest-v1.json` untouched; V2 manifest isolated under `release/v2/`. |
| `FIX-18` | `M01` | `W10` | Confirm contributors, rights, `Apache-2.0` license, and upstream notices | `0` | `LICENSE`, `on-chain/THIRD-PARTY-NOTICES.md`, `tools/v2/lead-glue.test.mjs` | `Local` | `PASS` | Root `LICENSE` + 9 workspace `package.json` files verified `Apache-2.0` in `lead-glue.test.mjs`. |
| `FIX-19` | `M14` | `W10` | Immutable release identities, artifact hashes, reproducible build/start | `4` | `release/v2/preprod-manifest-v2.json`, `deploy/v2/compose.yaml` | `Local`, `Preprod` | `PARTIAL` | `lockDigest`, `blueprintRegistryDigest`, and Compose digests populated; `"sha"` held at `"PENDING_M14B_SEAL_MERGE"` until Lead clean-clone L4 seal. |
| `FIX-20` | `M14` | `W10` | Independent financial reconciliation of amounts, fees, collateral, receipts | `4` | `release/v2/preprod-evidence-v2.json`, `operator-validation-report.md` | `Preprod` | `PARTIAL` | Core vault/gateway/payroll tx hashes, reserves (`8 ADA`/`3 ADA`), and fee/collateral (`557,552`/`836,328` lovelace) recorded; independent L4 clean-clone archive pending. |

---

## 2. `GAP-01..GAP-24`

| ID | Gate | Owner | Summary | Levels | Evidence Source | Env Observed | Status | Caveats |
|---|---|---|---|---|---|---|---|---|
| `GAP-01` | `M06` | `W03` | Live test USDM and registered asset | `123` | `off-chain/engine/src/v2/settlement/checks/M06-prep.test.mjs`, `M06B.test.mjs` | `Local` | `INCOMPLETE` | Local synthetic native-asset tests pass (`10/10`); live Preprod USDM `NOT_RUN` (no verified Preprod USDM faucet in workspace). |
| `GAP-02` | `M06` | `W03` | Stable integer roundtrip | `1` | `shared/v2/index.ts`, `M06-prep.test.mjs`, `tools/v2/check.mjs` | `Local` | `PASS` | Exact integer string/BigInt codecs verified. |
| `GAP-03` | `M04` | `W02` | Day/week/month/custom period resets | `1` | `on-chain/lib/v2/policy/checks/M04A.test.mjs`, `M04B.test.mjs` | `Local` | `PASS` | `M04A` (`12/12`) + `M04B` (`7/7`) + Aiken checks pass. |
| `GAP-04` | `M04` | `W02` | Multiple named merchants | `1` | `M04A.test.mjs`, `M04B.test.mjs` | `Local` | `PASS` | Multi-merchant policy map verified locally. |
| `GAP-05` | `M04` | `W02` | Merchant-specific limits | `1` | `M04A.test.mjs`, `M04B.test.mjs` | `Local` | `PASS` | Per-merchant limit enforcement verified locally. |
| `GAP-06` | `M06` | `W03` | Bps accrual and sweep transparency | `12` | `M06-prep.test.mjs`, `M06B.test.mjs` | `Local` | `PASS` | `floor(q * bps / 10000)` and sweep checks pass locally. |
| `GAP-07` | `M03` | `W01` | Settings allowlist and wallet fee cap composed | `12` | `on-chain/lib/v2/core/checks/M03A.test.mjs`, `M03B.test.mjs`, `v2/guard` | `Local`, `Preprod` | `PASS` | Composed via `v2/guard` (`contracts_library/settings/utils.get_settings_datum`); `v2/guard` confirmed on Preprod (`5b354a3a...`, `fadbed5d...`). |
| `GAP-08` | `M07` | `W04` | HTTP 402 full retry cycle | `123` | `off-chain/commerce/src/v2/checks/M07A.test.mjs`, `M07B.test.mjs` | `Local` | `PARTIAL` | Local M07 HTTP 402 retry passes (`19/19`); hosted Preprod facilitator x402 flow incomplete without `WARPPACT_FACILITATOR_URL`. |
| `GAP-09` | `M13` | `W09` | Browser transaction preview | `1` | `off-chain/web/src/v2/checks/M13B.test.mjs` | `Local` | `PASS` | Verified in Playwright `M13B` suite. |
| `GAP-10` | `M13` | `W09` | Self-enrollment flow | `1` | `off-chain/web/src/v2/checks/M13B.test.mjs` | `Local` | `PASS` | `/v2/settings` enrollment flow verified locally. |
| `GAP-11` | `M13` | `W09` | Multi-vault wizard | `1` | `off-chain/web/src/v2/checks/M13B.test.mjs` | `Local` | `PASS` | `/v2/vaults` creation flow verified locally. |
| `GAP-12` | `M13` | `W09` | Utilization charts | `1` | `off-chain/web/src/v2/checks/M13B.test.mjs` | `Local` | `PASS` | Verified across 16 `/v2/*` routes in Playwright. |
| `GAP-13` | `M09` | `W06` | Independent history projection | `1` | `off-chain/org/src/treasury/checks/M09-prep.test.mjs`, `M09B.test.mjs` | `Local` | `PASS` | Verified in `M09` suite (`22/22` combined). |
| `GAP-14` | `M07` | `W04` | Owner receipts retrieval | `13` | `M07B.test.mjs`, `M13B.test.mjs` | `Local` | `PARTIAL` | Verified locally; live Preprod deployed multi-service receipt UI not separately captured. |
| `GAP-15` | `M13` | `W09` | Network explorer links | `1` | `off-chain/web/src/v2/checks/M13B.test.mjs` | `Local` | `PASS` | Verified in `M13B`. |
| `GAP-16` | `M13` | `W09` | Judge quickstart page | `1` | `site/v2/quickstart.html`, `M13-site-prep` | `Local` | `PASS` | Verified in `M13` static site checks. |
| `GAP-17` | `M13` | `W09` | Product screenshots | `1` | `site/v2/showcase.html`, `M13B.test.mjs` | `Local` | `PASS` | Verified in `M13` site/web suites. |
| `GAP-18` | `M13` | `W09` | Accessible marketing pages | `1` | `site/v2/*.html`, `M13B.test.mjs` | `Local` | `PASS` | Keyboard navigation, skip links, and contrast verified locally. |
| `GAP-19` | `M13` | `W09` | Hosted replay demo (`connect-src 'none'`) | `1` | `site/v2/demo.html`, `M13B.test.mjs` | `Local` | `PASS` | Zero network signing calls; strict CSP enforced. |
| `GAP-20` | `M13` | `W09` | Tier comparison (`$0`/`$29`/`$79`/`$299`/`Custom`) | `1` | `site/v2/plans.html`, `M13B.test.mjs` | `Local` | `PASS` | Parity matrix and no-traction notice verified. |
| `GAP-21` | `M13` | `W09` | Reproducible containers (`deploy/v2/compose.yaml`) | `1` | `deploy/v2/compose.yaml`, `docker compose config --quiet` | `Local` | `PARTIAL` | Digest-pinned Compose config validates cleanly (`exit 0`); live 7-container Preprod boot not yet executed. |
| `GAP-22` | `M02` | `W03` | Supported providers (`blockfrost-koios`, `koios-preprod`, `ogmios-kupo`) | `13` | `M02A/B.test.mjs`, `preprod-evidence-v2.json` | `Local`, `Preprod` | `PASS` | `blockfrost-koios` confirmed on Preprod; `koios-preprod` and `ogmios-kupo` verified locally. |
| `GAP-23` | `M01` | `W10` | Approved license (`Apache-2.0`) | `0` | `LICENSE`, `tools/v2/lead-glue.test.mjs`, `M01B.test.mjs` | `Local` | `PASS` | Root `LICENSE` + 9 workspace `package.json` manifests verified. |
| `GAP-24` | `M14` | `W10` | Operator drill & reconciliation | `4` | `release/v2/preprod-evidence-v2.json`, `release-status.md`, `operator-validation-report.md` | `Preprod` | `PARTIAL` | Core vault/gateway/payroll Preprod drills confirmed; USDM, hosted x402, `OP-01..05` interviews, and final L4 clean-clone replay remain open. |

---

## 3. `V2-01..V2-15` (Gate Milestone Track)

| ID | Gate | Owner | Summary | Levels | Evidence Source | Env Observed | Status | Caveats |
|---|---|---|---|---|---|---|---|---|
| `V2-01` | `M00` | `Lead` | Baseline, scope, source decisions, ownership, interfaces frozen | `0` | `tools/v2/check.mjs M00B`, `integration-ledger.md` | `Local` | `PASS` | `M00B` accepted `2026-12-13T07:33Z`. |
| `V2-02` | `M01` | `W10` | Focused legacy fixes, admin/docs disposition | `01` | `verification/v2/legacy/checks/M01A.test.mjs`, `M01B.test.mjs` | `Local` | `PARTIAL` | Passed `22/22` at Wave 2 (`adffc980`); on `HEAD`, `M01B` (`7/13`) requires Wave-2 snapshot refresh after `lead-glue`, `v2/core` shrink, `merchant-main.ts`, and `release/v2/` additions. |
| `V2-03` | `M02` | `W03` | Supported providers, reproducible runtime, evidence policy | `13` | `M02A/B.test.mjs`, `preprod-evidence-v2.json` | `Local`, `Preprod` | `PASS` | Dual-provider Preprod read/write confirmed (`914b275`). |
| `V2-04` | `M03` | `W01` | V2 identity/ABI/ownership and contract composition | `12` | `M03A/B.test.mjs`, `on-chain/` (`1080` checks), `preprod-evidence-v2.json` | `Local`, `Preprod` | `PASS` | `v2/guard` + `v2/core` confirmed on Preprod; Yaci devnet `S1` batch passed (`verification/v2/devnet/s1-report.json`). |
| `V2-05` | `M04` | `W02` | Financial policies, periods, caps, merchant/agent counters | `12` | `M04A/B.test.mjs` (`19/19`), `preprod-evidence-v2.json` (`0eeeee4b...`, `af465f2b...`, `37af3669...`) | `Local`, `Preprod` | `PASS` | Core cap/revoke confirmed on Preprod; Yaci devnet `S1` batch passed (`verification/v2/devnet/s1-report.json`). |
| `V2-06` | `M05` | `W05` | Multi-agent/vault routing, isolated execution, durable ops | `12` | `M05A/B/C.test.mjs`, `preprod-evidence-v2.json` (`af465f2b...`) | `Local`, `Preprod` | `PASS` | Live HTTP Gateway `Pay` + 422 refusal + idempotent replay confirmed on Preprod. |
| `V2-07` | `M06` | `W03` | Native asset settlement, reserve and fee accounting | `123` | `M06-prep.test.mjs`, `M06B.test.mjs`, `preprod-evidence-v2.json` | `Local`, `Preprod` | `PARTIAL` | ADA Preprod lifecycle confirmed; live Preprod USDM `NOT_RUN`. |
| `V2-08` | `M07` | `W04` | x402 and direct commerce, durable delivery, receipt access | `1` | `M07A/prep/B.test.mjs` (`19/19`) | `Local` | `PASS` | Local gate `M07` (`19/19`) passes; Preprod hosted x402 facilitator tracked in `FIX-01`/`P0-07`. |
| `V2-09` | `M08` | `W06` | Organization API, RBAC, schema and projection foundation | `1` | `M08A/B.test.mjs` (`13/13`), `lead-glue.test.mjs` (`api-main.ts`) | `Local` | `PASS` | Live runtime uses SQLite WAL; PostgreSQL driver reserved for post-hackathon. |
| `V2-10` | `M09` | `W06` | Treasury, allocations, accounting, expenses | `12` | `M09-prep.test.mjs`, `M09B.test.mjs` (`22/22` combined) | `Local` | `PARTIAL` | Local suites pass; Yaci devnet `S2` batch passed (`verification/v2/devnet/s2-report.json`); Preprod txs not run. |
| `V2-11` | `M10` | `W07` | Vesting/payroll and claims | `123` | `M10A/prep/B.test.mjs` (`17/17`), `preprod-evidence-v2.json` (`f99e8158...`, `678dcf71...`) | `Local`, `Preprod` | `PASS` | Preprod `CreateLock` + `Claim` (`3 tADA`) confirmed (`depth 4`). |
| `V2-12` | `M11` | `W08` | Campaigns, incentives, verified claims (`v2/rewards`) | `12` | `M11A/prep/B.test.mjs` (`15/15`), `v2/rewards` (`36/36` Aiken) | `Local` | `PARTIAL` | Local suites pass; Yaci devnet `S2` batch passed (`verification/v2/devnet/s2-report.json`); Preprod txs `NOT_RUN`. |
| `V2-13` | `M12` | `W08` | Multisig/DAO, financial approvals, recovery (`v2/governance`) | `12` | `M12-prep/B.test.mjs` (`9/9`), `v2/governance` (`18/18` Aiken) | `Local` | `PARTIAL` | Local suites pass; Yaci devnet `S2` batch passed (`verification/v2/devnet/s2-report.json`); Preprod txs `NOT_RUN`. |
| `V2-14` | `M13` | `W09` | User/dev surfaces, public demo, commercial packaging | `13` | `M13A/sdk-prep/site-prep/web-prep/B.test.mjs` (`42/42`) | `Local` | `PARTIAL` | All local Playwright/SDK/site checks pass; live Compose boot and `OP-01..05` interviews `NOT_RUN`. |
| `V2-15` | `M14` | `W10` | Independent acceptance and release seal | `4` | `release/v2/*` (`release-status.md`, `preprod-manifest-v2.json`) | `Preprod` | `PARTIAL` | `M14B` documentation/reporting reconciled; clean-clone L4 verification (`verification/v2/final/`) and final SHA seal pending. |

---

## 4. `BIZ-01..BIZ-12`

| ID | Gate | Owner | Summary | Levels | Evidence Source | Env Observed | Status | Caveats |
|---|---|---|---|---|---|---|---|---|
| `BIZ-01` | `M08` | `W06` | Tenant role denial and job replay | `1` | `M08A.test.mjs`, `M08B.test.mjs` | `Local` | `PASS` | SQLite WAL triggers + 7-role RBAC tested locally. |
| `BIZ-02` | `M09` | `W06` | Expenses CSV/JSON exports and internal net-zero | `1` | `M09-prep.test.mjs`, `M09B.test.mjs` | `Local` | `PASS` | Verified locally (`22/22` combined). |
| `BIZ-03` | `M09` | `W06` | Funded allocations and disputes | `12` | `M09-prep.test.mjs`, `M09B.test.mjs` | `Local` | `PARTIAL` | Local suite passes; Yaci devnet `S2` batch passed (`verification/v2/devnet/s2-report.json`); Preprod txs not run. |
| `BIZ-04` | `M10` | `W07` | Linear/cliff installments, partial/complete, multi-beneficiary | `12` | `M10A/prep/B.test.mjs`, `v2/payroll` (`25/25`), `preprod-evidence-v2.json` | `Local`, `Preprod` | `PASS` | Preprod `CreateLock` (`f99e8158...`) + `Claim` (`678dcf71...`) confirmed; multi-beneficiary/cliff tested locally. |
| `BIZ-05` | `M10` | `W07` | Milestone consent and reinvest | `1` | `M10A/prep/B.test.mjs` | `Local` | `PASS` | Verified locally (`17/17`). |
| `BIZ-06` | `M11` | `W08` | Campaign attest, revoke, exhaust, recover | `12` | `M11A/prep/B.test.mjs`, `v2/rewards` (`36/36`) | `Local` | `PARTIAL` | Local suites pass; Yaci devnet `S2` batch passed (`verification/v2/devnet/s2-report.json`); Preprod txs not run. |
| `BIZ-07` | `M12` | `W08` | Threshold unique execution, rotation, delayed recovery | `12` | `M12-prep.test.mjs`, `M12B.test.mjs`, `v2/governance` (`18/18`) | `Local` | `PARTIAL` | Local suites pass; Yaci devnet `S2` batch passed (`verification/v2/devnet/s2-report.json`); Preprod txs not run. |
| `BIZ-08` | `M13` | `W09` | All pages, keyboard/state coverage, V1 retained | `1` | `M13-web-prep.test.mjs`, `M13B.test.mjs` | `Local` | `PASS` | 16 `/v2/*` routes + V1 routes pass Playwright locally. |
| `BIZ-09` | `M13` | `W09` | CLI, SDK, stdio, remote MCP parity | `1` | `M13-sdk-prep.test.mjs`, `package.test.mjs`, `M13B.test.mjs` | `Local` | `PASS` | Local parity suites pass. |
| `BIZ-10` | `M13` | `W09` | Cost measurements and demand interview log | `1` | `release/v2/operator-validation-report.md`, `site/v2/costs-and-demand.html` | `Local`, `Preprod` | `PARTIAL` | Real Preprod reserves (`8 ADA`/`3 ADA`) and fee/collateral (`557,552`/`836,328` lovelace) recorded; `OP-01..OP-05` external interviews `NOT_RUN`. |
| `BIZ-11` | `M07` | `W04` | Direct and merchant x402 profiles separately | `13` | `M07B.test.mjs`, `merchant-main.ts`, `preprod-evidence-v2.json` | `Local`, `Preprod` | `PARTIAL` | Direct ADA gateway payment confirmed on Preprod (`af465f2b...`); hosted x402 profile `x402Available: false` on Preprod. |
| `BIZ-12` | `M05` | `W05` | Registry lifecycle restart and simultaneous independent vaults | `1` | `M05A/prep/B/C.test.mjs` | `Local` | `PASS` | Live subprocess `M05C` (`4/4`) + `M05B` (`9/9`) pass. |

---

## 5. `P0-01..P0-12`

| ID | Gate | Owner | Summary | Levels | Evidence Source | Env Observed | Status | Caveats |
|---|---|---|---|---|---|---|---|---|
| `P0-01` | `M03` | `W01` | Event repo origin and ContractsLibrary composition | `0` | `on-chain/THIRD-PARTY-NOTICES.md`, `tools/v2/lead-glue.test.mjs` | `Local` | `PASS` | 8 `ContractsLibrary v0.2.0` predicates composed and attributed. |
| `P0-02` | `M13` | `W09` | Owner smart-account create, fund, inspect, withdraw/recover | `13` | `preprod-evidence-v2.json` (`f0eb978a...`, `dadb9fed...`, `7ea8276c...`, `a7cebed7...`), `M13B.test.mjs` | `Local`, `Preprod` | `PARTIAL` | Full Preprod lifecycle confirmed via engine/CLI; live browser CIP-30 Preprod session not separately run. |
| `P0-03` | `M04` | `W02` | Restricted delegate explicit grant, lifetime/per-payment caps, expiry | `1` | `M04A/B.test.mjs`, `on-chain/lib/v2/policy/eval.test.ak` | `Local` | `PASS` | Enforced in `v2/core` and `eval.ak`. |
| `P0-04` | `M13` | `W09` | Policy lifecycle grant/change/revoke without budget reset | `13` | `preprod-evidence-v2.json` (`0eeeee4b...`, `37af3669...`), `M04B.test.mjs`, `M13B.test.mjs` | `Local`, `Preprod` | `PARTIAL` | Preprod `Configure`, `Revoke`, and post-revoke refusal confirmed; live browser CIP-30 Preprod session not separately run. |
| `P0-05` | `M06` | `W03` | Wallet engine exact values, preview, construction, status, errors | `1` | `M06-prep.test.mjs`, `M06B.test.mjs` | `Local` | `PASS` | Exact uint63 accounting and `tx-builder` verified. |
| `P0-06` | `M05` | `W05` | Agent gateway caller identity, idempotency, isolated signer, SQLite WAL | `1` | `M05A/prep/B/C.test.mjs`, `keystore.ts`, `delegate-pool.ts` | `Local` | `PASS` | Subprocess `M05C` (`4/4`) + Preprod gateway run (`af465f2b...`) verified. |
| `P0-07` | `M07` | `W04` | Real Cardano Preprod x402 purchase and merchant reference | `123` | `M07B.test.mjs`, `preprod-evidence-v2.json` (`af465f2b...`) | `Local`, `Preprod` | `INCOMPLETE` | Direct ADA gateway settlement confirmed on Preprod; hosted x402 facilitator Preprod settlement incomplete (`x402Available: false`). |
| `P0-08` | `M13` | `W09` | TypeScript SDK and minimal real MCP integration | `1` | `M13-sdk-prep.test.mjs`, `package.test.mjs` | `Local` | `PASS` | `@warppact/sdk/v2` client, CLI, and stdio/remote MCP verified locally. |
| `P0-09` | `M13` | `W09` | Web wallet owner flows, balances, receipts, errors, recovery | `13` | `M13B.test.mjs` (`42/42`), `off-chain/web/src/v2/` | `Local` | `PARTIAL` | All 16 `/v2/*` routes pass Playwright locally; live Preprod browser CIP-30 execution not separately run. |
| `P0-10` | `M09` | `W06` | Ledger-confirmed accounting, pending/reconciled states, receipts | `1` | `M08B.test.mjs`, `M09B.test.mjs` | `Local` | `PASS` | Verified locally across org + treasury suites. |
| `P0-11` | `M14` | `W10` | Validator, unit, integration, devnet E2E, Preprod smoke, UI tests | `4` | `aiken check` (`1080`), `M01..M13` suites, `preprod-evidence-v2.json` | `Local`, `Preprod` | `PARTIAL` | Local suites and Preprod core/gateway/payroll confirmed; archived `S1`/`S2` and `verification/v2/final/` pending. |
| `P0-12` | `M14` | `W10` | Documented deployment, licenses, limitations, evidence, final SHA | `4` | `release/v2/*`, `README.md`, `SECURITY.md`, `CHANGELOG.md` | `Local`, `Preprod` | `PARTIAL` | Docs/limitations/manifest reconciled; final release SHA held at `"PENDING_M14B_SEAL_MERGE"` until Lead seals commit. |

---

## 6. `WP-01..WP-16` (Defensive Security Properties)

| ID | Gate | Owner | Summary | Levels | Evidence Source | Env Observed | Status | Caveats |
|---|---|---|---|---|---|---|---|---|
| `WP-01` | `M03` | `W01` | Only intended owner can administer and recover account | `1` | `M03A/B.test.mjs`, `core.test.ak` | `Local` | `PASS` | Enforced on chain in `v2/core`. |
| `WP-02` | `M04` | `W02` | Delegate financial authority cannot exceed its grant | `1` | `M04A/B.test.mjs`, `eval.test.ak` | `Local` | `PASS` | Verified locally in Aiken + off-chain tests. |
| `WP-03` | `M04` | `W02` | Cumulative settled expenditure within fixed lifetime budget | `1` | `M04A/B.test.mjs`, `eval.test.ak` | `Local` | `PASS` | Verified locally and in Preprod `af465f2b...`. |
| `WP-04` | `M04` | `W02` | Single purchase within per-payment cap | `1` | `M04A/B.test.mjs`, `preprod-evidence-v2.json` (`422` over-cap refusal) | `Local`, `Preprod` | `PASS` | Over-cap 6 tADA request refused (`422 POLICY`) on Preprod. |
| `WP-05` | `M04` | `W02` | Exact permitted asset and destination enforced | `1` | `M04A/B.test.mjs`, `policy_bridge.test.ak` | `Local` | `PASS` | Verified locally. |
| `WP-06` | `M04` | `W02` | Delegate cannot enlarge or replace its own authority | `1` | `M04A/B.test.mjs`, `core.test.ak` | `Local` | `PASS` | Verified locally. |
| `WP-07` | `M04` | `W02` | Expiration and confirmed revocation respected | `1` | `M04A/B.test.mjs`, `preprod-evidence-v2.json` (`37af3669...`) | `Local`, `Preprod` | `PASS` | Post-revoke payment rejected (`POLICY_VIOLATION`) on Preprod. |
| `WP-08` | `M13` | `W09` | Owner recovery succeeds without delegate or gateway cooperation | `13` | `preprod-evidence-v2.json` (`7ea8276c...`, `a7cebed7...`), `M13B.test.mjs` | `Local`, `Preprod` | `PASS` | Gateway-OFF `Withdraw` (`7ea8276c...`) and `Close` (`a7cebed7...`) confirmed on Preprod. |
| `WP-09` | `M05` | `W05` | Independent accounts do not share accidental spending authority | `1` | `M05A/B/C.test.mjs` | `Local` | `PASS` | Verified across `M05` isolated vault routing tests. |
| `WP-10` | `M06` | `W03` | State transitions preserve exact financial conservation | `12` | `M06-prep.test.mjs`, `M06B.test.mjs`, `preprod-evidence-v2.json` | `Local`, `Preprod` | `PASS` | Verified locally and across Preprod vault lifecycle. |
| `WP-11` | `M06` | `W03` | Fee, collateral, and reserve exposure explicitly bounded | `12` | `M06-prep.test.mjs`, `M06B.test.mjs`, `operator-validation-report.md` | `Local`, `Preprod` | `PASS` | Reserves (`8 ADA`/`3 ADA`) and fee/collateral (`557,552`/`836,328`) isolated from principal. |
| `WP-12` | `M05` | `W05` | Duplicate keys and ambiguous outcomes do not double-pay | `1` | `M05A/B/C.test.mjs`, `preprod-evidence-v2.json` (`idempotentReplayOk: true`) | `Local`, `Preprod` | `PASS` | Idempotent replay confirmed on Preprod (`af465f2b...`). |
| `WP-13` | `M05` | `W05` | Concurrent requests cannot exceed ledger-granted authority | `12` | `M05A/B.test.mjs`, `delegate-pool.ts` | `Local` | `PARTIAL` | In-process single-in-flight locking + `delegate-pool` verified locally; Yaci devnet `S1` batch passed (`s1-report.json`); concurrent contention on a live network not separately measured. |
| `WP-14` | `M04` | `W02` | Off-chain checks complement but never replace ledger restrictions | `1` | `M04A/B.test.mjs`, `core.test.ak`, `eval.test.ak` | `Local` | `PASS` | Negative Aiken validator tests reject tampered redeemers/datums directly. |
| `WP-15` | `M05` | `W05` | Secrets isolated from agents, web bundles, telemetry, and git | `1` | `M05A/B/C.test.mjs`, `M01B.test.mjs`, `gitleaks` | `Local` | `PASS` | Encrypted keystore + `0` gitleaks leaks verified. |
| `WP-16` | `M07` | `W04` | Payment confirmation and service delivery tracked independently | `1` | `M07A/prep/B.test.mjs` | `Local` | `PASS` | Decoupled delivery/confirmation FSM verified locally. |

---

## 7. `INV-01..INV-17` (Protocol Invariants)

| ID | Gate | Owner | Summary | Levels | Evidence Source | Env Observed | Status | Caveats |
|---|---|---|---|---|---|---|---|---|
| `INV-01` | `M03` | `W01` | Reject false marker (`WP2`) | `12` | `M03A/B.test.mjs`, `core.test.ak` | `Local` | `PASS` | Verified in Aiken + `M03`. |
| `INV-02` | `M05` | `W05` | Reject foreign tenant or vault | `1` | `M05A/B.test.mjs`, `vault-scripts.ts` | `Local` | `PASS` | Verified locally. |
| `INV-03` | `M04` | `W02` | Reject missing policy | `1` | `M04A/B.test.mjs`, `eval.test.ak` | `Local` | `PASS` | Verified locally. |
| `INV-04` | `M04` | `W02` | Reject stale nonce or counter rewrite | `1` | `M04A/B.test.mjs`, `eval.test.ak` | `Local` | `PASS` | Verified locally. |
| `INV-05` | `M04` | `W02` | Collective lifetime and period cap + 1 denied | `1` | `M04A/B.test.mjs`, `eval.test.ak` | `Local` | `PASS` | Boundary `cap + 1` tests pass. |
| `INV-06` | `M06` | `W03` | Same ticker with wrong policy/asset bytes denied | `1` | `M06-prep.test.mjs`, `M06B.test.mjs` | `Local` | `PASS` | Compact `policyasset` identity verified. |
| `INV-07` | `M06` | `W03` | Reserve, fee, and collateral excluded from available spend | `12` | `M06-prep.test.mjs`, `M06B.test.mjs`, `accounting.ts` | `Local`, `Preprod` | `PASS` | `8 ADA` vault reserve excluded from spendable principal. |
| `INV-08` | `M04` | `W02` | Cross-period spend denied | `1` | `M04A/B.test.mjs`, `tools/v2/check.mjs` | `Local` | `PASS` | Interval-split period checks pass. |
| `INV-09` | `M04` | `W02` | Expired session denied | `1` | `M04A/B.test.mjs`, `eval.test.ak` | `Local` | `PASS` | Validity window upper-bound checks pass. |
| `INV-10` | `M05` | `W05` | Restart unknown outcome fenced (`reconciliation_required`) | `1` | `M05A/B/C.test.mjs` | `Local` | `PASS` | Subprocess restart recovery verified. |
| `INV-11` | `M10` | `W07` | Early cancellation denied; exact vested amount enforced | `12` | `M10A/prep/B.test.mjs`, `v2/payroll` (`25/25`) | `Local`, `Preprod` | `PASS` | Local suites + Preprod `f99e8158...`/`678dcf71...` verified. |
| `INV-12` | `M11` | `W08` | Wrong eligibility denied; conserved pool | `12` | `M11A/prep/B.test.mjs`, `v2/rewards` (`36/36`) | `Local` | `PASS` | Verified locally (batched `S2` archive pending). |
| `INV-13` | `M12` | `W08` | Duplicate votes fail and delayed recovery waits | `12` | `M12-prep/B.test.mjs`, `v2/governance` (`18/18`) | `Local` | `PASS` | Verified locally (batched `S2` archive pending). |
| `INV-14` | `M09` | `W06` | No duplicate treasury transfer | `1` | `M09-prep.test.mjs`, `M09B.test.mjs` | `Local` | `PASS` | Verified locally. |
| `INV-15` | `M07` | `W04` | Rollback removes confirmation only | `1` | `M07A/prep/B.test.mjs` | `Local` | `PASS` | Verified locally. |
| `INV-16` | `M13` | `W09` | Observer read-only; independent owner exit | `13` | `lead-glue.test.mjs` (`observer-main.ts`), `preprod-evidence-v2.json` (`a7cebed7...`) | `Local`, `Preprod` | `PASS` | `observer` runs `read-only` with zero signing keys; gateway-OFF `Close` confirmed on Preprod. |
| `INV-17` | `M14` | `W10` | V1 artifact digests unchanged | `4` | `release/preprod/manifest-v1.json` (`3284048e...`), `blueprint/warppact-v1.json` (`ed71b822...`) | `Local` | `PASS` | Verified byte-identical to `origin/main` via SHA-256 check (`M01B` + `M14B`). |
