# WarpPact V2 Reconciled Release Status (`REP-01..REP-10`)

## Verified release

The released `main` commit `2e2ebe41ca031f88783beb864e7cfa690d1804bb` passed `classify`, `fast`, `strict`, and `ci-required` on attempt 2. The exact SHA also passed the L4 fresh-clone replay, the full-history Gitleaks scan, the V2 build, M00B and all five M14B checks. The earlier attempt encountered a local-devnet faucet failure and an MCP startup disconnect. [GitHub Verify run](https://github.com/Zerovant-Labs/warppact/actions/runs/49137857482/attempts/2)

The deployment manifest and acceptance tables retain the original M14B evidence. The SHA above identifies the commit replayed in CI and locally. The separate partner-host Preprod frontend smoke and submission receipt require operator confirmation. See [known limitations](known-limitations.md) for the remaining product gaps.

## 1. M14B evidence reconciliation

| Area | Audit Baseline (`warppact-v2-readiness-and-reporting-audit.md`) | Current Reconciled State | Classification |
|---|---|---|---|
| `v2/guard` publish & stake reg | `ops/v2-l3-host` (`68b85635...`, `fadbed5d...`) unmerged | Reconciled in `preprod-manifest-v2.json` + Lead `5b354a3a...` (`ALREADY_REGISTERED_ON_PREPROD` confirmed) | `VERIFIED_PREPROD` |
| `v2/core` publish & `Create` | `BLOCKED` on `Invalid EvaluationResult key` | Fixed in `914b275`; `46300b3a...` + `Create` `f0eb978a...` (depth `28`) confirmed | `VERIFIED_PREPROD` |
| `Fund`, `Configure`, `Pay`, `Revoke` | `NOT_RUN` | `dadb9fed...` (100 tADA), `0eeeee4b...`, `af465f2b...` (2 tADA + 422 over-cap + replay), `37af3669...` confirmed | `VERIFIED_PREPROD` |
| Gateway-OFF `Withdraw` & `Close` | `NOT_RUN` | `7ea8276c...` (50 tADA) & `a7cebed7...` (`WP2` burn) confirmed | `VERIFIED_PREPROD` |
| `v2/payroll` `CreateLock` & `Claim` | `NOT_RUN` | `f99e8158...` & `678dcf71...` (3 tADA) confirmed | `VERIFIED_PREPROD` |
| `v2/rewards` & `v2/governance` | Local checks only | Local checks (`36/36`, `18/18` Aiken; `M11B`, `M12B`) pass; Preprod txs `NOT_RUN` | `PASS_LOCAL` |
| Live Preprod USDM payment | `NOT_RUN` | Remains `NOT_RUN` (no verified Preprod USDM faucet in workspace) | `NOT_RUN` |
| Hosted `x402` facilitator | `NOT_RUN` / `x402Available: false` | Remains `INCOMPLETE` (`x402Available: false` without `WARPPACT_FACILITATOR_URL`; direct ADA confirmed) | `INCOMPLETE` |
| Batched Yaci `S1`/`S2` & `L4` final | Unverified | `S1` (`M03..M07`) and `S2` (`M09..M12`) passed on local Yaci devnet (`verification/v2/devnet/*-report.json`, `ok: true`); `M14B.test.mjs` `5/5`; the later release L4 replay is recorded above | `PASS` |
| Compose stack & console UI | Unverified | All 7 Compose services (`postgres`, `observer`, `api`, `gateway`, `merchant`, `web`, `site`) reached `healthy`, passed `/health?strict=1`, restart persistence (`api`, `gateway`, `merchant`), and Playwright `6/6` site + `16/16` web routes (`verification/v2/deployment/compose-health.json`); external `OP-01..05` and live `x402`/USDM remain open | `PASS` |
| External `OP-01..OP-05` interviews | `NOT_RUN` | Remains `NOT_RUN` (`0` external interviews, `0` pilots); cost observations documented honestly | `NOT_RUN` |

---

## 2. Reconciliation of Audit Items `REP-01..REP-10`

| Audit ID | Audit Finding | Disposition | Reconciled Artifact & Evidence |
|---|---|---|---|
| `REP-01` | Latest operator evidence (`ops/v2-l3-host`) not merged into integration | `RECONCILED_IN_REPORTING` | Partner `bcd9158` confirmations (`ca33cd8d...`, `68b85635...`, `fadbed5d...`, `30b761e7...`, `15,750` B signed tx) are reconciled into `preprod-manifest-v2.json`, `acceptance-record-v2.md`, `operator-validation-report.md`, and `integration-ledger.md`. Historical `planning/v2/evidence/l3-host/**` files remain immutable. |
| `REP-02` | Release record missing confirmed guard/core publication | `RESOLVED` | `release/v2/acceptance-record-v2.md`, `preprod-evidence-v2.json`, and `preprod-manifest-v2.json` record both Lead's `5b354a3a...`/`46300b3a...` + full lifecycle and Partner's `68b85635...`/`fadbed5d...`/`30b761e7...` confirmations. |
| `REP-03` | `PLANNING-PROGRESS.md` behind latest gateway & Preprod fixes | `RESOLVED` | `planning/v2/PLANNING-PROGRESS.md` and `planning/v2/integration-ledger.md` updated through `f113a38`, `bcd9158`, `914b275`, and `M14B`. Root `README.md`, `SECURITY.md`, and `CHANGELOG.md` reconciled. |
| `REP-04` | Final deployment manifest remains a template | `RESOLVED` | The [Preprod manifest](preprod-manifest-v2.json) records script identities, the dependency and registry digests, and stake registration `fadbed5d...`. The verified Git revision is recorded above. |
| `REP-05` | No complete requirement-by-requirement acceptance report | `RESOLVED` | `release/v2/requirements-matrix.md` added covering all `116` canonical rows (`FIX-01..20`, `GAP-01..24`, `V2-01..15`, `BIZ-01..12`, `P0-01..12`, `WP-01..16`, `INV-01..17`) with honest status and caveats. |
| `REP-06` | Final `S1`/`S2` evidence not established | `RESOLVED_DEVNET` | Batched `S1` and `S2` ran on a local Yaci DevKit with `ok: true` (`verification/v2/devnet/s1-report.json`, `s2-report.json`, runners `s1-m03..m07.mjs`, `s2-m09..m12.mjs`). Devnet evidence only, not Preprod. |
| `REP-07` | Compiled size claims broader than verified tx-size compatibility | `RESOLVED` | `README.md`, `acceptance-record-v2.md`, and `known-limitations.md` explicitly distinguish unapplied compiled sizes (`v2/core` `15,383` B, `v2/governance` `15,864` B) from signed Preprod tx size (`15,750` B on `30b761e7...` for `v2/core`; `v2/governance` Preprod tx size unmeasured). |
| `REP-08` | `M14` clean-clone acceptance outstanding | `VERIFIED_RELEASE_REPLAY` | M14B passed `5/5`. The L4 replay result and verified revision are recorded above. |
| `REP-09` | Business validation interviews remain `NOT_RUN` | `RECONCILED_HONESTLY` | `release/v2/operator-validation-report.md` marks `OP-01..OP-05` explicitly `NOT_RUN` (`0` pilots, `No Current Traction Claimed`), separates unvalidated hypotheses (`$29`/`$79`/`$299`), records real Preprod lovelace costs, and tags internal engineering notes as `INTERNAL_TEAM_WALKTHROUGH`. |
| `REP-10` | Final immutable release identity not sealed | `VERIFIED_MAIN_SHA` | The full `main` SHA above is pinned to the CI result and the local clean-clone replay. The portal receipt is a separate operator record. |

---

## 3. Release Artifact Index (`release/v2/`)

- [`README.md`](README.md): Release directory overview and clean-checkout build commands.
- [`acceptance-record-v2.md`](acceptance-record-v2.md): Pinned validator hashes, honest P0 vs P2 boundaries, and migration rules.
- [`release-status.md`](release-status.md): This `REP-01..REP-10` reconciliation report.
- [`requirements-matrix.md`](requirements-matrix.md): Full 116-row traceability matrix (`FIX`, `GAP`, `V2`, `BIZ`, `P0`, `WP`, `INV`).
- [`known-limitations.md`](known-limitations.md): Consolidated security, Preprod, persistence, and scope disclosures.
- [`operator-validation-report.md`](operator-validation-report.md): Honest `OP-01..OP-05` status (`NOT_RUN`) and observed Preprod ledger cost parameters.
- [`preprod-evidence-v2.json`](preprod-evidence-v2.json): Confirmed Preprod transaction hashes, slots, and blocks from Lead run `914b275`.
- [`preprod-manifest-v2.json`](preprod-manifest-v2.json): Published Preprod identities and the archived evidence snapshot.
- [`preprod-manifest-v2.template.json`](preprod-manifest-v2.template.json): Blank schema template retained for reference.
