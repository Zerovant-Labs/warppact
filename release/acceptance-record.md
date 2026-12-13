# WarpPact V0.1 Acceptance Record (E07-T03 Final Mandatory-Feature Assessment, Draft for G8)

Reviewed baseline `develop` `15b614c3478c6ee9a43939b6d1fa7a4e444f582d` (PR #84 merge, 13 December 2026). The technical lead approved proceeding toward a disclosed partial release. Full G8 remains blocked, and G9 readiness and exact-head merge approval remain pending.

This record states, for every mandatory feature (`P0-01..P0-12`) and invariant (`WP-01..WP-16`), an exact status, the scope that status covers, and an evidence pointer (ledger record id or test path). Acceptance criteria are the original ones from `planning/02-PRODUCT-SCOPE.md` and `planning/06-SECURITY-AND-INVARIANTS.md`; none were rewritten. **The human lead decides final statuses at `G8`.** Rows marked *(lead confirmation)* are E07 drafts awaiting that decision.

Status vocabulary: `PASS` (criterion met within the stated scope), `PARTIAL` (part of the original criterion demonstrated), `INCOMPLETE` (criterion not met), `IN_PROGRESS` (work open before `G8`/`G9`), `NOT_RUN` (check not executed; never counted as a pass). E07 records lead-run live evidence (`G4`..`G7`) and did not execute it. E07 ran no Preprod operation.

## 1. Status Summary

- **Product identity:** WarpPact (`warppact` repository), an agent-native Cardano programmable smart-account wallet (`on-chain` Aiken Plutus V3 validators, `@warppact/v1`, `@warppact/engine`, `@warppact/commerce`, `@warppact/gateway`, `@warppact/sdk`, `@warppact/web`).
- **Canonical commerce status:** Direct ADA payment confirmed and resource delivered (authorized fallback; not x402). x402 commerce is incomplete (`P0-07`).
- **x402:** in `E03-P` the hosted facilitator `https://x402.preprod.cardanofoundation.org/verify` rejected the script-backed payload (`invalid_exact_cardano_payload_phase1_invalid`, candidate tx `c45adba3e965ae5e4db6923118744d175b6d770c41b9e99efdd00c8c8998c747`). No x402 compliance or settlement is claimed.
- **Live Preprod payments (all direct ADA fallback, `2000000` lovelace each, same merchant `addr_test1vpdxugvjyzy20mlg5tegcv4afj47ht5esyaehuwm4nfaq5q4n47xz`):**
  - `G4` (`PR #67`): operator-run fallback `fab232421f6713d7a461dfa2831dd7798cc49c69800d90e1406915978ba86739`, `deliverDirect` `delivered=true`, depth `173`, `resourceHash` `b23db44991c8e29a4972bb5fa2565de57ac144df4d8334e08a5ed783bdab6c59`.
  - `G5` (`G5-ACCEPTANCE`): gateway-routed `fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314`, Koios depth `7` at review, fee `494061` from the delegate fee input; ambiguous submit resolved without resubmitting; restart + idempotent replay returned the same opId/txId.
  - `G6` (`G6-ACCEPTANCE`): E05 MCP/SDK-requested `b7983b098be67eae61993e767c9738e424908013410251d48e5b09ed18731ec6`, Koios depth `4` at check; spent `8000000` of ceiling `10000000`, remaining authority `2000000`; repeated `wallet_pay` returned the same opId/txId, exactly one payment.
- **`G7` verdict (`G7-ACCEPTANCE`):** read-only live console verification passed; live receipt rendering, revoke and recovery `NOT_RUN` (receipt `NOT_SHOWN_BY_CONSOLE`); `P0-09` `PARTIAL`; `P0-07` `INCOMPLETE`; no payment or owner wallet mutation in `G7`. The console mounts with `receipts:null` (`off-chain/web/src/main.ts`) by design; receipt evidence is the `G6` SDK/MCP receipt.
- **Scope boundaries kept:** `WP-13` and `WP-16` keep in-process (`E04-T03`) and Yaci (`E04-T02`) scope only; no live Preprod rollback or concurrency race. Owner lifecycle evidence from `G2`..`G5` keeps its original environment and scope.

## 2. Gate Ledger Snapshot

| Gate / Milestone | Status | Merge / Reference | Summary |
|---|---|---|---|
| `G0` | `PASSED` | `17559462a85b7fcbdba5f9c8489b6e06626edd64` | Initial `cardano-init` `0.6.1` scaffold commit on `main`. |
| `F0` (`LEAD-FOUNDATION`) | `PASSED` | PR #1 (`7ede487`) | Shared V1 schemas/fixtures (`fff1844d...`), workspace skeleton, pinned locks. |
| `CI0` (`E07-T01`) | `PASSED` | `develop` | GitHub Actions `classify`, `fast`, `strict`, `ci-required`, ownership/import/artifact gates. |
| `E01-T01..T03` / `G1` | `PASSED` | `develop` | Aiken `v1.1.24` Plutus V3 `account.account` blueprint (`ed71b822a6778832aaa1dbe95a6d38e5b43389b22aa72ad796065201b199baae`), `contracts-library` `v0.2.0`. |
| `E07-T02` | `PASSED` | PR #41 | Independent system verification harness, forkable rollback fixture, deploy preflight. |
| `E07-D` | `PASSED` | PR #46 (`b450fa6`) | Live Preprod script reference `a1b7dc91f159a82a0f181e454b9317ed2e4f51ed1a73e99b4ffd1642678e2580#0` + account creation `cdc2593f8fc5ed8c9dc71cc0ad1db09b8c96ac32ad4c5f91d1fdabc163e40245` in `release/preprod/manifest-v1.json`. |
| `E02-T01..T03` / `G2` | `PASSED` | PR #64 (`52b9008`) | Engine construction, delegate signer quarantine, devnet + Preprod refusal guards. |
| `G3` (`E04-T01`, `E05-T01..T02`, `E06-T01..T02`) | `PASSED` | `develop` (`e8b1626`, `448082f`, ...) | Gateway SQLite FSM, TypeScript SDK & stdio MCP server, web console fixtures. |
| `E03-T03` / `E03-P` (`G4`) | `PASSED` (direct ADA fallback only; `x402 INCOMPLETE`) | PR #65 (`c1300db`), PR #67 (`b597044`) | Hosted x402 `/verify` `FAIL`; Preprod direct ADA fallback `fab23242...` confirmed and authorized operator-run `deliverDirect` at `a61eaa4` verified `delivered=true`, `depth=173`, `resourceHash` `b23db44991c8e29a4972bb5fa2565de57ac144df4d8334e08a5ed783bdab6c59`. |
| `E07-Q` (increments 1-2) | `PASSED` (local checks only) | PR #68 (`fae46a3`) | Independent system checks (`11 pass, 0 fail` local); 3 live integration checks explicitly `NOT_RUN`. |
| `G5` (`E04-T02`, `E04-T03`) | `PASSED` (direct ADA fallback only; `x402 INCOMPLETE`) | ledger `G5-ACCEPTANCE` (lead, `2026-12-12T16:13Z`), pinned runtime `1ea5aa6` | Gateway-routed Pay `fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314`, `confirmed`/`delivered`, `resourceHashMatches=true`, Koios depth `7`; restart + idempotent replay with the same opId/txId and no second transaction. `WP-13`/`WP-16` in-process and Yaci scope only. |
| `G6` (`E05-T03`) | `PASSED` (direct ADA fallback only; `x402 INCOMPLETE`) | ledger `G6-ACCEPTANCE` (PR #80 `2a7ad37`, `2026-12-12T16:54Z`; PR #81 `84036b4`) | E05 MCP/SDK Pay `b7983b098be67eae61993e767c9738e424908013410251d48e5b09ed18731ec6`, `confirmed`/`delivered`, Koios depth `4`; spent `8000000`, remaining authority `2000000`; repeated `wallet_pay` returned the same opId/txId, exactly one payment. `WP-13`/`WP-16` scope unchanged. |
| `G7` (`E06-T03`) | `PASSED` (only within `AUTH-G7-READONLY-CONSOLE`) | ledger `G7-ACCEPTANCE` (PR #82 `731d3f8`, `2026-12-12T17:31Z`); E06 option A suite PR #78 (`c1f86a2`) | Read-only live console plus one pairing: Preprod badge, no fixture badge, `G6` operation shown `Confirmed`/`Delivered`; run 2 `3 pass, 0 fail`. Receipt route shows `Receipt unavailable` (`NOT_SHOWN_BY_CONSOLE` by design). No payment, no owner mutation; live revoke and recover `NOT_RUN`. Not acceptance of the full `E06-T03` owner lifecycle. |
| `E07-T03` | `IN_PROGRESS` | `verification/E07/E07-T03.test.mjs` | Integrated audit and recovery checks passed on historical checkout SHAs in section 8. Independent verification on the effective candidate and final disposition are pending. |
| `E07-R` / `G8` | `BLOCKED` | `verification/E07/E07-R.test.mjs`, `release/fresh-clone-verify.sh`, and sections 6 and 8 | Exact baseline CI passed. Independent candidate replay, both dependency advisory reviews and runtime disposition, and technical-lead approval remain pending. Original full G8 criteria remain open. |

## 3. Mandatory Features (`P0-01..P0-12`)

Environment values: `Preprod live`, `Yaci devnet`, `unit/in-process`, `not demonstrated`.

| ID | Capability | Status | Environment | Scope | Evidence | Limitations |
|---|---|---|---|---|---|---|
| `P0-01` | Scaffold and `contracts-library` | `PASS` | `unit/in-process` | `cardano-init` `0.6.1` first commit; `contracts-library-aiken` `v0.2.0` composed in the account validator; `@contracts-library/meshjs` `0.2.0`. | ledger `G0`, `G1`; `on-chain/aiken.toml`; `verification/E01/E01-T01.test.mjs` | Upstream library is composed, not audited. |
| `P0-02` | Owner-controlled smart accounts | `PASS` *(lead confirmation)* | `Preprod live` (create); `Yaci devnet`; `unit/in-process` | Create on Preprod (`cdc2593f...`). Two independent identities, fund, inspect, withdraw, close and exact owner payouts on Yaci (`G2` lead run `20/20`) and in-process. | `release/preprod/manifest-v1.json` (`E07-D`); ledger `G2`; `verification/E07/E07-D.test.mjs`; `verification/E02/E02-T03.test.mjs` (`account_lifecycle`) | Live Preprod fund, withdraw, close and recovery `NOT_RUN`. |
| `P0-03` | Restricted delegate | `PASS` | `Preprod live`; `Yaci devnet`; `unit/in-process` | Ceiling, per-payment cap, merchant, asset and expiry enforced by the validator; live spends stayed within cap and ceiling (`G5`, `G6`). | `verification/E01/E01-T02.test.mjs`; `verification/E02/E02-T03.test.mjs`; ledger `G5-ACCEPTANCE`, `G6-ACCEPTANCE` | Over-ceiling and wrong-merchant refusals are shown in validator and devnet tests, not attempted live. |
| `P0-04` | Policy lifecycle | `PASS` *(lead confirmation)* | `Preprod live` (`Set`); `Yaci devnet`; `unit/in-process` | `Set`/`Revoke`, non-resetting `spent`, revoked requests refused on Yaci; Preprod `Set` confirmed (`E02-P` A5). | `verification/E01/E01-T02.test.mjs`; `verification/E02/E02-T03.test.mjs` (`real_operations`); `verification/E02/E02-P.test.mjs`; ledger `G2` | Live Preprod revoke and confirmed-revocation display `NOT_RUN`. |
| `P0-05` | Wallet engine | `PASS` | `Preprod live`; `Yaci devnet`; `unit/in-process` | Exact-integer construction, preview equals signed body, signing adapter, submit/status; live construction exercised by `G5` and `G6`. | ledger `G2`; `verification/E02/E02-T01.test.mjs`, `E02-T02.test.mjs`, `E02-T03.test.mjs`; `verification/E07/E07-Q.test.mjs` | Preprod half of `G2` not rerun under `G2` (ledger `G2` limits). |
| `P0-06` | Agent gateway | `PASS` *(lead confirmation)* | `Preprod live`; `Yaci devnet`; `unit/in-process` | Direct ADA fallback; Preprod `G5` evidence; `/health` slow-provider timeout resolved (`PR #77` `e3bff4d`); x402 path not covered. | ledger `G3`, `G5-ACCEPTANCE`; [PR #77](https://github.com/Zerovant-Labs/warppact/pull/77); `verification/E04/E04-T01.test.mjs`, `E04-T02.test.mjs`, `E04-T03.test.mjs` | x402 route not exercised. Patched Preprod readiness replay `NOT_RUN`. |
| `P0-07` | Commerce | `INCOMPLETE` | `Preprod live` (fallback only) | x402 not achieved (hosted `/verify` rejection). Direct ADA fallback with merchant delivery demonstrated (`G4`, `G5`, `G6`); it does not satisfy the x402 criterion. | ledger `G4`, `G5-ACCEPTANCE`; `verification/E03/E03-P.test.mjs`, `E03-T03.test.mjs` | No x402 compliance, verification or settlement claim. |
| `P0-08` | Developer integration | `PASS` *(lead confirmation)* | `Preprod live`; `unit/in-process` | Direct ADA fallback; Preprod `G6` evidence; x402 path not covered. Real MCP stdio client over the SDK; runner `2 pass, 0 fail`. | ledger `G6-ACCEPTANCE`; `verification/E05/E05-T02.test.mjs`, `E05-T03.test.mjs`, `E05-T03-transcript.md` | x402 purchase tool path not exercised; remote MCP transport not offered. |
| `P0-09` | Web wallet | `PARTIAL` | `Preprod live` (read-only); `unit/in-process` | Read-only live console verification passed (`G7`). Polished UI, CIP-30 multiwallet switching (`multiwallet_switcher`), budget meters, and multi-vault/demo-agent E2E (`multi_vault_demo_agents_e2e`, `PR #83` `8ced889`) verified locally with Aiken & Playwright. | ledger `G7-ACCEPTANCE`; `PR #83`; `verification/E06/E06-T01.test.mjs`, `E06-T02.test.mjs`, `E06-T02-gateway.test.mjs`, `E06-T03.test.mjs`; `verification/E07/E07-T02.test.mjs` | Live Preprod receipt rendering, revoke and recovery `NOT_RUN` (receipt `NOT_SHOWN_BY_CONSOLE`). Partial against the original full owner lifecycle. |
| `P0-10` | Accounting | `PASS` *(lead confirmation)* | `Preprod live`; `Yaci devnet`; `unit/in-process` | Direct ADA fallback; Preprod `G5` (`reconciled_receipt`: purchase `2000000`, fee `494061` outside purchase authority, spent `4000000 -> 6000000`) and `G6` (spent `6000000 -> 8000000`); x402 path not covered. | ledger `G5-ACCEPTANCE`, `G6-ACCEPTANCE`; `verification/E04/E04-T01.test.mjs`, `E04-T02.test.mjs` | Live rollback reconciliation not demonstrated (`WP-16`). |
| `P0-11` | Verification | `IN_PROGRESS` | `Preprod live`; `Yaci devnet`; `unit/in-process` | Validator, unit, contract, devnet E2E, MCP client, UI, Preprod smoke, `E07-T03` (`system_acceptance`, `no_fixture_boundary`, `integrated_acceptance_and_recovery`), and `E07-R` (`release_replay`). Exact baseline CI passed. Section 8 records historical fresh-clone results and the outstanding independent replay. | `.github/workflows/verify.yml`; `verification/E07/E07-T01.test.mjs`, `E07-T02.test.mjs`, `E07-D.test.mjs`, `E07-Q.test.mjs`, `E07-T03.test.mjs`, `E07-R.test.mjs`; `release/fresh-clone-verify.sh` | Strict CI scaffold faucet flake (`FU-CI-YACI-FAUCET`, section 6); independent candidate replay, advisory reviews and lead disposition pending. |
| `P0-12` | Delivery | `IN_PROGRESS` | `not demonstrated` | Manifest, `.env.example`, licenses and limitations documented. | `release/preprod/manifest-v1.json`; `release/submission-checklist.md`; `release/README.md` | `G8` approval, release SHA and `G9` submission open. |

## 4. Security and Accounting Invariants (`WP-01..WP-16`)

| Invariant | Status | Environment | Scope | Evidence | Limitations |
|---|---|---|---|---|---|
| `WP-01 owner_only` | `PASS` | `unit/in-process` | Validator (`6` tests) on full V3 script contexts. | `verification/E01/E01-T02.test.mjs` | Non-owner refusal not attempted on devnet or Preprod; a compromised owner key is outside delegate restrictions. |
| `WP-02 delegate_only` | `PASS` | `Preprod live`; `Yaci devnet`; `unit/in-process` | Validator (`7` tests); delegate-signed live Pays (`G5`, `G6`). | `verification/E01/E01-T02.test.mjs`; ledger `G5-ACCEPTANCE`, `G6-ACCEPTANCE` | A compromised delegate can spend its remaining granted authority. |
| `WP-03 lifetime_limit` | `PASS` | `Preprod live`; `unit/in-process` | Validator (`4` tests); live spent `8000000` of ceiling `10000000` after `G6`. | `verification/E01/E01-T02.test.mjs`; ledger `G6-ACCEPTANCE` | Over-ceiling refusal not attempted live. |
| `WP-04 cap_bounds` | `PASS` | `Preprod live`; `unit/in-process` | Validator (`7` tests); live over-cap preview `POLICY_DENIED` (`G6`). | `verification/E01/E01-T02.test.mjs`; ledger `G6-ACCEPTANCE` | Live check is the off-chain preview refusal; on-chain over-cap refusal is local only. |
| `WP-05 fixed_output` | `PASS` | `Preprod live`; `unit/in-process` | Validator (`18` tests); fake-output rejection; live payments to the one approved merchant, no tokens. | `verification/E01/E01-T02.test.mjs`; `verification/E07/E07-Q.test.mjs`; ledger `G5-ACCEPTANCE` | Wrong-destination refusal not attempted live. |
| `WP-06 no_self_grant` | `PASS` | `unit/in-process` | Validator (`21` tests). | `verification/E01/E01-T02.test.mjs` | Not attempted on a public chain. |
| `WP-07 revoked_expired` | `PASS` *(lead confirmation)* | `Yaci devnet`; `unit/in-process` | Validator (`12` tests); revoked requests refused on Yaci. | `verification/E01/E01-T02.test.mjs`; `verification/E02/E02-T03.test.mjs` | Live Preprod revoke and expiry `NOT_RUN`. |
| `WP-08 offline_gateway_recovery` | `PASS` *(lead confirmation)* | `Yaci devnet`; `unit/in-process` | Standalone owner service with no gateway or delegate returns the full value (Yaci and in-process); separated-process browser recovery on a synthetic chain. | `verification/E02/E02-T03.test.mjs` (`offline_gateway_recovery`); `verification/E07/E07-Q.test.mjs`; `verification/E07/E07-T02.test.mjs` | Live Preprod recovery `NOT_RUN`. Lost owner keys cannot be recovered. |
| `WP-09 distinct_instances` | `PASS` | `Yaci devnet`; `unit/in-process` | Validator (`11` tests); two independent identities on Yaci. | `verification/E01/E01-T01.test.mjs`, `E01-T02.test.mjs`; `verification/E02/E02-T03.test.mjs` | One live Preprod account only. |
| `WP-10 value_conservation` | `PASS` | `Preprod live`; `Yaci devnet`; `unit/in-process` | Validator (`25` tests); exact owner payouts on Yaci; live state deltas match (`G5`, `G6`). | `verification/E01/E01-T02.test.mjs`; `verification/E02/E02-T03.test.mjs`; ledger `G5-ACCEPTANCE`, `G6-ACCEPTANCE` | None beyond scope. |
| `WP-11 cost_separation` | `PASS` | `Preprod live`; `Yaci devnet`; `unit/in-process` | Fee/collateral/min-output separation; live fee `494061` from the delegate fee input outside purchase authority, collateral untouched. | `verification/E02/E02-T03.test.mjs` (`cost_separation`); `verification/E07/E07-Q.test.mjs`; ledger `G5-ACCEPTANCE` | Further live Pays need a fee-input rotation and new authorization. |
| `WP-12 ambiguous_restart` | `PASS` | `Preprod live`; `Yaci devnet`; `unit/in-process` | Crash/restart fence; live `reconciliation_required` resolved without resubmit and restart replay with same opId/txId (`G5`); repeated `wallet_pay` same opId/txId (`G6`). | `verification/E04/E04-T01.test.mjs`, `E04-T02.test.mjs`; ledger `G5-ACCEPTANCE`, `G6-ACCEPTANCE` | None beyond scope. |
| `WP-13 concurrent_limit` | `PASS` (in-process and Yaci scope only) | `Yaci devnet`; `unit/in-process` | Single-in-flight lock (`BUSY`). | `verification/E04/E04-T02.test.mjs`, `E04-T03.test.mjs`; `verification/E07/E07-Q.test.mjs` | No live Preprod concurrency race. |
| `WP-14 ledger_policy` | `PASS` | `Preprod live`; `unit/in-process` | Tampered fee/signer refusal (`SIGN_DENIED`), validator enforcement, `G1` artifact check; live Pays accepted only through the validator. | `verification/E01/E01-T03.test.mjs`; `verification/E02/E02-T02.test.mjs`; `verification/E07/E07-Q.test.mjs` | None beyond scope. |
| `WP-15 redacted_mcp` | `PASS` | `Preprod live`; `unit/in-process` | Local redaction tests; live `G6`: `wallet_sign` rejected as unknown tool, read-only principal `SCOPE_DENIED`, secret scans clean. | `verification/E05/E05-T02.test.mjs`; `verification/E07/E07-Q.test.mjs`; ledger `G6-ACCEPTANCE` | Local stdio MCP only; operator-local logs scanned, not published. |
| `WP-16 rollback_receipt` | `PASS` (in-process and Yaci scope only) | `Yaci devnet`; `unit/in-process` | Fork rollback -> `disputed` receipt, preserved delivery bytes, canonical re-inclusion; payment and delivery status kept distinct live. | `verification/E04/E04-T02.test.mjs`, `E04-T03.test.mjs`; `verification/E07/E07-T02.test.mjs` | No live Preprod rollback. |

## 5. Explicit Limitations

1. **x402 is not implemented end to end (`P0-07` `INCOMPLETE`).** All live payments use the authorized direct ADA fallback. No x402 compliance, verification or settlement claim is made.
2. **Web wallet owner lifecycle is `PARTIAL` (`P0-09`).** Live Preprod console evidence is read-only plus one pairing. Live revoke, live recover and console receipt display were not demonstrated; the console never holds an agent credential, so it does not show receipts.
3. **No live Preprod revoke, withdraw or recovery.** Owner lifecycle evidence for these is validator, devnet and local (`G2`..`G5` scope).
4. **`WP-13` and `WP-16` are in-process and Yaci only.** No live Preprod concurrency race or chain rollback was run.
5. **Remaining delegated authority is `2000000` lovelace** after `G6`; any further live payment needs a new fee-input rotation, signer restart and a separate technical-lead authorization.
6. **Live evidence files are operator-local** (host H1, outside Git), referenced by SHA-256 in the ledger records; they are not in the repository.
7. **Provider window:** Preprod access uses Blockfrost only (`DEC-PROVIDER-FINAL`); Blockfrost announced Preprod shutdown on `30 December 2026`.
8. **Testnet prototype only:** not audited, no mainnet use, no production custody.

## 6. Release CI Assessment (`FU-CI-YACI-FAUCET`)

On 13 December the coordinator verified the exact `develop` baseline `15b614c3478c6ee9a43939b6d1fa7a4e444f582d` using the GitHub Actions API. Run `49017663358`, attempt `2`, completed with `classify`, `fast`, `strict` and `ci-required` all `SUCCESS`. The consecutive strict build and Yaci devnet acceptance step executed and passed. [GitHub Actions attempt 2](https://github.com/Zerovant-Labs/warppact/actions/runs/49017663358/attempts/2)

- **Signature:** the `strict` job fails inside the scaffold devnet test `src/contract.integration.test.ts` (`GiftCard + Settings on a Yaci devnet`) with the Yaci faucet returning HTTP `500` `"Topup failed"`, or with `timed out waiting for the devnet node and indexer` / `Devnet did not become ready`. Both are devnet-infrastructure preconditions, not assertions against WarpPact code; team tests earlier in the same step had passed.
- **Observed (`12 December 2026`, GitHub Actions `verify.yml`):** runs `48954734332` (attempt 1), `48992452451`, `48997200064`, `48999795859` (attempt 1), `48999998405` (PR #79, docs-only commit `586b9c6`), `49000758314`, `49002806677` (attempt 1). Every rerun or next push on these branches passed. The docs-only failure on #79 supports the infrastructure classification.
- **Not this signature:** run `48978312432` (`fast`, `1475c44`) failed in `verification/E07/E07-T02.test.mjs` `first_account_and_recovery_browser_journey` with a `TimeoutError`; that was a team-code timing defect fixed by `5811e36` and must not be rerun away under this follow-up.
- **Release CI story (recommended for `G8`):**
  1. Keep `strict` and `ci-required` mandatory; do not disable, skip or weaken the scaffold devnet test.
  2. Rerun failed jobs only when the log matches the signature above; any other strict failure blocks.
  3. `G8` evidence is a fully green `ci-required` on the exact release SHA, recording run id and attempt number for any signature rerun, plus a fresh-clone local `CARDANO_INIT_REQUIRE_DEVNET=1 just test` on that SHA.
  4. A faucet retry inside the scaffold test is a lead-owned change (scaffold path) and is not recommended before the freeze; record it as post-release work.
- **Residual risk:** a faucet outage near the deadline could delay a green run on the final SHA. Mitigation: select the release candidate early enough for at least two strict attempts inside the `H76` buffer.

## 7. Independent System Checks (`E07-Q`) and `NOT_RUN` Registry

- `verification/E07/E07-Q.test.mjs`: `11` tests, `11` passed locally; POSIX subtests and `aiken check` (`193` tests: `189` unit, `4` property) passed on Linux.
- `NOT_RUN` (never masked or stubbed):
  - `E07-Q:live_gateway_e2e`: not run as an E07 check; live gateway path covered by lead-run `G5-ACCEPTANCE`.
  - `E07-Q:live_mcp_preprod`: not run as an E07 check; live MCP/SDK path covered by lead-run `G6-ACCEPTANCE`.
  - `E07-Q:live_browser_wallet`: read-only live console covered by `G7-ACCEPTANCE`; live CIP-30 owner mutation, revoke and recover `NOT_RUN`.

The `E07-T03` integrated audit (`verification/E07/E07-T03.test.mjs`) and `E07-R` release suite (`verification/E07/E07-R.test.mjs`) ran in the earlier clean-clone verification recorded in section 8.

## 8. Independent Verification and Historical Fresh-Clone Results

### Candidate and final-main checks

- Independent public clone of the effective candidate, pinned toolchain, `npm ci`, `just build` followed by `CARDANO_INIT_REQUIRE_DEVNET=1 just test`, E07-T03 and E07-R suites, ownership and artifact checks, gitleaks, import checks, clean tree and Yaci teardown. Record exact SHA, exit codes, scope, counts and log digests.
- Full and production-only npm dependency advisory reviews on the effective candidate. Record the exact lock, audit output and exit codes, plus renewed gateway runtime reachability and disposition of residual findings.
- Verify the deployment and evidence against the manifest and blueprint. Reproduce documented frontend startup with an externally supplied Preprod provider key in read-only mode. The live limits in sections 5 and 7 apply.
- Candidate changes require new exact-SHA CI and independent verification. [D11](../planning/10-TEST-AND-ACCEPTANCE.md#test-tiers-and-evidence-reuse-d11) permits prior Strict evidence only with identical trees, the same pinned toolchain and stable external inputs. The approved final `main` merge SHA requires its own [SETUP §5](../SETUP.md#5-release-from-the-verified-sha) replay for G9.

### Historical successful replays

Executed on Linux WSL2 Ubuntu clean clone of `e539f5226791ace3c9baf56ba937e105e60e17a4` (synced onto `origin/develop` `731d3f8`, with `node v22.22.0`, `npm 10.9.4`, `just 1.46.0`, `aiken v1.1.24+bacbeb3`, `gitleaks 8.24.3`, `Yaci DevKit 0.12.0`, Playwright Chromium `145` rev `1208`):

- `gitleaks git --no-banner --redact .`: `359` commits scanned (`3.80 MB`), exit `0`, zero leaks.
- `node tools/ownership/check.mjs --inventory`, `artifacts.mjs --check`, `imports.mjs`: `269` owned paths, `30` artifact hashes (`8d9a903af2d294cae9b24f4cd0a89c49243ab214fde24f7f62c2893b7697e476`), `59` source files accepted, exit `0`.
- `npm ci --ignore-scripts` + `just build`: `335` packages installed, `7` Aiken validators built (`0` errors, `0` warnings), all off-chain TypeScript packages compiled, exit `0`.
- `just test-on-chain`: `193/193 passed` (`189` unit, `4` property), exit `0`.
- `just test-foundation`: `19/19 passed` (`0` failed, `0` skipped), exit `0`.
- `just test-off-chain` (non-devnet): `19 passed | 1 skipped (20)` (scaffold `contract.integration.test.ts` skipped without devnet) + `68/68 passed` (`off-chain/*/tests/*.test.mjs`, `0` failed, `0` skipped), exit `0`.
- `node --test verification/E07/{E07-T01,E07-T02,E07-D,E07-Q,E07-T03,E07-R}.test.mjs`: `41/41 passed` (`0` failed, `0` skipped, including Linux Playwright Chromium & POSIX stdio MCP), exit `0`.
- `CARDANO_INIT_REQUIRE_DEVNET=1 just test` (strict ephemeral Yaci DevKit `0.12.0`): `193/193` Aiken + `19/19` foundation + `20/20 passed` Vitest (`GiftCard + Settings on a Yaci devnet` `75810ms`, `0` skipped, zero faucet flake) + `68/68 passed` workspace tests + devnet smoke passed + clean `yaci-cli` teardown (`git status --porcelain` clean), exit `0`.
- Note: `develop` `35a5c226382b6e6a9db6e0d7dba8819e8b748249` also passed both GitHub `push` CI (`run 49011268706`) and public GitHub clean-clone WSL2 `Yaci DevKit 0.12.0` replay (`20/20` Vitest, `68/68` workspace, `41/41` `E07`). These historical results precede the final gateway, console and release bootstrap changes. The candidate replay and the separate final-main replay are outstanding.
