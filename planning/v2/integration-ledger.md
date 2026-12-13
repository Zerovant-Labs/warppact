# integration ledger

Lead only. Task | base | dependency digests | branch | review | merge SHA | evidence | status.

[Lead approval recorded](decisions/M00-approval.md) • M00 acceptance pending.

## Local M00 update

Lead authorized a local timing override at planning snapshot ee71b81 for foundation and eight provisional refs only. Local TypeScript, fixtures and register checks passed. No submitted identity, post-event integration clearance, external compatibility proof, lead signature or worker release implied. Registry is uncompiled. Resolve remaining dependency and wire pins before acceptance. [Transfer and review](FRIEND.md).

## M00B lead acceptance (2026-12-13T07:33Z)

- Task: `M00B` | Base: `feedcaf25232e6d0b8cbe89048947c40f79c8aa5` (ancestor `main` `78c204ce7cb679c16e2fcbf78b260cc6dc554024` via PR #87, `develop` `2d7cf99f87367ba044761a038c53afd94f2a313b`)
- Verification: `node tools/v2/check.mjs M00B` passed, `npm ci --ignore-scripts` clean (`336` packages), `tsc --noEmit --strict --target es2022 --module nodenext shared/v2/index.ts` exited `0`, `spec/v2/MANIFEST.sha256` and `planning/v2/SHA256SUMS` matched before acceptance seal.
- Lead disposition: Wave 1 isolated fixture tasks (`W01/M03A`, `W02/M04A`, `W03/M02A`, `W04/M07A`, `W05/M05A`, `W06/M08A`, `W09/M13A`, `W10/M01A`) released (`2026-12-13T07:31Z`). L2 devnet execution held until gate verification (`M03`/`M04`/`M05`/`M06`/`M07`).

M00B ACCEPTED FOR FIRST WAVE

## Wave 1 A-task integration (2026-12-13T08:09Z)

Base `2ea50778cd9b0f698b13253de4fa9c6156d0d25f` | Integrated merge head `4fd2783` (`aiken check`: 634 checks, 0 errors, 0 warnings; integrated Wave 1 suites: 68 pass, 0 fail, 0 skipped; `node tools/v2/check.mjs M00B` exit 0).

- `M01A` (`W10`, `v2/M01A`): branch `fedb53a633d6834f6f4f53416d0f75d4667bd127` | merge `a0fd445` | `check.mjs M01A` `9/9 pass` | `PASS`
- `M08A` (`W06`, `v2/M08A`): branch `eccea14a7278c2deb882a60aef731743b23ce06a` | merge `fe403ef` | `check.mjs M08A` `8/8 pass` | `PASS`
- `M02A` (`W03`, `v2/M02A`): branch `7bb5fc2015336359e58a7098a467c4b1863b29ab` | merge `a20be2b` | `check.mjs M02A` `6/6 pass` | `PASS`
- `M04A` (`W02`, `v2/M04A`): branch `9a4a699eb5711f523e4764f84e60d4554a9dfe27` | merge `d0b76c6` | `check.mjs M04A` `12/12 pass` | `PASS`
- `M05A` (`W05`, `v2/M05A`): branch `941eaa2cdd2d3986cf6fa3e38bca35e7f51b8382` | merge `d182ee8` | `check.mjs M05A` `9/9 pass` | `PASS`
- `M07A` (`W04`, `v2/M07A`): branch `188add3ed9b0ed3afe02d2b29c4e496fd5e2ea2f` | merge `086f693` | `check.mjs M07A` `9/9 pass` | `PASS`
- `M13A` (`W09`, `v2/M13A`): branch `6a986102d5854dcdf07fd9952adc7d57ba848650` | merge `15c6e60` | `check.mjs M13A` `9/9 pass` | `PASS`
- `M03A` (`W01`, `v2/M03A`): branch `2d1da4f548f001160c20566019c830bc94c1b336` | merge `4fd2783` | `check.mjs M03A` `6/6 pass` | `PASS`

Wave 2 released (`M01B`, `M03B`, `M08B`, `M10A`, `M11A`); batched Yaci L2 execution deferred until S1/S2 gate merges per `12-TEST-AND-ACCEPTANCE.md`.

## Wave 2 partial integration & M02B unlock (2026-12-13T08:20Z)

- `M01B` (`W10`, `v2/M01B`): branch `5ff4ed56953e3b1cf134f3ab477c98ec5b77b747` | merge `adffc980e6c24e5ad0cab432015b4be82bc6dcd` | `check.mjs M01B` `13/13 pass`, `M01A` `9/9 pass`, `tsc` exit `0`, `gitleaks` `0` new leaks | `PASS` (root `LICENSE` + 9 workspace license fields queued for Lead before M14).
- Lead disposition: `M02B` (`W03`, depends on `M01`) released immediately on `v2/M02B`.

## Wave 2 M11A, M10A, M08B integration (2026-12-13T08:26Z)

Base `500250c0c98eeadfa4e7738f21cf6adf53ebbd1c` | Integrated octopus merge `d858a3623722d65f28b42e567d54a194b1fb8b9f` (`aiken check`: `695` checks, `0` errors, `0` warnings; integrated node test suite `M11A`/`M10A`/`M08A`/`M08B`: `27/27` pass, `0` fail, `0` skipped; `gitleaks` `0` leaks on `off-chain/rewards`, `off-chain/payroll`, `off-chain/org`, `on-chain/validators/v2`; `STEALTH_CLEAN`).

- `M11A` (`W08`, `v2/M11A`): branch `453e2680555fac0407dcaed6a5989e990343be59` | merge `d858a3623722d65f28b42e567d54a194b1fb8b9f` | `M11A.test.mjs` `7/7 pass`, `v2/rewards` `36/36` | `PASS`
- `M10A` (`W07`, `v2/M10A`): branch `a6114ca0848facaecd34a7153372407bac4c001a` | merge `d858a3623722d65f28b42e567d54a194b1fb8b9f` | `M10A.test.mjs` `7/7 pass`, `v2/payroll` `25/25` | `PASS`
- `M08B` (`W06`, `v2/M08B`): branch `3c084670065a211fd9e014e12f1188fc13ef615e` | merge `d858a3623722d65f28b42e567d54a194b1fb8b9f` | `M08B.test.mjs` `5/5 pass`, `M08A.test.mjs` `8/8 pass`, `tsc` exit `0` | `PASS`
- `M02B` (`W03`, `v2/M02B`): branch `cfee8bda0ba33ca7baf8329a5cea896b6440b3c1` | merge `6020fb0ee0fd76b1d188a78327f9127f9fccae6e` | `check.mjs M02B` `6/6 pass`, `M02A` `6/6 pass` (`12/12` combined), `gitleaks` `0` leaks, `STEALTH_CLEAN` | `PASS` (L3 live Preprod + L2 S1/S2 held for batched gate per `12-TEST-AND-ACCEPTANCE.md`).
- `M03B` (`W01`, `v2/M03B`): branch `562511ff3d0e9c63bbe01180082216841f2a4c19` | merge `788354cf08cc7ae9ea235d2b260aeb01e53ac54f` | `check.mjs M03B` `4/4 pass`, `M03A` `6/6 pass`, `aiken check` `722/722`, `gitleaks` `0` leaks, `STEALTH_CLEAN` | `PASS` (blocker logged: `BLK-M03B-SCRIPT-SIZE` compiled `27360 B` exceeds 16384 B deploy tx size until Yaci `maxTxSize >= 32768` for S1 or script split/reduction before Preprod L3).

## Pre-gate parallel prep & tooling merges (2026-12-13T09:19Z)

- `M13-site-prep` (`W09`, `v2/M13-site-prep`): merge `bca59a2cecd8d01269a0700c7dd0eb2678b74c01` | `16/16 pass` (`M13A` + `M13-site-prep`) | `PREP_MERGED` (awaiting full `M13B` gate).
- `M09-prep` (`W06`, `v2/M09-prep`): merge `29131382b32f27d234403c4c7805613208c735ae` | `19/19 pass` (`M08A` + `M08B` + `M09-prep`) | `PREP_MERGED` (awaiting `M05B`/`M06B` + `M09B` gate).
- `M05-prep` (`W05`, `v2/M05-prep`): merge `81870943b6f6a0e9f4ac1ad98c506a4c65142f40` | `17/17 pass` (`M05A` + `M05-prep`) | `PREP_MERGED` (awaiting `M04B` + `M05B` gate).
- `M12-prep` (`W08`, `v2/M12-prep`): merge `9e3dad2ab2f7f0ab3315c623b5fb25dab0d9a2b5` | `18/18` `v2/governance`, `6/6` `M12-prep.test.mjs` | `PREP_MERGED` (awaiting `M09B` + `M12B` gate).
- `lead-chain` (`Lead`, `v2/lead-chain`): merge `ffaaeb1b5951d4908cedf2d5840ecdb072932d9f` | `chain.test.mjs` `7/7 pass`, live WSL Yaci smoke `exit 0` | `PASS` (`tools/v2/chain.mjs` operational).
- `M07-prep` (`W04`, `v2/M07-prep`): merge `3fdcd8729cf0516b36c7f3bae1175cad8532193b` | `15/15 pass` (`M07A` + `M07-prep`) | `PREP_MERGED` (awaiting `M05B`/`M06B` + `M07B` gate).
- `M06-prep` (`W03`, `v2/M06-prep`): merge `c9256a0ff65701250df226b4550e8208e259f4d3` | `8/8 pass` (`M06-prep`) | `PREP_MERGED` (awaiting `M04B` + `M06B` gate).
- `M13-sdk-prep` (`W09`, `v2/M13-sdk-prep`): merge `6c5040ba406cb529bff188d8134dee63b0afdbc4` | `15/15 pass` (`M13A` + `M13-sdk-prep`) | `PREP_MERGED` (awaiting full `M13B` gate).
- `M13-web-prep` (`W09`, `v2/M13-web-prep`): merge `9d24c6e810fc5f3e61f4e9c5b6b1d43491bcba91` | `16/16 pass` (`M13A` + `M13-web-prep`, Playwright Chromium E2E) | `PREP_MERGED` (awaiting full `M13B` gate).
- `M11-prep` (`W08`, `v2/M11-prep`): merge `ff356d5ea7a5cd38132b09cbf6466c3d230b108d` | `12/12 pass` (`M11A` + `M11-prep`) | `PREP_MERGED` (awaiting `M09B` + `M11B` gate).

## Wave 3 M04B integration & M05B/M06B release (2026-12-13T09:52Z)

- `M04B` (`W02`, `v2/M04B`): branch `6d7990cca95216d273336e8e6db0c965c15ef47d` | merge `c93ed6c290b51a592fafdee1905249ba231fc08f` | `check.mjs M04B` `7/7 pass`, `M04A` `12/12 pass` (`19/19` combined), `aiken check` `725/725`, `gitleaks` `0` leaks, `STEALTH_CLEAN` | `PASS` (`M06B` must add `referenceScriptUtxo` support matching `on-chain/lib/v2/core/tx-builder.ts` and handle Close accrued fees `< 849070` lovelace; batched S1 Yaci devnet runs after `M05B`/`M06B`).
- Lead disposition: **`M05B` (`W05`, `off-chain/gateway/src/v2/**`) and `M06B` (`W03`, `off-chain/engine/src/v2/settlement/**`) released immediately.**

## Wave 3 M05B/M06B integration & Wave 4 M07B/M09B release (2026-12-13T10:05Z)

- `M10-prep` (`W07`, `v2/M10-prep`): merge `68a8a6aa5d4523ba684d3ab7c867f1afa8ccb1ce` | `14/14 pass` (`M10A` + `M10-prep`) | `PREP_MERGED` (awaiting `M09B` + `M10B` gate).
- `M06B` (`W03`, `v2/M06B`): branch `0ba3b0b8735ed3eeb370a0691955dbb82350b50e` | merge `60c18abf5a7e34c974123fe359c1e63f283f0b71` | `check.mjs M06B` `2/2 pass`, `M06-prep` `8/8 pass` (`10/10` combined), `gitleaks` `0` leaks, `STEALTH_CLEAN` | `PASS` (`referenceScriptUtxo` Conway 16384 B compatibility + Close min-UTxO top-up verified).
- `M05B` (`W05`, `v2/M05B`): branch `ef487f2ab0b4dd969b8a4db0cba2b5a0d0fe6620` | merge `60c18abf5a7e34c974123fe359c1e63f283f0b71` | `check.mjs M05B` `9/9 pass`, `M05A+M05-prep` `17/17 pass` (`26/26` combined), `gitleaks` `0` leaks, `STEALTH_CLEAN` | `PASS`.
- Lead disposition: Wave 3 closed. **`M07B` (`W04`, `off-chain/commerce/src/v2/**`) and `M09B` (`W06`, `off-chain/org/src/treasury/**`) released immediately.** Batched Yaci S1 execution (`tools/v2/chain.mjs`) queued alongside/after `M07B`.

## Wave 4 M07B/M09B integration & Wave 5 M10B/M11B/M12B release (2026-12-13T10:27Z)

- `M07B` (`W04`, `v2/M07B`): branch `9b00eea70ed2b31f44154dcde597ac9f587892fb` | merge `d5348f67b14828bb7d71289a511ce8534ebbdf90` | `check.mjs M07B` `4/4 pass`, `M07A+M07-prep` `15/15 pass` (`19/19` combined), `gitleaks` `0` leaks, `STEALTH_CLEAN` | `PASS` (`merchant-main.ts` + live `M05B`/`M06B` script-payer x402 verified).
- `M09B` (`W06`, `v2/M09B`): branch `8f82aba9c9fe308ba4af3e50df27a5e2d3c5d80e` | merge `73120dfb3750faecc1573e630782e4faa5a9fce9` | `check.mjs M09B` `3/3 pass`, `M08A+M08B+M09-prep` `19/19 pass` (`22/22` combined), `gitleaks` `0` leaks, `STEALTH_CLEAN` | `PASS`.
- Lead disposition: Wave 4 closed. **`M10B` (`W07`, `off-chain/payroll/**`, `on-chain/validators/v2/payroll.ak`), `M11B` (`W08`, `off-chain/rewards/**`, `on-chain/validators/v2/rewards.ak`), and `M12B` (`W08`, `off-chain/governance/**`, `on-chain/validators/v2/governance.ak`) released immediately.** Lead executing batched Yaci S1 (`M03..M07`) alongside Wave 5.

## Wave 5 M10B/M11B/M12B integration & M13B/Lead release (2026-12-13T10:39Z)

- `M11B` (`W08`, `v2/M11B`): branch `bb073030e7dd16013d5dae094df833949b6d1f3a` | merge `34e25f0e8ff580152eaa23f9ef878e5628f99c46` | `check.mjs M11B` `3/3 pass`, `M11A+M11-prep` `12/12 pass` (`15/15` combined), `v2/rewards` `36/36`, `gitleaks` `0` leaks, `STEALTH_CLEAN` | `PASS`.
- `M12B` (`W08`, `v2/M12B`): branch `cc6db1f302c075db97749c185f99695dbbe8c710` | merge `3d69eb0c470dbd2b19aec4b5efe059e3970375ae` | `check.mjs M12B` `3/3 pass`, `M12-prep` `6/6 pass` (`9/9` combined), `v2/governance` `18/18`, `gitleaks` `0` leaks, `STEALTH_CLEAN` | `PASS`.
- `M10B` (`W07`, `v2/M10B`): branch `52864f612d475f7d9755981f8493f262e7f4aaac` | merge `ba3f7c20ee5bd3e86f455ba352c6c5701bc76f83` | `check.mjs M10B` `3/3 pass`, `M10A+M10-prep` `14/14 pass` (`17/17` combined), `v2/payroll` `25/25`, `gitleaks` `0` leaks, `STEALTH_CLEAN` | `PASS`.
- Lead disposition: Wave 5 closed (`M00B..M12B` integrated). Executing Lead root glue (`LICENSE`, package licenses, `build:v2`, `THIRD-PARTY-NOTICES.md`, `observer-main.ts`, `api-main.ts`, `registry.json`), batched Yaci S1/S2, and `M13B` (`W09`).

## Lead root glue & M13B integration (2026-12-13T11:11Z)

- `lead-glue` (`Lead`, `v2/lead-glue`): branch `6c685d40586c180426f19edbae218356dc9b25b8` | merge `79df6335c6f5b3ff84145a2b828508a0717cd1b2` | `lead-glue.test.mjs` `6/6 pass`, `npm run build:v2` `exit 0` (`5` entrypoints), `check.mjs M00B` `exit 0`, `gitleaks` `0` leaks, `STEALTH_CLEAN` | `PASS`.
- `M13B` (`W09`, `v2/M13B`): branch `cfce59d174ccd2e0454e8c3209e0e60c0941f588` | merge `34f1d2447877eef06ac3284e950006aea962ba8b` | `check.mjs M13B` `6/6 pass`, `M13A` + `M13-sdk-prep` + `M13-site-prep` + `M13-web-prep` `29/29 pass` (`35/35` combined), Playwright Chromium headless E2E `PASS`, `docker compose config --quiet` `exit 0`, `gitleaks` `0` leaks, `STEALTH_CLEAN` | `PASS`.
- Lead disposition: `M00B..M13B` (14/15 gates) integrated. Ready for partner Phase 2 Compose/L3 verification (`observer-main.ts`, `api-main.ts`, `build:v2` live), Claude Code `v2/core` shrink + `governance.ak` patch integration, batched Yaci S1/S2, and final `M14B` (`W10`).

## Contract size shrink, governance fix, and SDK export integration (2026-12-13T11:25Z)

- `v2/claude-fixes` (`4ca1925`, `v2/core <= 16384 B` with shared `v2/guard`, `v2/governance <= 16384 B` + budget validation fix, `npm run build` + `@warppact/sdk/v2` export): `aiken check` `1080/1080` (`0` err/`0` warn), `npm run build` + `npm run build:v2` `exit 0` (`5` entrypoints), `M03B`+`M04B`+`M06B`+`M12-prep`+`M12B`+`SDK` `27/27 pass`, `M05B`+`M07B`+`M13B` `19/19 pass`, `gitleaks` `0` new leaks, `STEALTH_CLEAN` | `PASS`.
- Note for Preprod/Yaci S1: `blueprint/v2/registry.json` hashes updated (`v2/core`, `v2/guard`, `v2/governance`); `v2/guard` requires one-time network script publish + stake credential registration (`buildDeployScriptTx`, `buildRegisterGuardTx`) before first `Create` or `Configure`.
- Lead disposition: Ready for batched Yaci DevKit `S1`/`S2`, partner Phase 2 Preprod `L3` on updated hashes, and final `M14B` (`W10`).

## Partner PR #88 merge and host readiness fixes (2026-12-13T11:40Z)

- `PR #88` (`ops/v2-l3-host`, `af7aafa`): merged into `v2/integration` (`planning/v2/evidence/l3-host/**`, isolated Preprod key-wallet funding `e4a92d7b7b81d8b7c18db8d06aea62390f9d9c0837338b97add164c1823cf0cc` depth 4 verified across 11 UTxOs + 12 audited public-hash `.gitleaksignore` fingerprints + 6 legacy/test fixture fingerprints).
- Lead host-diagnostic fixes:
  - `off-chain/gateway/src/v2/main.ts`: implemented `startGatewayCli` and wired `isMainEntrypoint()` so `node off-chain/gateway/src/v2/main.ts` boots and serves `/health` cleanly instead of throwing `INVALID`.
  - `off-chain/web/src/v2/server.ts` & `pages.ts`: fixed `/health` `ready: allConfiguredUp` accuracy when upstreams are down, added `#wp-v2-unobserved-banner` for unloaded `slot 0` state, and added 302 redirects `/v2/rewards -> /v2/campaigns` and `/v2/recovery -> /v2/vaults`.
  - `deploy/v2/compose.yaml`: added persistent `api_data` SQLite volume (`WARPPACT_API_SQLITE_PATH`) and provider profile/URL passthrough for `observer` and `gateway`.
- Verification after final edit: `aiken build` `0` err/`0` warn, `npm run build` & `npm run build:v2` `exit 0` (`5` entrypoints), `M13B`+`M03B`+`M06B`+`M12B` `16/16 pass`, `M05B`+`M13-web-prep`+`M13B` `22/22 pass` (incl. live `gateway/src/v2/main.ts` subprocess boot + `SIGTERM` and Playwright Chromium headless E2E), `docker compose -f deploy/v2/compose.yaml config --quiet` `exit 0`, `check.mjs M00B` `exit 0`, `gitleaks git` (`origin/main..HEAD`, `53` commits) `0` leaks, `STEALTH_CLEAN` | `PASS`.

## Console, Merchant, Release Docs & Live Gateway Wiring (2026-12-13)

- `e86c1eb`: Completed 16-route `/v2/*` console live actions (`vaults`, `policies`, `security` recovery, `activity` receipts, `settings` enrollment), `merchant-main.ts` HTTP order/quote/delivery endpoints + default catalog (`deploy/v2/merchant-catalog.json`), and Compose stack (`deploy/v2/compose.yaml`); `42/42` M07/M13 tests + Playwright E2E + Compose validation `PASS`.
- `963c9cd`: Updated priority release documentation (`README.md`, `SECURITY.md`, `on-chain/THIRD-PARTY-NOTICES.md`, `deploy/v2/README.md`, `off-chain/sdk/src/v2/README.md`, `site/v2/*`, `release/v2/*`); `lead-glue` + `M13` `33/33 pass`, `gitleaks` `0` leaks.
- Gateway Live CLI, Compact Asset Alignment & Docs Sync:
  - Unified `deriveHmacKeys` in `off-chain/org/src/base/crypto.ts` (eliminating `api-main.ts` vs `gateway/main.ts` divergence).
  - Removed Blockfrost `projectId` leakage into Koios `bearerToken` in both `gateway/src/v2/main.ts` and `engine/src/v2/observer-main.ts`; fail-closed `503 SINGLE_SOURCE_READ_ONLY` for Koios-only gateway startups.
  - Added `vault-scripts.ts`, AES-256-GCM `keystore.ts` + `seal-keystore.ts`, and concurrent-safe `delegate-pool.ts`.
  - Fixed Blockfrost/Koios/Kupo dotted (`policy.asset`) vs SettlementEngine compact (`policyasset`) asset-key normalization and Blockfrost `getUtxosAtAddress` null-slot `observeConfirmedTx` confirmation check in `off-chain/engine/src/v2/settlement/builder.ts`.
  - Added `M05C.test.mjs` live subprocess suite and synced release docs (`CHANGELOG.md`, `deploy/v2/.env.example`, `site/v2/{demo,showcase}.html`, `release/v2/acceptance-record-v2.md`, `planning/v2/{03,14,16}`).

## Preprod L3 Execution & M14B Documentation Reconciliation (2026-12-13)

- `origin/ops/v2-l3-host` (`bcd9158`, historical snapshots preserved under `planning/v2/evidence/l3-host/**`): Partner confirmed Preprod signer funding `ca33cd8d567af889ad60263e0fbeaeec2d0bdcaee28af8fb6818d86dd26b6424` (`depth 26`), `v2/guard` publication `68b8563514a769441d896c3423eeb7e42f7cebebde2254e9e80d38deb99117c3#0` (`depth 3`, `32,156,910` lovelace deposit, `485,293` fee), `v2/guard` stake registration `fadbed5d789c02212d116fdf6b66a089b1e897afc4f6036bbd39792d82267b4d` (`depth 3`, `2,000,000` deposit, `165,765` fee), and parameterized `v2/core` publication `30b761e7e66d890d4feb25c2637e153de5507d6c8fd291e3ff0a96dc34e6a1e4#0` (`depth 4`, `67,723,030` deposit, `848,381` fee, signed tx `15,750` bytes < `16,384` B) before pausing on `Invalid EvaluationResult key` at `Create` preview.
- `914b275` (`Lead`, `v2/integration`): Fixed Blockfrost Conway withdrawal `EvaluationResult` key mapping, Koios `tx_info`/`utxo_info` hydration, chain-tip anchored validity windows, `Pay` pre-eval fee caps, dotted unit normalization in `toSettlementMeshUtxo`, and `delegatePool.release` cleanup. Executed live Preprod run (`blockfrost-koios`, `release/v2/preprod-evidence-v2.json`):
  - `publishGuard` `5b354a3a...#0` (`depth 3`), `registerGuard` `ALREADY_REGISTERED_ON_PREPROD` (`ConwayCertsFailure StakeKeyRegisteredDELEG` confirming shared guard `4b526997...` already registered via `fadbed5d...`), `publishCore` `46300b3a...#0` (`depth 3`), `Create` `f0eb978a...` (`depth 28`), `Fund` 100 tADA `dadb9fed...` (`depth 3`), `Configure` `0eeeee4b...` (`depth 3`), HTTP Gateway `Pay` 2 tADA + 422 over-cap refusal + idempotent replay `af465f2b...` (`depth 4`, `557,552` lovelace network fee, `836,328` lovelace collateral), `Revoke` `37af3669...` (`depth 3`, post-revoke `POLICY_VIOLATION`), Gateway-OFF `Withdraw` 50 tADA `7ea8276c...` (`depth 3`), Gateway-OFF `Close` burning `WP2` `a7cebed7...` (`depth 3`), and `v2/payroll` `CreateLock` `f99e8158...` (`depth 4`) + `Claim` 3 tADA `678dcf71...` (`depth 4`). Observed exact reserves: `8 ADA` vault (`v2/core`) and `3 ADA` payroll (`v2/payroll`).
- `M14B` Reporting Reconciliation: Reconciled `REP-01..REP-10` and `OP-01..OP-05` honestly across `release/v2/{release-status.md,requirements-matrix.md,known-limitations.md,operator-validation-report.md,preprod-manifest-v2.json,acceptance-record-v2.md,README.md}`, root `{README.md,SECURITY.md,CHANGELOG.md}`, and `planning/v2/{PLANNING-PROGRESS.md,integration-ledger.md}`. Remaining open items held explicitly: live Preprod USDM (`NOT_RUN`), hosted `x402` facilitator (`INCOMPLETE`), `v2/rewards`/`v2/governance` live Preprod txs (`NOT_RUN`), external `OP-01..OP-05` (`NOT_RUN`), archived `S1`/`S2` + `verification/v2/final/` clean-clone L4 replay, and final immutable release seal SHA (`PENDING_M14B_SEAL_MERGE`).
