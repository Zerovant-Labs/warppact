# WarpPact V0.1 Submission and Release Checklist

This is the V0.1 checklist. For the current candidate, use the [V2 release index](v2/README.md) and [release status](v2/release-status.md).

Release verification and submission guide for Zerovant (Zerovant Labs), repository `Zerovant-Labs/warppact`. Reviewed `develop` baseline `15b614c3478c6ee9a43939b6d1fa7a4e444f582d` is the PR #84 merge. G5 and G6 passed for direct ADA fallback. G7 passed within its read-only and pairing scope. The technical lead approved preparing a disclosed partial release. G8, exact-head merge approval, G9 and the final submission SHA remain open.

## 1. Environment Setup and Reproducible Build

### Pinned Toolchain Prerequisites

- `Node.js` `v22.22.0` (`npm` `10.9.4`)
- `Aiken` `v1.1.24` (`aiken v1.1.24+bacbeb3`) on `PATH` - required for validator builds/tests and for `@warppact/engine` script reconstruction (`just deploy-preprod`, `just recover-owner`); do **not** substitute Mesh `applyParamsToScript`.
- `just` task runner (`Justfile`, `on-chain/Justfile`, `off-chain/Justfile`, `devnet/Justfile`)
- `Yaci DevKit` `0.12.0` (`CARDANO_INIT_REQUIRE_DEVNET=1 just test`, Linux x64 or macOS arm64; keep ports `8080` and `10000` free)
- `gitleaks` (for secret scanning)

### Clean-Clone Verification Replay

```bash
sh release/fresh-clone-verify.sh https://github.com/Zerovant-Labs/warppact.git "${WP_TARGET_SHA:?Set the full candidate SHA}"
# Or step by step in a clean checkout:
npm ci --ignore-scripts
just build
just test-on-chain
just test-foundation
just test-off-chain
node --test verification/E07/E07-Q.test.mjs verification/E07/E07-T01.test.mjs verification/E07/E07-T02.test.mjs verification/E07/E07-D.test.mjs verification/E07/E07-T03.test.mjs verification/E07/E07-R.test.mjs
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

### Private Runtime Configuration (`.env.example`)

Copy `.env.example` to an external mode-`0600` environment file outside the repository (`WP_OPERATOR_ENV` when launching operator scripts). Never commit secrets, `BLOCKFROST_PROJECT_ID`, `.skey` envelopes, pairing codes, or agent tokens.

Key runtime variables (see `.env.example` for full list):

- Provider (`DEC-PROVIDER-FINAL`): `WP_NETWORK=preprod`, `WP_PROVIDER_URL=https://cardano-preprod.blockfrost.io/api/v0`, `BLOCKFROST_PROJECT_ID` (secret, external only), `WP_PREPROD_GENESIS_HASH=162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86`.
- Operator startup: `WP_MODE`, `WP_MANIFEST=release/preprod/manifest-v1.json`, `WP_OWNER_DESCRIPTOR`, `WP_DELEGATE_KEY_FILE`, `WP_AGENT_TOKEN_FILE`, `WP_PAIRING_FILE`, `WP_RUNTIME_DIR`, `WP_DB`, `WP_MERCHANT_DB`, `WP_SIGNER_SOCKET`, loopback ports `WP_WEB_PORT`, `WP_OWNER_PORT`, `WP_GATEWAY_PORT`, `WP_MERCHANT_PORT`.
- Deployment-only (`E07-D`, human-gated): `WP_SMOKE_MODE=authorized`, `WP_OWNER_KEY_HASH`, `WP_OWNER_KEY_FILE`, `WP_DELEGATE_KEY_HASH`, `WP_MERCHANT_ADDRESS`, `WP_SPONSOR_CHANGE_ADDRESS`, `WP_REFERENCE_ADDRESS`, `WP_SEED_REF`, `WP_FEE_UTXO_REF`, `WP_REFERENCE_FEE_UTXO_REF`, `WP_COLLATERAL_UTXO_REF`, `WP_PRINCIPAL`, `WP_RESERVE`, `WP_SPONSOR_FLOAT`, `WP_DEPLOY_STATE_FILE`, `WP_DEPLOYMENT_CONFIRMATIONS`, `WP_REVIEWED_REFERENCE_DIGEST`, `WP_REVIEWED_CREATE_DIGEST`.

## 2. Known Limitations and Incomplete Features

1. **`P0-07` / `G4` x402 Protocol Commerce is `INCOMPLETE`:**
   - Hosted facilitator `https://x402.preprod.cardanofoundation.org/verify` rejected our script-backed Preprod payment payload with `invalid_exact_cardano_payload_phase1_invalid` on tx `c45adba3e965ae5e4db6923118744d175b6d770c41b9e99efdd00c8c8998c747`.
   - Direct ADA payment confirmed and resource delivered (authorized fallback; not x402). x402 commerce is incomplete (`P0-07`). Transaction: `fab232421f6713d7a461dfa2831dd7798cc49c69800d90e1406915978ba86739` (`2000000` lovelace ADA-only to `addr_test1vpdxugvjyzy20mlg5tegcv4afj47ht5esyaehuwm4nfaq5q4n47xz`; authorized operator-run `deliverDirect` at `a61eaa4` verified `delivered=true`, `depth=173`, `resourceHash=b23db44991c8e29a4972bb5fa2565de57ac144df4d8334e08a5ed783bdab6c59`).
   - `G5` (`E04-T03`) `PASSED` for the direct ADA fallback only (ledger `G5-ACCEPTANCE`, `D13`): one gateway-routed delegate payment of `2000000` lovelace, tx `fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314` (block `5521080`, Koios depth `7` at review, fee `494061` from the delegate fee input outside purchase authority), `confirmed`/`delivered` with `resourceHashMatches=true`, and an idempotent replay after a gateway restart returned the same opId and txId with no second transaction. x402 commerce is incomplete (`P0-07`); no x402 compliance or settlement is claimed. `WP-13` and `WP-16` keep in-process (`E04-T03`) and Yaci (`E04-T02`) scope only: no live Preprod rollback or concurrency race was run.
2. **Preprod Infrastructure Window (`DEC-PROVIDER-FINAL`):**
   - `release/frontend.mjs` targets `https://cardano-preprod.blockfrost.io/api/v0` exclusively. Blockfrost announced Preprod API shutdown on `30 December 2026`; live Preprod verification and judging demos must run before that shutdown.
3. **Downstream Live Integration Pending (`E07-T03`):**
   - `G6` (`E05-T03`) `PASSED` (ledger `G6-ACCEPTANCE`, `foundation/f0` `b251c48`): one direct ADA payment of `2000000` lovelace requested through the E05 MCP stdio server and SDK, tx `b7983b098be67eae61993e767c9738e424908013410251d48e5b09ed18731ec6` (block `5521200`, Koios depth `4` at check), `confirmed`/`delivered` with a matching receipt resource hash; repeated `wallet_pay` returned the same opId and txId, exactly one payment. Account state: spent `8000000` of ceiling `10000000`, remaining authority `2000000`. Direct ADA payment confirmed and resource delivered (authorized fallback; not x402). x402 commerce is incomplete (`P0-07`). `WP-13` and `WP-16` keep their in-process and Yaci scope.
   - `G7` (`E06-T03`, ledger `G7-ACCEPTANCE`): read-only live console verification passed; live receipt rendering, revoke and recovery `NOT_RUN` (receipt `NOT_SHOWN_BY_CONSOLE`); `P0-09` `PARTIAL`; `P0-07` `INCOMPLETE`; no payment or owner wallet mutation in `G7`.
4. **POSIX Exclusive Store & Agent Token Permissions:**
   - `openStore` and the stdio MCP token reader enforce POSIX file ownership (`process.getuid()`) and `0600`/`0700` permissions; live operator deployments target Linux / macOS.
5. **NPM Advisory Disposition:**
   - Upstream transitive audit findings documented at F0 in `planning/decisions/F0-dependencies.md`; `@x402/core` Zod input sizes are bounded by `@warppact/commerce` before parsing.

## 3. Published Preprod Evidence List

### Deployed Validator and Smart Account (`E07-D`, `release/preprod/manifest-v1.json`)

- Manifest SHA-256: `3284048e4f3b18c55e8119329aa3dfffa909312da05b4c26dfdbb5cee91eb17c`
- Network & genesis hash: `preprod` / `162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86`
- Blueprint SHA-256: `ed71b822a6778832aaa1dbe95a6d38e5b43389b22aa72ad796065201b199baae`
- Plutus version: `PlutusV3` (`parameters`: `ownerKeyHash` `d565800ae0dac7b5ff425a68a06603c9250395806f03fd60b5e7b09a`, `seedRef` `41eaf9ff13c48ea87cdd8739a256e6b1b92a68f503f665dab325ae84f04320b8#0`)
- Applied script hash & marker policy ID: `0a58a5167aa073ddc95e619a546a18ea98754eeeb115de63cb6ea8c3`
- Marker asset name: `5750` (account ID `preprod:0a58a5167aa073ddc95e619a546a18ea98754eeeb115de63cb6ea8c3.5750`)
- Script address: `addr_test1wq993fgk02s88hwftese54r2rr4fsa2wa6c3thnredh23sc68vqc3`
- Reference output: `a1b7dc91f159a82a0f181e454b9317ed2e4f51ed1a73e99b4ffd1642678e2580#0`
- Account creation txId: `cdc2593f8fc5ed8c9dc71cc0ad1db09b8c96ac32ad4c5f91d1fdabc163e40245` (slot `141343747`, block `caf306ee95aec273278235cf319d3f705bbc3bb021b8ce2aaca92bd0ccf913af`, depth `>= 2`, source SHA `5d904f350c40c84e5009faf27e5489039d4193a8`)

### Payment & Commerce Probe Evidence (`E02-P`, `E03-P`, `G4` in PR #67)

- Hosted x402 `/verify` FAIL candidate txId (not submitted): `c45adba3e965ae5e4db6923118744d175b6d770c41b9e99efdd00c8c8998c747` (`invalid_exact_cardano_payload_phase1_invalid`).
- Authorized direct ADA fallback confirmed txId: `fab232421f6713d7a461dfa2831dd7798cc49c69800d90e1406915978ba86739` (`slot 141380298`, `2000000` lovelace -> `addr_test1vpdxugvjyzy20mlg5tegcv4afj47ht5esyaehuwm4nfaq5q4n47xz`, `seq 3`, `spent 4000000/10000000`).
- Authorized operator-run `deliverDirect` delivery check at `a61eaa4` (`PR #67` `G4`): `kind=included`, `depth=173`, `delivered=true`, `x402=false`, `exit=0`; `cardano-parameters-v1` (Preprod `slot 141380193`) `resourceHash` `b23db44991c8e29a4972bb5fa2565de57ac144df4d8334e08a5ed783bdab6c59` (archived snapshot SHA-256 `c47d2b1ec5c32da908ea7b9385be7e225e2736a3ff9f29b097fb691515039cdb`). Live gateway-routed Pay (`G5`) is recorded separately in ledger `G5-ACCEPTANCE` (tx `fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314`, direct ADA fallback only).

### Verification Suites

- Validator suite: `on-chain` (`aiken check`, `193` tests: `189` unit, `4` property).
- V1 contract conformance: `shared/v1/tests/contract.test.mjs`, `tools/ownership/check.mjs`, `tools/ownership/imports.mjs`, `tools/ownership/artifacts.mjs`.
- System & release suites: `verification/E07/E07-Q.test.mjs`, `verification/E07/E07-T01.test.mjs`, `verification/E07/E07-T02.test.mjs`, `verification/E07/E07-D.test.mjs`, `verification/E07/E07-T03.test.mjs`, `verification/E07/E07-R.test.mjs`, and `release/fresh-clone-verify.sh`.

## 4. Upstream Attribution and Verified Licenses

- **Origin & Scaffold:** `cardano-init` `0.6.1` (`d2f47310b528a7e3818a5527cd1198009b8ad359`, initial `G0` commit `17559462a85b7fcbdba5f9c8489b6e06626edd64`, `Apache-2.0`).
- **On-Chain Package (`on-chain/aiken.toml` & `on-chain/aiken.lock`):**
  - `warppact/on-chain` `1.0.0`: `Apache-2.0`
  - `input-output-hk/contracts-library-aiken` `0.2.0` (`v0.2.0`, `Apache-2.0` in package `aiken.toml`)
  - `aiken-lang/stdlib` `v4.0.0` (Apache-2.0 as stated in the pinned package's `LICENSE`). See [on-chain third-party notices](../on-chain/THIRD-PARTY-NOTICES.md).
- **Off-Chain Pinned Dependencies (`package-lock.json`):**
  - `@contracts-library/meshjs` `0.2.0` (`Apache-2.0`)
  - `@meshsdk/core`, `@meshsdk/core-cst`, `@meshsdk/common`, `@meshsdk/transaction` `2.0.1` (`Apache-2.0`)
  - `@x402/cardano`, `@x402/core` `2.26.0` (`Apache-2.0`)
  - `@harmoniclabs/cbor` `1.6.0` (`Apache-2.0`)
  - `@modelcontextprotocol/sdk` `1.26.0` (`MIT`)
  - `blakejs` `1.2.1` (`MIT`)
  - `dotenv` `16.6.1` (`BSD-2-Clause`)
  - `typescript` `5.9.3` (`Apache-2.0`), `esbuild` `0.27.3` (`MIT`), `playwright` `1.58.2` (`Apache-2.0`), `vitest` `2.1.9` (`MIT`)
  - The repository has no root license declaration. Root and off-chain package manifests omit a `license` field.

## 5. Final Submission Gates (Before G9)

- [x] `G5` (`E04-T02`, `E04-T03`) `PASSED` (direct ADA fallback only; ledger `G5-ACCEPTANCE`)
- [x] `G6` (`E05-T03`) `PASSED` (direct ADA fallback only; ledger `G6-ACCEPTANCE`)
- [x] `G7` (`E06-T03`) `PASSED` within `AUTH-G7-READONLY-CONSOLE` only (ledger `G7-ACCEPTANCE`)
- [x] `E07-T03` integrated audit suite (`verification/E07/E07-T03.test.mjs`) and `E07-R` checks (`verification/E07/E07-R.test.mjs`, `release/fresh-clone-verify.sh`) implemented and verified
- [x] Linux clean-clone strict replay passed on `e539f5226791ace3c9baf56ba937e105e60e17a4` (`npm ci --ignore-scripts`, `just build`, `CARDANO_INIT_REQUIRE_DEVNET=1 just test`, `193` Aiken, `19` foundation, `20` Vitest + `68` workspace tests, `41` `verification/E07/*.test.mjs`, `gitleaks` clean)
- [x] Independently confirmed GitHub Actions results for the exact reviewed baseline. Run `49017663358` attempt `2` completed with `classify`, `fast`, `strict` and `ci-required` all `SUCCESS`. The strict build and devnet step executed. [GitHub Actions attempt 2](https://github.com/Zerovant-Labs/warppact/actions/runs/49017663358/attempts/2)
- [ ] Collect independent public fresh-clone replay on the effective candidate. Record pinned toolchain, strict local Yaci outcome, E07 suite results, scope and evidence digests. Apply D11 and verify the exact integrated candidate if the tree changes.
- [ ] Collect full and production-only dependency advisory reports and the gateway runtime reachability disposition for the effective candidate. Verify Preprod deployment evidence against the manifest and blueprint.
- [ ] Obtain the technical lead's final disposition on the exact head, including the original G8 gaps. Keep `P0-07 INCOMPLETE`, `P0-09 PARTIAL`, and the environment-specific limits in the [acceptance record](acceptance-record.md).
- [ ] Verify the canonical `develop -> main` PR head, ancestry, required checks and approval before merge.
- [ ] On the resulting public `main` SHA, complete [SETUP §5](../SETUP.md#5-release-from-the-verified-sha) in a clean clone, including strict devnet, E07-R, clean tree, read-only Preprod frontend startup with an external provider credential and deployment evidence consistency. Record G9 disposition.
- [ ] Confirm the registered human roster with the technical lead and publish confirmed display names as approved. Confirm individual registration and the kickoff receipt privately.
- [ ] The human technical lead submits the public repository URL and verified final SHA before 13 December 2026 at 18:00 UTC / 23:30 IST. The hosted frontend URL field is optional. Retain the actual acknowledgment privately. [Official rules](https://alwaystrue.io/terms-hackathon)
