# WarpPact V0.1 Acceptance Record (E07-R Draft)

Prepared on branch `feat/e07-verification-release` synced to `origin/develop` `20bb5d8` (`12 December 2026`, after PR #73 and ledger `G5-ACCEPTANCE`). This record captures observed gate status, invariant coverage, live Preprod evidence, explicit `INCOMPLETE` disclosures, and remaining `NOT_RUN` items prior to `E07-T03`, `G8`, and `G9`.

## 1. Product and Protocol Status Summary

- **Product identity:** WarpPact (`warppact` repository) - agent-native Cardano programmable smart-account wallet (`on-chain` Aiken Plutus V3 validators, `@warppact/v1`, `@warppact/engine`, `@warppact/commerce`, `@warppact/gateway`, `@warppact/sdk`, `@warppact/web`).
- **Canonical commerce status (`PR #67`, `P0-07` / `G4`):** Direct ADA payment confirmed and resource delivered (authorized fallback; not x402). x402 commerce is incomplete (`P0-07`). Transaction: `fab232421f6713d7a461dfa2831dd7798cc49c69800d90e1406915978ba86739`. In `E03-P`, hosted `/verify` against `https://x402.preprod.cardanofoundation.org/verify` failed (`invalid_exact_cardano_payload_phase1_invalid` for tx `c45adba3e965ae5e4db6923118744d175b6d770c41b9e99efdd00c8c8998c747`). `G5` (`E04-T03`) `PASSED` for the direct ADA fallback only (ledger `G5-ACCEPTANCE`, `D13`): one gateway-routed delegate payment of `2000000` lovelace, tx `fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314` (block `5521080`, Koios depth `7` at review, fee `494061` from the delegate fee input outside purchase authority), `confirmed`/`delivered` with `resourceHashMatches=true`, and an idempotent replay after a gateway restart returned the same opId and txId with no second transaction. x402 commerce is incomplete (`P0-07`); no x402 compliance or settlement is claimed. `WP-13` and `WP-16` keep in-process (`E04-T03`) and Yaci (`E04-T02`) scope only: no live Preprod rollback or concurrency race was run. `G6` (`E05-T03`) `PASSED` (ledger `G6-ACCEPTANCE`, `foundation/f0` `b251c48`): one direct ADA payment of `2000000` lovelace requested through the E05 MCP stdio server and SDK, tx `b7983b098be67eae61993e767c9738e424908013410251d48e5b09ed18731ec6` (block `5521200`, Koios depth `4` at check), `confirmed`/`delivered` with a matching receipt resource hash; repeated `wallet_pay` returned the same opId and txId, exactly one payment. Account state: spent `8000000` of ceiling `10000000`, remaining authority `2000000`. Direct ADA payment confirmed and resource delivered (authorized fallback; not x402). x402 commerce is incomplete (`P0-07`). `WP-13` and `WP-16` keep their in-process and Yaci scope. `G7` is authorized (`AUTH-G7-READONLY-CONSOLE`) but `NOT_RUN`.

## 2. Gate Ledger Snapshot (Observed up to `20bb5d8`)

| Gate / Milestone | Status | Merge / Reference | Summary |
|---|---|---|---|
| `G0` | `PASSED` | `17559462a85b7fcbdba5f9c8489b6e06626edd64` | Initial `cardano-init` `0.6.1` scaffold commit on `main`. |
| `F0` (`LEAD-FOUNDATION`) | `PASSED` | PR #1 (`7ede487`) | Shared V1 schemas/fixtures (`fff1844d...`), workspace skeleton, pinned locks. |
| `CI0` (`E07-T01`) | `PASSED` | `develop` | GitHub Actions `classify`, `fast`, `strict`, `ci-required`, ownership/import/artifact gates. |
| `E01-T01..T03` / `G1` | `PASSED` | `develop` | Aiken `v1.1.24` Plutus V3 `account.account` blueprint (`ed71b822a6778832aaa1dbe95a6d38e5b43389b22aa72ad796065201b199baae`), `contracts-library` `v0.2.0`. |
| `E07-T02` | `PASSED` | PR #41 | Independent system verification harness, forkable rollback fixture, deploy preflight. |
| `E07-D` | `PASSED` | PR #46 (`b450fa6`) | Live Preprod script reference + account creation in `release/preprod/manifest-v1.json`. |
| `E02-T01..T03` / `G2` | `PASSED` | PR #64 (`52b9008`) | Engine construction, delegate signer quarantine, devnet + Preprod refusal guards. |
| `G3` (`E04-T01`, `E05-T01..T02`, `E06-T01..T02`) | `PASSED` | `develop` (`e8b1626`, `448082f`, ...) | Gateway SQLite FSM, TypeScript SDK & stdio MCP server, web console fixtures. |
| `E03-T03` / `E03-P` (`G4`) | `PASSED` (direct ADA fallback only; `x402 INCOMPLETE`) | PR #65 (`c1300db`), PR #67 (`b597044`) | Hosted x402 `/verify` `FAIL`; Preprod direct ADA fallback `fab23242...` confirmed and authorized operator-run `deliverDirect` at `a61eaa4` verified `delivered=true`, `depth=173`, `resourceHash` `b23db44991c8e29a4972bb5fa2565de57ac144df4d8334e08a5ed783bdab6c59`. |
| `E07-Q` (increments 1-2) | `PASSED` (local checks only) | PR #68 (`fae46a3`) | Independent system checks (`11 pass, 0 fail` local); 3 live integration checks explicitly `NOT_RUN`. |
| `G5` (`E04-T02`, `E04-T03`) | `PASSED` (direct ADA fallback only; `x402 INCOMPLETE`) | ledger `G5-ACCEPTANCE` (lead, `2026-12-12T16:13Z`), pinned runtime `1ea5aa6` | Gateway-routed Pay `fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314`, `confirmed`/`delivered`, `resourceHashMatches=true`, Koios depth `7`; restart + idempotent replay with the same opId/txId and no second transaction. `WP-13`/`WP-16` in-process and Yaci scope only. |
| `G6` (`E05-T03`) | `PASSED` (direct ADA fallback only; `x402 INCOMPLETE`) | ledger `G6-ACCEPTANCE` (lead, `2026-12-12T16:54Z`, `foundation/f0` `b251c48`; ledger PR to `develop` pending) | E05 MCP/SDK Pay `b7983b098be67eae61993e767c9738e424908013410251d48e5b09ed18731ec6`, `confirmed`/`delivered`, Koios depth `4`; spent `8000000`, remaining authority `2000000`; repeated `wallet_pay` returned the same opId/txId, exactly one payment. `WP-13`/`WP-16` scope unchanged. |
| `G7` (`E06-T03`) | `NOT_RUN` | Authorized (`AUTH-G7-READONLY-CONSOLE`), not executed (`G6` prerequisite met) | Read-only live console verification of the `G6` operation with one-time pairing; no payment and no owner CIP-30 mutation. To be filled from the lead's `G7` acceptance record only. |
| `E07-T03` | `NOT_STARTED` | Blocked by `G7` (`G5`, `G6` passed) | Full live E2E / Preprod smoke verification across the merged stack. |
| `G8` / `G9` | `NOT_STARTED` | Blocked by `E07-T03`, final replay | Final clean-clone replay, tag, and hackathon submission SHA. |

## 3. P0 Capability Coverage (`P0-01..P0-12`)

| ID | Capability | Status | Evidence / Notes |
|---|---|---|---|
| `P0-01` | Scaffold and `contracts-library` | `PASS` | `G0` scaffold commit + `on-chain/aiken.toml` (`contracts-library-aiken` `v0.2.0`) + `@contracts-library/meshjs` `0.2.0`. |
| `P0-02` | Owner-controlled smart accounts | `PASS` | Plutus V3 `Create`/`Fund`/`Withdraw`/`Close`, Preprod live creation tx `cdc2593f...`, `startRecovery` verified in `E07-Q`. |
| `P0-03` | Restricted delegate | `PASS` | On-chain ceiling/cap/merchant/asset/expiry enforcement + `E02` delegate signer (`241s` quarantine, pool bounds). |
| `P0-04` | Policy lifecycle | `PASS` | On-chain `Set`/`Revoke`, non-resetting `spent`, Preprod `Set` tx confirmed (`E02-P` A4). |
| `P0-05` | Wallet engine | `PASS` | `@warppact/engine` deterministic `WalletPort`/`OwnerPort` (`E02-T01..T03`, `E07-Q` submit outcomes & `WP-11`). |
| `P0-06` | Agent gateway | `PASS` (direct ADA fallback; Preprod `G5` evidence; x402 path not covered; awaiting human lead confirmation at `G8`) | `@warppact/gateway` SQLite FSM/locks/auth tested locally (`E04-T01`, `E07-Q`); live gateway + delegate signer Pay `fc7c7547...` resolved an ambiguous submit without resubmitting and replayed idempotently after restart (`G5-ACCEPTANCE`). |
| `P0-07` | Commerce | `PARTIAL` (**x402 `INCOMPLETE`**) | Direct ADA payment confirmed and resource delivered (`fab23242...`, `deliverDirect` `delivered=true`, `depth=173`, `resourceHash` `b23db44991c8e29a4972bb5fa2565de57ac144df4d8334e08a5ed783bdab6c59`, authorized fallback; not x402). x402 commerce is incomplete (`P0-07`, `invalid_exact_cardano_payload_phase1_invalid`). Gateway-routed direct ADA Pay `fc7c7547...` passed `G5` (fallback only; not x402). |
| `P0-08` | Developer integration | `PASS` (direct ADA fallback; Preprod `G6` evidence; x402 path not covered; awaiting human lead confirmation at `G8`) | `@warppact/sdk` client + MCP stdio server (`E05-T01..T02`, `E07-Q WP-15`); live Preprod MCP/SDK Pay `b7983b09...` in `G6-ACCEPTANCE` (runner `2 pass, 0 fail`). |
| `P0-09` | Web wallet | `PARTIAL` (`G7` `NOT_RUN`) | `@warppact/web` UI + tests (`E06-T01..T02`); live CIP-30 Preprod browser awaits `G7`. |
| `P0-10` | Accounting | `PASS` (direct ADA fallback; Preprod `G5` evidence; x402 path not covered; awaiting human lead confirmation at `G8`) | SQLite/unit accounting and rollback tests pass locally (`E04-T01`, `E07-Q WP-12/16`); live `reconciled_receipt` in `G5-ACCEPTANCE`: settled purchase `2000000`, fee `494061` from the delegate fee input (outside purchase authority), spent `4000000 -> 6000000` of ceiling `10000000`, principal `21000000 -> 19000000`, reserve `5000000`. Live rollback is not covered (see `WP-16`). |
| `P0-11` | Verification | `IN_PROGRESS` | `E07-T01`, `E07-T02`, `E07-D`, `E07-Q` passing locally; `E07-T03` waits for `G7`. |
| `P0-12` | Delivery | `IN_PROGRESS` | `E07-R` release documentation prepared; `G8`/`G9` final replay and SHA selection remain. |

## 4. Security and Accounting Invariant Matrix (`WP-01..WP-16`)

| Invariant | Verification Source | Current Local / Observed Status |
|---|---|---|
| `WP-01 owner_only` | `on-chain` Aiken (`6` tests), `E01`, `E07-Q` | Local validator tests `PASS`. |
| `WP-02 delegate_only` | `on-chain` Aiken (`7` tests), `E01`, `E07-Q` | Local validator tests `PASS`. |
| `WP-03 lifetime_limit` | `on-chain` Aiken (`4` tests), `E01`, `E07-Q` | Local validator tests `PASS`. |
| `WP-04 cap_bounds` | `on-chain` Aiken (`7` tests), `E01`, `E07-Q` | Local validator tests `PASS`. |
| `WP-05 fixed_output` | `on-chain` Aiken (`18` tests), `E01`, `E07-Q` | Local validator tests `PASS`. |
| `WP-06 no_self_grant` | `on-chain` Aiken (`21` tests), `E01`, `E07-Q` | Local validator tests `PASS`. |
| `WP-07 revoked_expired` | `on-chain` Aiken (`12` tests), `E01`, `E07-Q` | Local validator tests `PASS`. |
| `WP-08 offline_gateway_recovery` | `E02-T03`, `E07-Q` | Loopback HTTP + Aiken `v1.1.24` `Close` recovery `PASS` (`recovered=39526411`). Live CIP-30 browser `NOT_RUN` (`G7`). |
| `WP-09 distinct_instances` | `on-chain` Aiken (`11` tests), `E01`, `E07-Q` | Local validator tests `PASS`. |
| `WP-10 value_conservation` | `on-chain` Aiken (`25` tests), `E01`, `E07-Q` | Local validator tests `PASS`. |
| `WP-11 cost_separation` | `E02-T03`, `E07-Q` | Real engine + delegate signer `Pay` delta/fee/collateral/MIN_OUTPUT/COST_LIMIT/SIGN_DENIED/non-ADA collateral `PASS`. |
| `WP-12 ambiguous_restart` | `E04-T01`, `E07-Q` | Real SQLite crash/restart fence + idempotent retry `PASS`. Live Preprod gateway restart + replay (same opId/txId, one transaction) `PASS` in `G5-ACCEPTANCE`. |
| `WP-13 concurrent_limit` | `E04-T01`, `E07-Q` | Real SQLite single-in-flight lock (`BUSY`) `PASS`. Scope: in-process (`E04-T03`) and Yaci (`E04-T02`) only; no live Preprod concurrency race. |
| `WP-14 ledger_policy` | `on-chain` + `off-chain/engine` (`E02-T02`, `E07-Q`) | Tampered fee/signer refusal (`SIGN_DENIED`) + ledger enforcement `PASS`. |
| `WP-15 redacted_mcp` | `E05-T02`, `E07-Q` | Real `createGatewayServer` + MCP SDK + POSIX `stdio-server.js` redaction `PASS`. Live Preprod MCP run in `G6-ACCEPTANCE`: `wallet_sign` rejected as an unknown tool, read-only principal `SCOPE_DENIED` on preview and pay, over-cap preview `POLICY_DENIED`. |
| `WP-16 rollback_receipt` | `E04-T01`, `E07-T02`, `E07-Q` | Fork rollback -> `disputed` receipt + preserved delivery bytes + canonical re-inclusion `PASS`. Scope: in-process and Yaci only; no live Preprod rollback. |

## 5. Independent System Checks (`E07-Q` Increment 2) and `NOT_RUN` Registry

- `verification/E07/E07-Q.test.mjs`: `11` tests executed, `11` passed, `0` failed on Windows (`node --test`); on Ubuntu WSL2 POSIX `/mnt/e`, all 8 new POSIX subtests (including POSIX `openStore` `0700`/`0600` and spawned `off-chain/sdk/dist/stdio-server.js`) + `aiken check` (`193` tests: `189` unit, `4` property) passed (note `engine submit outcomes` uses `verification/E02/fixtures.mjs` which expects native OS `esbuild` from a clean clone install).
- Explicitly recorded `NOT_RUN` checks (never masked or stubbed):
  - `E07-Q:live_gateway_e2e` -> `NOT_RUN` as an E07 check. The live gateway path is covered by the lead-run `G5-ACCEPTANCE` evidence (tx `fc7c7547...`), which E07 records but did not execute.
  - `E07-Q:live_mcp_preprod` -> `NOT_RUN` as an E07 check. The live MCP/SDK path is covered by the lead-run `G6-ACCEPTANCE` evidence (tx `b7983b09...`), which E07 records but did not execute.
  - `E07-Q:live_browser_wallet` -> `NOT_RUN`: `G7` / `E06-T03` authorized (read-only) but not executed; `E07-T03` not started.
