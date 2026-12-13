# WarpPact integration ledger • WP-PLAN-R2

This is the live execution ledger; imported planning status reflects its pre-execution snapshot. The technical lead approved freeze/V1 scope in the user execution session (reply “i approve”). Foundation writer Codex is assigned H1 foundation/f0 with scoped commit/push and PR authorization. The human technical lead retains merge/release authority. No feature executor is launched.

Approved planning source was read-only /Users/integral0830/projects/warp-pact: 33-document bundle SHA-256 2c0c5d20782cd69f7209be88267e94fd3095275dcf6d8d26181be41de0af447b; core e345f3f66a8fce37927f8f6c62d557c75b4ed81ccdf40b31aff99d9a71707b3e. Source and imported file fingerprints are retained in planning/decisions/F0-provenance.json. Generated scaffold instructions were archived byte-for-byte. Root master Markdown trailing spaces were normalized; execution context and freeze provenance were added, and plan 05 Create parameter field was materialized.

Origin https://github.com/Zerovant-Labs/warppact.git, public from 2026-12-10T12:11:06Z. Only root scaffold preceded foundation. At entry main and develop both equalled 17559462a85b7fcbdba5f9c8489b6e06626edd64. G0 technical evidence is verified; human eligibility/registrations/organizer guidance and kickoff receipt are lead-held external evidence, not independently adjudicated here.

F0 is PASSED: PR #1 merged as F0_SHA 7ede4872c89e1e12b5603587e29e62d782718950, verified on that exact commit and accepted by the technical lead. CI0 and G1–G9 are NOT_STARTED, waiting for their producers in plan 07. The seven feature origins were created at exactly F0_SHA and are recorded, PASSED, in the BRANCH-ORIGINS entry below. The technical lead has authorized each executor to commit, push and open pull requests from its assigned branch only. No executor has been launched.

Current event provider decision: **DEC-PROVIDER-FINAL** supersedes DEC-PROVIDER-DEMETER. Keep the legacy Blockfrost Preprod endpoint and existing private credentials through deployment, integration, G8, submission and judging. Demeter is deferred; no migration, dual-provider, failover or dependency changes are authorized. See the appended decision and [deployment guidance](12-DEPLOYMENT-AND-SUBMISSION.md).

## Recorded gate entries

```json
{
  "id": "G0",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "host": "H1",
  "branch": "main",
  "baseSha": null,
  "headSha": "17559462a85b7fcbdba5f9c8489b6e06626edd64",
  "prNumber": null,
  "state": "PASSED",
  "mergedSha": null,
  "artifactVersion": "cardano-init 0.6.1 / d2f47310b528a7e3818a5527cd1198009b8ad359",
  "sha256": null,
  "evidencePath": "planning/evidence/F0-checkpoint-1.md",
  "tests": "Lead-attested G0 build/strict pass; origin and toolchain independently checked; aligned strict rerun passed. Human eligibility/kickoff receipts remain with lead.",
  "consumers": [
    "LEAD-FOUNDATION"
  ],
  "deadlineUTC": "2026-12-10T13:00:00Z",
  "nextAction": "Preserve scaffold ancestry and private entrant/form evidence."
}
```

```json
{
  "id": "LEAD-FOUNDATION",
  "gate": "F0",
  "revision": "WP-PLAN-R2",
  "owner": "Codex foundation writer assigned by technical lead; accepted by technical lead",
  "host": "H1",
  "branch": "foundation/f0",
  "baseSha": "17559462a85b7fcbdba5f9c8489b6e06626edd64",
  "headSha": "f60325bb7e3e5316c652ca7f1cfffb621d041b8d",
  "prNumber": 1,
  "state": "PASSED",
  "mergedSha": "7ede4872c89e1e12b5603587e29e62d782718950",
  "mergedAtUTC": "2026-12-10T13:36:22Z",
  "artifactVersion": "V1 1.0.0",
  "sha256": "fff1844d1c17c7554490e4b8b0568e28d686d804db8426561b91e57d763ba1d9",
  "artifactSha256": {
    "package-lock.json": "ead669a77b153ec525c14b599aeb0c36aea4a8e538bb22d7d07ea20611cef7bf",
    "on-chain/aiken.lock": "8913d28251013ccbd2c62bfcfafd47ed53647135e23151b368971f72891ab05b",
    "shared/v1/manifest-v1.json": "fff1844d1c17c7554490e4b8b0568e28d686d804db8426561b91e57d763ba1d9",
    "shared/v1/fixtures/abi-v1.json": "ca7c590adb5d2967622dbd60ac6c7222bf3838daff2a5f6a204035e17b5a60e0",
    "shared/v1/fixtures/cases-v1.json": "37c5a774265841d3c3b2176c7c451c8d647960bf1baa13864c9754a8d6d063e9"
  },
  "evidencePath": "planning/integration-ledger.md",
  "tests": "Independent verification, fresh GitHub clone detached at mergedSha, empty npm cache, Node 22.22.0/npm 10.9.4, 2026-12-10T16:50:34Z–16:57:58Z: npm ci, contract tests 11/11, just build, CARDANO_INIT_REQUIRE_DEVNET=1 just test (7 Aiken checks, 15 foundation tests, devnet smoke, off-chain 10/10 live with 0 skipped), git diff --exit-code and clean status all exit 0. Operator-local log SHA-256 f8480c1dbab6d8cb1e3fcdb302efbbe09eddb8fcc3acb0fa5039b26bb7ff99ee. Also verified: single root G0; merge parents are G0 and headSha with identical trees; five artifact digests equal PR #1; 30 manifest entries; 33 imported-file hashes; scaffold instructions byte-identical; 442 lock records; 122-path ownership diff; gitleaks history clean. Human eligibility, registration and kickoff receipts remain lead-held and were not adjudicated.",
  "review": "PR #1 has no recorded GitHub review or status check. Technical lead accepted F0 in the 2026-12-10 verification session.",
  "dependencyAudit": "OPEN: npm audit 2 critical, 7 high, 9 moderate (18 packages), reproduced 2026-12-10. No version changed and nothing forced. Lead accepted the F0-state disposition in planning/decisions/F0-dependencies.md. No product source imports x402, MCP, undici or hono. That disposition does not name esbuild (used for bundling only, no dev server) or @hono/node-server (MCP SDK HTTP dependency). Conditions: E03 must bound remote payment terms before x402/zod parses them, or obtain a lead-reviewed upgrade; E03, E05, E07 and release must recheck before live use.",
  "ci0": "NOT_STARTED (producer E07-T01); local strict gate applies.",
  "consumers": [
    "E01",
    "E02",
    "E03",
    "E04",
    "E05",
    "E06",
    "E07"
  ],
  "deadlineUTC": "2026-12-10T17:00:00Z",
  "nextAction": "Recorded in develop by PR #2 (78f736eb4a5aaf941968de0343807b9bb0839abf); seven refs created, receipts merged by PR #3 and writer permissions authorized. See BRANCH-ORIGINS."
}
```

```json
{
  "id": "BRANCH-ORIGINS",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "host": "H1",
  "origin": "https://github.com/Zerovant-Labs/warppact.git",
  "foundationPr": 1,
  "F0_SHA": "7ede4872c89e1e12b5603587e29e62d782718950",
  "createdUTC": "2026-12-10T17:16:30Z",
  "state": "PASSED",
  "branches": [
    {
      "executor": "E01",
      "host": "H1",
      "branch": "feat/e01-smart-accounts",
      "initialTip": "7ede4872c89e1e12b5603587e29e62d782718950",
      "pushAuthorization": "AUTHORIZED_BY_LEAD"
    },
    {
      "executor": "E02",
      "host": "H1",
      "branch": "feat/e02-wallet-engine",
      "initialTip": "7ede4872c89e1e12b5603587e29e62d782718950",
      "pushAuthorization": "AUTHORIZED_BY_LEAD"
    },
    {
      "executor": "E03",
      "host": "H2",
      "branch": "feat/e03-x402-commerce",
      "initialTip": "7ede4872c89e1e12b5603587e29e62d782718950",
      "pushAuthorization": "AUTHORIZED_BY_LEAD"
    },
    {
      "executor": "E04",
      "host": "H2",
      "branch": "feat/e04-agent-gateway",
      "initialTip": "7ede4872c89e1e12b5603587e29e62d782718950",
      "pushAuthorization": "AUTHORIZED_BY_LEAD"
    },
    {
      "executor": "E05",
      "host": "H2",
      "branch": "feat/e05-sdk-mcp",
      "initialTip": "7ede4872c89e1e12b5603587e29e62d782718950",
      "pushAuthorization": "AUTHORIZED_BY_LEAD"
    },
    {
      "executor": "E06",
      "host": "H3",
      "branch": "feat/e06-web-wallet",
      "initialTip": "7ede4872c89e1e12b5603587e29e62d782718950",
      "pushAuthorization": "AUTHORIZED_BY_LEAD"
    },
    {
      "executor": "E07",
      "host": "H3",
      "branch": "feat/e07-verification-release",
      "initialTip": "7ede4872c89e1e12b5603587e29e62d782718950",
      "pushAuthorization": "AUTHORIZED_BY_LEAD"
    }
  ],
  "tests": "All seven refs were absent, created in one atomic push, and each first remote tip re-read and equal to F0_SHA. Artifact hashes are in the LEAD-FOUNDATION entry.",
  "exception": "PR #2 (head 590db7984347a555b6e8ee08d289c466b2710747) could not be merged through GitHub: the CLI, REST and web merge all failed with server errors. The technical lead authorized a one-time direct push. Merge commit 78f736eb4a5aaf941968de0343807b9bb0839abf was built with --no-ff, parents F0_SHA and that head, tree identical to the strict-gate-verified head, pushed without force at about 2026-12-10T17:16Z.",
  "ci0": "NOT_STARTED (producer E07-T01)",
  "executorsLaunched": false,
  "nextAction": "Lead launches executors per SETUP section 3 on each host; set executorsLaunched only once writers are actually launched.",
  "prNumber": 3,
  "headSha": "3fd5dc5ca57e1bf8f12e71419cb67abc71801c57",
  "mergedSha": "adeaefbe7fead0d78e68523df0819029e7308557",
  "mergedAtUTC": "2026-12-10T17:25:20Z",
  "mergeEvidence": "PR #3 merged by integral-830 on lead authorization; merge parents 78f736eb4a5aaf941968de0343807b9bb0839abf and headSha; merged tree 78379ebfef937d0054d811eb58d47b854952618d identical to the strict-gate-verified head. All seven remote tips re-read equal to F0_SHA at 2026-12-10T17:30:53Z.",
  "authorization": {
    "authorizedBy": "technical lead",
    "recordedAtUTC": "2026-12-10T17:30:53Z",
    "allowed": "Each executor may commit, push and open pull requests from its assigned branch only, subject to path ownership, task dependencies and acceptance requirements.",
    "forbidden": [
      "push directly to main or develop",
      "push to another executor's branch",
      "merge pull requests",
      "force-push, rewrite history or delete branches",
      "modify shared interfaces or dependency locks without the prescribed lead approval"
    ],
    "retainedByLead": "exclusive merge and release authority"
  },
  "authorizationPr": {
    "prNumber": 4,
    "headSha": "349d4aa43dd564ac78b3b69fa393994e55b565c8",
    "mergedSha": "59b2d084bc5cdcafcefc5ad111c4dd10205093c6",
    "mergedAtUTC": "2026-12-10T17:39:27Z",
    "mergedBy": "integral-830 on technical lead authorization",
    "evidence": "Merged with the SETUP section 4 lead queue (WP_CI0=pending, local verified head equal to PR head, base = adeaefbe7fead0d78e68523df0819029e7308557). Merge parents adeaefbe7fead0d78e68523df0819029e7308557 and headSha; merged tree 44fce7f6724c1839df687356b0e484c50ae45cb3 equals the head tree. Strict gate passed on headSha (log SHA-256 3b2285c59f0184de5f39b7c1ffc8ce894f1cc28497dc7009aa459947a137f1c9) and again on mergedSha from a fresh clone, finished 2026-12-10T17:46:55Z (log SHA-256 b9d8d49e80df73016d8ba6e8961558d05665c7c0833bd7cdd09da3f2e02ad2da)."
  },
  "testPolicy": "From D11 (planning/14-DECISION-REGISTER.md), test frequency follows the tiers in planning/10-TEST-AND-ACCEPTANCE.md."
}
```

```json
{
  "id": "REGISTRY-E01",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "host": "H1",
  "branch": "foundation/f0",
  "baseSha": "017b96a06ca91a8982219ed8bda9c3f2ddfe1c1a",
  "headSha": "760d2c4ff36edf4d78e4c1894c98aa45c59494e2",
  "prNumber": 8,
  "state": "PASSED",
  "mergedSha": "b3fd69b21d8dec579aa3d6a1fef7219c26c4ddda",
  "change": "15 literal E01 entries added to tools/ownership/registry.json (nine E01-T01 paths, six pre-registered for E01-T02/T03). Nothing removed or reassigned; scaffoldPaths and checker unchanged.",
  "tests": "D11 Commit tier on H1, Node 22.22.0/npm 10.9.4, at headSha tree: just test-foundation PASSED (15/15 tests, inventory 149 paths, 15 source files import-checked, 30 artifact hashes, manifest fff1844d1c17c7554490e4b8b0568e28d686d804db8426561b91e57d763ba1d9); staged and base/head ownership, diff check and staged gitleaks PASSED; E01 head 4f84e07 file list (158 paths) fully registered, list comparison only. just build and strict devnet NOT_RUN: no gate and no strict trigger path.",
  "consumers": [
    "E01 (PR #6)"
  ],
  "openItems": "E02 (PR #7) separately needs registry entries for its E02-T01 paths; not included.",
  "nextAction": "E01 syncs develop, runs just build and the strict gate in an exclusive devnet window, then updates PR #6.",
  "mergedAtUTC": "2026-12-10T18:30:44Z",
  "mergeEvidence": "Merged by integral-830 on technical lead authorization. PR head 83a478c42ee31d81455c2f33dbaa5ce58e112c84, base 017b96a06ca91a8982219ed8bda9c3f2ddfe1c1a; merged tree 6bef1b443b5b03b2fe16b5f960f99837841d0fb0 equals the head tree. just test-foundation PASSED on the exact head before merge (log SHA-256 a47f26c55c943ba110ff6e82d183feadcff2be0c65f60a3a4efaa6f92b524e3e, operator-local)."
}
```

```json
{
  "id": "REGISTRY-E02",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "host": "H1",
  "branch": "foundation/f0",
  "baseSha": "b3fd69b21d8dec579aa3d6a1fef7219c26c4ddda",
  "headSha": "1f26881cfe8e69f0c19cf1e873ee2d2f44f7b16f",
  "prNumber": 9,
  "state": "PASSED",
  "mergedSha": "ea6594f64e8b12813e8c7dc87a4433cec1e95b31",
  "change": "Five literal E02 entries added to tools/ownership/registry.json for the E02-T01 paths. Nothing removed or reassigned; scaffoldPaths and checker unchanged.",
  "tests": "D11 Commit tier on H1 at headSha: just test-foundation PASSED (15/15, inventory 149 paths, 30 artifact hashes); staged and base/head ownership, diff check and staged gitleaks PASSED; E02 head cab1447 file list fully registered, list comparison only. just build and strict devnet NOT_RUN: no gate and no strict trigger path.",
  "consumers": [
    "E02 (PR #7)"
  ],
  "nextAction": "Done. E02 synced develop, ran the strict gate and PR #7 merged (see E02-T01 entry).",
  "mergedAtUTC": "2026-12-10T18:33:08Z",
  "mergeEvidence": "Merged by integral-830 on technical lead authorization. PR head a8b0da5157d373db3d6a07bf0fe010c12b6045a6, merge parents b3fd69b21d8dec579aa3d6a1fef7219c26c4ddda and the head; merged tree 6d2513d6c0d35afdb740c211cd79a199442927fb equals the head tree. Commit-tier evidence as recorded in tests; no strict trigger path."
}
```

```json
{
  "id": "E02-T01",
  "revision": "WP-PLAN-R2",
  "owner": "E02",
  "host": "H1",
  "branch": "feat/e02-wallet-engine",
  "requirements": [
    "P0-02",
    "P0-05",
    "WP-05 (unit)",
    "WP-10 (unit)",
    "WP-11 (unit)"
  ],
  "baseSha": "ea6594f64e8b12813e8c7dc87a4433cec1e95b31",
  "headSha": "cf2b049e1f64401b33b56ceb1ee3d8e907adf71e",
  "headTree": "f150b4e59b912915ab512785a02731e4e7141997",
  "prNumber": 7,
  "state": "PASSED",
  "mergedSha": "b3f4eadc720e8f39fe4d129fa8abade144118e3e",
  "mergedTree": "f150b4e59b912915ab512785a02731e4e7141997",
  "mergedAtUTC": "2026-12-10T19:04:50Z",
  "tests": "D11 Strict on the exact head with develop ea6594f as ancestor, H1, Node 22.22.0/npm 10.9.4, Aiken 1.1.24+bacbeb3, just 1.46.0, Yaci CLI 0.12.0, 2026-12-10T18:51:25Z to 18:59:00Z: just build PASSED (log SHA-256 1d3d6621eb8e4c3b7e6afa2a1486549ecfcad96609d4200dd43f14fcced4d8a2), CARDANO_INIT_REQUIRE_DEVNET=1 just test PASSED (log SHA-256 d67d6455068a606d8cc1b142850caf1c2b76dc5f6fe93a65382bc95bc1e024d5; both hashes re-verified by the lead on the operator-local files). Lead independent review at the exact head: E02-T01 task test 11/11 and V1 conformance 11/11 rerun in a scratch checkout, zero skipped; ownership base/head 8 E02 paths, inventory 154, imports 19, 30 artifact hashes (manifest fff1844d1c17c7554490e4b8b0568e28d686d804db8426561b91e57d763ba1d9) PASSED; no shared, lock, tools or manifest change.",
  "evidenceReuse": "Post-merge: merged tree equals the strict-tested head tree with unchanged toolchain and no external prerequisite change, so the D11 identical-tree rule applies; no post-merge strict rerun.",
  "scope": "Fixture-backed engine read/decode/preview only. Signer, builders, submission and live provider remain unavailable. The devnet run exercised the scaffold GiftCard + Settings suite only. G2, E02-P and any live WarpPact payment acceptance are NOT claimed.",
  "reviewFindings": "No blocking or medium findings. Low: malformed fields inside provider outputs map to INVALID_INPUT instead of PROVIDER_UNAVAILABLE; missing/duplicate/mixed-marker test does not pin error codes. Both carried to E02-T02. Delegate-signer match, merchant min-output and validity-interval checks are E02-T02/G1 scope.",
  "consumers": [
    "E02-T02",
    "E03 and E04 via the injected WalletPort (fixture-backed until G2)"
  ],
  "nextAction": "E02-T02 released from this merged handoff. E02 synchronizes develop before further work."
}
```

```json
{
  "id": "REGISTRY-E03",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "host": "H1",
  "branch": "foundation/f0",
  "baseSha": "b3f4eadc720e8f39fe4d129fa8abade144118e3e",
  "changeSha": "d1b1cb3f00a605b3e6ecde7d9bcc2e8624ebac71",
  "headSha": "032be36da548147242cf491000e59a40cdd49f59",
  "prNumber": 12,
  "state": "PASSED",
  "mergedSha": "d3348d8e11282b9f364cc59c765f8b93a499abdd",
  "change": "21 literal E03 entries added to tools/ownership/registry.json: off-chain/commerce/src/{profile,quote,client,facilitator,merchant,store,delivery,http,probe}.ts, off-chain/commerce/tests/{profile,quote,client,merchant,delivery,probe}.test.mjs, off-chain/commerce/{PROFILE,EVIDENCE}.md and verification/E03/{E03-T01,E03-T02,E03-P,E03-T03}.test.mjs, as approved before source creation. Nothing removed or reassigned; scaffoldPaths and checker unchanged. policy.mjs partition agrees for all 190 entries.",
  "tests": "D11 Commit tier on H1, Node 22.22.0/npm 10.9.4, at changeSha: staged diff check, staged gitleaks, staged ownership (lead), inventory 149, V1 11/11 and just test-foundation 15/15 PASSED (log SHA-256 f1e55f33356d8069351df8850a8c2c6d81d744dc778a599ceb91824ac96f7ecf). After merging develop b3f4ead: ownership base/head (lead), inventory 154, V1 11/11, test-foundation 15/15, imports 19, 30 artifact hashes PASSED (log SHA-256 9aed805b6d085f3899e64f2d32bcb411b30fd29e156aef7a8eed59f814fe59cc). PR #10 head 5fbd82e: all 13 changed paths resolve to E03, 9 of them newly registered here; the real check.mjs --inventory with this registry on that tree PASSED (158 paths). just build and strict devnet NOT_RUN: no gate and no strict trigger path.",
  "consumers": [
    "E03 (PR #10)"
  ],
  "nextAction": "Done. E03 syncs and repeats strict for PR #10 only at integration order step 4.",
  "mergedAtUTC": "2026-12-10T19:08:20Z",
  "mergeEvidence": "Merged by integral-830 on technical lead authorization through the SETUP section 4 queue (WP_CI0=pending, verified head 032be36 = PR head, base b3f4ead). Merge parents b3f4eadc720e8f39fe4d129fa8abade144118e3e and the head; merged tree b2a1634a094cc98ea4e8ffd303254a141bea156c equals the head tree. No strict trigger path; Commit/Sync evidence as recorded in tests."
}
```

```json
{
  "id": "INTEGRATION-ORDER-2026-12-10",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "decision": "Technical lead approved sequence: (1) PR #7 E02-T01 after strict verification and independent review; (2) E03 registry PR; (3) E01 synchronizes the resulting develop and completes strict acceptance for PR #6; (4) after PR #6 merges, E03 synchronizes and completes strict acceptance for PR #10. develop is not advanced during another executor's active strict verification without coordinating the resulting revalidation.",
  "status": {
    "step1": "PASSED (PR #7 merged as b3f4eadc720e8f39fe4d129fa8abade144118e3e)",
    "step2": "PASSED (PR #12 merged as d3348d8e11282b9f364cc59c765f8b93a499abdd)",
    "step3": "PASSED (PR #6 merged as 09f7921f158d9d829a9080aa7f7b79695523c7d2; merged tree = strict-tested head tree)",
    "step4": "RELEASED 2026-12-11 after PR #15: E03 syncs develop 83a9f5d (npm ci), runs Sync checks and strict on its final head for PR #10, then requests review. Currently paused: E03 Codex usage limit.",
    "dep-e02": "PASSED (PR #13 merged as e8f133ac3f3b2c6f8e078ed11aa1e432335e3f7d)",
    "registry-e06-e07": "PASSED (PR #15 merged as 83a9f5d051ffb36ec1f4396452da42eb0fd3f143)",
    "pr11": "PASSED: intentional merge confirmed; E06-T01 operator-accepted",
    "writers-allowlist": "PASSED (PR #17 merged as 0a2f54367fea08a6934b984f4b11c7e969448e3a)",
    "e01-t02": "PASSED (PR #16 merged as 68e03e417ebff5275818eb1bdbf5efc38c1d90b7); develop freeze lifted; H1 devnet window released",
    "e03-t01": "PASSED (PR #10 merged as 524c198dd90ac1be71460ae1e7b4d687bcb175ab)",
    "dep-e02-2": "PASSED (PR #20 merged as e8d5385a5ca49a236a3dcbd95c712a28b1087bff)",
    "registry-e04": "PASSED (PR #23 merged as 5020f407277aae4405894ec10368f9dcf87ecbe9)",
    "g3": "PASSED (E04-T01 e8b1626 + isolation probe; PR #24 merged as 770f3296c056d1beb93cef955b03f6145d57b95e)"
  },
  "pr6Review": "Lead review of PR #6 head 1d105373bccfbae69ddab431fcd3503084abf7e3 (strict PASSED on base b3fd69b, log SHA-256 ded0a77f7c7e8d22e0f843cd08c96de8e7f768fe7523d584d390833632ecfe85, operator-local): no correctness or security defect. Not accepted: the head lacks the current develop and the synced tree will differ, so D11 identical-tree reuse does not apply; one strict run on the synced head is required before merge. Low/nit carried to E01-T02: vacuous handler_rejects_bad_mint_redeemer case, testkit guard should also cover validators/account.ak. Spec note for E06/E02: the account script address must never be shown as a plain deposit address. G1 and live WarpPact transactions are NOT claimed.",
  "pr10Status": "Draft. Strict at 42e6763 FAILED at literal inventory (log SHA-256 4fce3c780c76a8662378bc36f7230d64e3f9eea25b53e821b4ab09bb9a871995); devnet phase NOT_RUN. Requires step 2, sync and a fresh strict run at step 4.",
  "queuedAfterPr6": [
    "Lead PR: REGISTRY-E05 + ledger batch (strict on exact head)",
    "E05 PR #25: sync once after the lead PR, then exclusive window",
    "E04-T02: waits for G2",
    "E02-P: waits for E02-T02 and E07-D",
    "E01-T03: waits for CI0",
    "E06/E07: managed by the E06/E07 operator"
  ],
  "revisedOrder": "Lead-approved after step 3: PR #13 (DEP-E02) strict and merge before E03 PR #10; PR #11 remains queued for separate latest-base revalidation."
}
```

```json
{
  "id": "DEP-E02",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "host": "H1",
  "branch": "foundation/f0",
  "baseSha": "09f7921f158d9d829a9080aa7f7b79695523c7d2",
  "changeSha": "dbd6aa49421698df3310014dda50b8227e4a5dbf",
  "changeTree": "71493c9fbe83205cc89f2b43e68cc1836807453c",
  "headSha": "f1c581fec8e106a0408bc53c8889e006b9b74ee6",
  "prNumber": 13,
  "state": "PASSED",
  "request": "E02 comment on PR #12 (2026-12-10T19:11:31Z); lead-approved combined registry and central dependency update.",
  "registry": "16 literal E02 entries: off-chain/engine/src/{owner,transaction,mesh,witness,descriptor,time,blockfrost,recovery,owner-server,owner-page,signer}.ts and verification/E02/{E02-T02.test.mjs,fixtures.mjs,owner-browser.test.mjs,E02-P.test.mjs,E02-T03.test.mjs}. Nothing removed or reassigned; policy.mjs partition agrees for all 206 entries.",
  "dependencies": "off-chain/engine/package.json: dependencies @meshsdk/core 2.0.1 and @meshsdk/core-cst 2.0.1 added beside @warppact/v1 1.0.0; devDependencies @types/node 22.20.8. Exports, scripts and metadata unchanged. All three were already resolved once at the hoisted root as scaffold pins (off-chain/package.json).",
  "lock": "npm install --package-lock-only with Node 22.22.0/npm 10.9.4 and the existing .npmrc (ignore-scripts=true, engine-strict=true). 442 entries before and after; only the packages['off-chain/engine'] declaration changed; no version, resolved or integrity change; no entry added or removed.",
  "digests": {
    "packageLockBefore": "ead669a77b153ec525c14b599aeb0c36aea4a8e538bb22d7d07ea20611cef7bf",
    "packageLockAfter": "f61b52833fce444c3bfaea838240edcdbcef0847c92aa6f4ce847eb462e51f1d",
    "aikenLock": "8913d28251013ccbd2c62bfcfafd47ed53647135e23151b368971f72891ab05b (unchanged)",
    "manifestBefore": "fff1844d1c17c7554490e4b8b0568e28d686d804db8426561b91e57d763ba1d9",
    "manifestAfter": "77011d6b59232e8138d791bb6e6e80f2543b435372d4a65bbe9802633fc6d2d0",
    "manifestNote": "Regenerated with node tools/ownership/artifacts.mjs --write; only the package-lock.json hash changed. V1 schema, ABI, fixtures and sources unchanged."
  },
  "tests": "Pre-commit: staged diff check, gitleaks (no leaks) and staged ownership (4 lead paths) PASSED. Clean detached checkout of changeSha, H1, Node 22.22.0/npm 10.9.4, Aiken 1.1.24+bacbeb3, just 1.46.0: npm ci PASSED with the lock unchanged; npm ls --all PASSED; engine resolves @meshsdk/core 2.0.1, core-cst 2.0.1, @types/node 22.20.8 (deduped); artifacts --check 30 hashes, manifest 77011d6b…; inventory 154; imports 19 (browser-entry boundary); V1 11/11; test-foundation 15/15; just build PASSED; E02-T01 consumer 11/11; esbuild platform=browser bundle of off-chain/engine/dist/browser.js PASSED; just test-off-chain 9 passed, 1 live test skipped (no devnet). Log SHA-256 1cd8d12e1f29b50be7c0453d25b19a05947c1869663506c6b801eff6cd023189 (operator-local). Strict devnet NOT_RUN: mandatory (package.json, package-lock.json, shared/v1 are strict trigger paths) but E01 holds the H1 window; requires a separately authorized window after PR #6 is decided, on the then-latest develop.",
  "audit": "npm audit --package-lock-only after the change: 2 critical, 7 high, 9 moderate, the same 18 packages as the F0 inventory. Direct engine use of Mesh changes reachability: the engine runs inside the gateway/owner service, so @meshsdk/core -> @meshsdk/provider -> @utxorpc/sdk -> @connectrpc/connect-node -> undici (high: response decompression chain, @fastify/busboy multipart) moves from scaffold-only to a production dependency path. The vulnerable undici client is exercised only by the UTxORPC provider. Conditions for E02-T02 acceptance: no Mesh UTxORPC provider; Blockfrost/Yaci reads via Mesh's axios providers or Node global fetch (bundled undici, not the npm package); browser entry must not import @meshsdk/core or provider code and must pass the esbuild platform=browser bundle; E02 reports the Mesh modules actually imported. Recheck before G2 and release.",
  "consumers": [
    "E02 (T02 Mesh imports, new paths)",
    "all executor branches: lock and manifest digests change, so every sync after merge must npm ci and artifacts --check"
  ],
  "syncRequirements": "After merge, each executor sync is a strict-trigger sync under D11 (package.json, package-lock.json, shared/v1/manifest-v1.json): npm ci, artifacts --check, ownership base/head, task test, just build and strict in an assigned window. Merging after PR #6 avoids an extra E01 strict run; E03 step 4 needs strict regardless.",
  "nextAction": "Done. Every executor sync from now touches strict trigger paths (package.json, package-lock.json, shared/v1): npm ci, artifacts --check and strict in an assigned window. Audit conditions bind E02-T02 acceptance.",
  "sync": "foundation/f0 merged develop 09f7921 (merge d49b27c, tree f8197f74). Delta against develop unchanged: lock changes only packages['off-chain/engine'] (442 entries), three pins, one manifest line.",
  "headTree": "bd80066a3153eaef03224d18d25b9f4959dc566b",
  "mergedSha": "e8f133ac3f3b2c6f8e078ed11aa1e432335e3f7d",
  "mergedTree": "bd80066a3153eaef03224d18d25b9f4959dc566b",
  "mergedAtUTC": "2026-12-10T19:31:52Z",
  "strict": "D11 Strict on the exact head (develop 09f7921 ancestor), H1 clean detached checkout, Node 22.22.0/npm 10.9.4, Aiken 1.1.24, just 1.46.0, Yaci 0.12.0, exclusive window after E01 teardown (pre-window 19:21:55Z: no devnet process, ports 10000/8080/3001 free). just build then CARDANO_INIT_REQUIRE_DEVNET=1 just test 19:22:12Z to 19:29:19Z PASSED exit 0 (Aiken 62, foundation 15/15, inventory 163, imports 19, artifacts 30 manifest 77011d6b…, unit 9+1 deferred, smoke height 36 with 7 validators, integration 10/10). Sync checks: npm ci frozen, npm ls --all, engine pins, V1 11/11, E01-T01 10/10, E02-T01 11/11, browser bundle 17.1 kB. Strict log SHA-256 85144f0cb3821364697cd5c63f84f0656794a479bc3c0c0f82b883856879e00c; sync/bundle log 3a7a75281e5c2094e1ca4ffed854e2503e42b7ec916bc41fdf68713d42b39a3e (operator-local). Teardown verified.",
  "evidenceReuse": "Merged tree equals the strict-tested head tree; D11 identical-tree rule, no post-merge rerun."
}
```

```json
{
  "id": "E01-T01",
  "revision": "WP-PLAN-R2",
  "owner": "E01",
  "host": "H1",
  "branch": "feat/e01-smart-accounts",
  "requirements": [
    "P0-01 (library_origin)",
    "WP-09 (distinct_instances)"
  ],
  "baseSha": "d3348d8e11282b9f364cc59c765f8b93a499abdd",
  "headSha": "19fd848aa14928f0454e72ab0a29656a0ec28c11",
  "headTree": "ad3959daf3b18a7760c2e9a3baea4175fe7129b7",
  "prNumber": 6,
  "state": "PASSED",
  "mergedSha": "09f7921f158d9d829a9080aa7f7b79695523c7d2",
  "mergedTree": "ad3959daf3b18a7760c2e9a3baea4175fe7129b7",
  "mergedAtUTC": "2026-12-10T19:20:59Z",
  "tests": "D11 Strict on the exact head (develop d3348d8 ancestor), H1, Node 22.22.0/npm 10.9.4, Aiken 1.1.24+bacbeb3, just 1.46.0, Yaci DevKit 0.12.0, 2026-12-10T19:10:47Z to 19:17:54Z: just build then CARDANO_INIT_REQUIRE_DEVNET=1 just test PASSED, exit 0 (Aiken 62 checks 0 errors, foundation 15/15, inventory 163, imports 19, artifacts 30 with manifest fff1844d…, off-chain unit 9 + 1 deferred, Yaci smoke height 35 with 7 validators, devnet integration 10/10, All tests passed). Log SHA-256 8eae6057489dbf0f8ab89bc40560d64d19e6dccb25e6db1bd6ba79029d3aa31c, re-verified by the lead on the operator-local file (29,344 bytes). Sync checks at 741df92 (tree 8a2e326 = lead-predicted): npm ci, ownership 10 E01 paths, E01-T01 10/10, affected E02-T01 11/11.",
  "evidenceReuse": "Post-merge: merged tree equals the strict-tested head tree with unchanged toolchain and prerequisites; D11 identical-tree rule applies, no post-merge rerun. Pre-merge strict was not reused across trees: the b3fd69b-base run was superseded by this run.",
  "review": "Lead independent review of the implementation (unchanged from 1d10537 to 19fd848 in on-chain/ and verification/E01/): ContractsLibrary v0.2.0 vault_nft.validate/nft_of on Create and smart_wallet validate_burn on Destroy with team checks for seed, exact name/quantity, enterprise address, datum and Close pairing; owner authorization on Create/Destroy/Close; identity isolation by (owner, seed); ABI order matches abi-v1.json by inspection. No correctness or security defect.",
  "incident": "Operator disclosed an interactive yaci-devkit --version probe (PID 27739) started before the run. The lead's process listing taken during the run showed only the runner's own Yaci stack (node, cardano-node, ogmios, yaci-store) and no PID 27739; after the run there was no Yaci/cardano-node/ogmios process and no listener on 10000, 8080 or 3001. The probe served no devnet; isolation and test validity are not affected.",
  "limitations": "Local Aiken and scaffold devnet evidence only: no WarpPact account transaction was submitted on any chain. G1 and live WarpPact transactions NOT claimed. Not an audited contract; ContractsLibrary is beta. Fund/Set/Pay/Revoke/Withdraw refused until E01-T02. Stray UTxOs at the account script address without the marker are unspendable (spec 04); E06/E02 must never present the script address as a plain deposit address. Carried to E01-T02: vacuous handler_rejects_bad_mint_redeemer case; extend the testkit guard to validators/account.ak. Owner payout goes to the owner enterprise key address, which some CIP-30 wallets do not display.",
  "consumers": [
    "E01-T02"
  ],
  "nextAction": "E01-T02 released from this verified merged handoff. E01 synchronizes develop before T02 work; the shared H1 devnet window passes to the lead for PR #13 strict."
}
```

```json
{
  "id": "REGISTRY-E06-E07",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "host": "H1",
  "branch": "foundation/f0",
  "baseSha": "a0b3621d8cf2b26fd9a2923c2a3428bfac3407e7",
  "changeSha": "532325287cc9fd012db8031b065d9fd394f49cd6",
  "headSha": "6975876b9d51a1a4002f500cde8c49d3d9782fe9",
  "prNumber": 15,
  "state": "PASSED",
  "mergedSha": "83a9f5d051ffb36ec1f4396452da42eb0fd3f143",
  "change": "23 literal entries. E06 (PR #11 head be7ad96): off-chain/web/index.html, off-chain/web/src/{activity,app,main,owner,policy,routes,ui}.ts, off-chain/web/src/styles.css, off-chain/web/tests/fixture-entry.ts, verification/E06/E06-T01.test.mjs. E07 (PR #14 head 022de8c): .github/scripts/{ci-ownership,classify-ci,run-verifications}.mjs, .github/workflows/verify.yml, release/frontend.mjs, verification/E07/E07-T01.test.mjs; explicitly requested future paths verification/E07/{E07-T02,E07-D,E07-Q,E07-T03,E07-R}.test.mjs and release/preprod/manifest-v1.json. Nothing removed or reassigned; partition agrees for all 229 entries.",
  "tests": "D11 Commit tier on H1, Node 22.22.0/npm 10.9.4, at changeSha: diff check, staged gitleaks, staged ownership (lead), inventory 163, V1 11/11, test-foundation 15/15, imports 19, artifacts 30 (manifest 77011d6b…) PASSED. Real check.mjs --inventory with this registry on PR #11 head be7ad96 and PR #14 head 022de8c: PASSED (160 paths each). Log SHA-256 5559df38ab151eeb63bf39147eac79aa8cf9ba9f062045e37598d350f7047be3. Strict NOT_RUN: no gate and no strict trigger path.",
  "consumers": [
    "E06 (PR #11)",
    "E07 (PR #14)"
  ],
  "nextAction": "Done.",
  "headTree": "8ac8255e53f87ffa8e715db876fb387df9c4aa12",
  "mergedTree": "8ac8255e53f87ffa8e715db876fb387df9c4aa12",
  "mergedAtUTC": "2026-12-10T19:37:16Z",
  "syncEvidence": "Synced with develop a0b3621 (merge 4bf504d). Clean checkout of the head, H1, Node 22.22.0/npm 10.9.4: ownership base/head 2 lead paths, npm ci, inventory 174, imports 26, artifacts 30 (manifest 77011d6b…), V1 11/11, test-foundation 15/15, just build, E02-T01 11/11, off-chain unit 9+1 skipped PASSED (log SHA-256 4d1af6aff5de5b8a3c59d2f5feb008cac530d4a81e0d9e8c844fcd127e338c85). Strict NOT_RUN: no strict trigger path.",
  "mergeEvidence": "Merged by integral-830 on technical lead authorization through the SETUP section 4 queue; merge parents a0b3621 and the head; merged tree equals the head tree. Post-merge develop 83a9f5d inventory PASSED (174 paths): develop green again."
}
```

```json
{
  "id": "CI0-REVIEW",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "subject": "PR #14 E07-T01 head 022de8c",
  "state": "WAITING",
  "gate": "CI0 NOT PASSED",
  "review": "Changes requested 2026-12-10T19:29:40Z. Blocking: C1 trusted-base execution of CI scripts and inventory; C2 remove WP_SKIP_INVENTORY bypass; C3 authenticated writer identity (head repo + branch against a lead-owned trusted allowlist); C4 single aggregate required check robust to skipped/cancelled jobs; C5 actions pinned to full commit SHAs; C6 checksum-verified tool downloads. Medium C7 classifier missing E04-T01 (G3) and title reliance. Low C8 off-chain install freshness, C9 strict log capture/hash. Fork handling (pull_request, contents: read, no secrets) accepted.",
  "openDecision": "Resolved: writer allowlist approved and published as tools/ownership/writers.json (WRITERS-ALLOWLIST).",
  "acceptance": "Corrections with regressions on feat/e07-verification-release; sync after lead registry PR; no inventory bypass; consecutive strict on the final head (approved isolated WSL2 Linux x64 with recorded pinned toolchain); live Actions run of corrected verify.yml; lead merge.",
  "nextAction": "E07 (operator-run) pushes a corrected candidate; lead verifies C1-C9 resolution, latest-base strict evidence and required GitHub Actions checks, reusing adequately recorded operator evidence. CI0 is not PASSED until then."
}
```

```json
{
  "id": "INCIDENT-PR11-MERGE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "observed": "PR #11 (E06-T01, head be7ad96b6234285d1fdc1e4229cb884847290414) merged into develop as a0b3621d8cf2b26fd9a2923c2a3428bfac3407e7 at 2026-12-10T19:32:12Z by account integral-830, 20 s after the PR #13 merge, outside the lead-session SETUP section 4 queue and ahead of the approved order (registry batch first; PR #11 queued for separate latest-base revalidation). The PR had no review and no recorded latest-base evidence; its 11 new paths were unregistered.",
  "impact": "develop a0b3621 fails node tools/ownership/check.mjs --inventory (first missing path off-chain/web/index.html), so just test-foundation, just test and strict fail on develop. No strict trigger path in the PR's diff. Dependent merges are held until develop is green.",
  "remediation": "PR #15 (REGISTRY-E06-E07) registers the 11 E06 paths. foundation/f0 merged develop a0b3621; integrated checks recorded on PR #15. E06-T01 is NOT accepted: lead review and acceptance evidence on the merged result remain outstanding; E06-T02 stays held.",
  "nextAction": "Closed.",
  "resolution": "Technical lead confirmed the PR #11 merge was intentional. Red develop inventory resolved by PR #15 (83a9f5d). E06-T01 handoff recorded as operator-accepted (entry E06-T01)."
}
```

```json
{
  "id": "E06-T01",
  "revision": "WP-PLAN-R2",
  "owner": "E06",
  "host": "H3",
  "branch": "feat/e06-web-wallet",
  "writer": "Dimank92 fork (Dimank92/warppact), authorized in tools/ownership/writers.json",
  "requirements": [
    "P0-09"
  ],
  "baseSha": "ea6594f64e8b12813e8c7dc87a4433cec1e95b31",
  "headSha": "be7ad96b6234285d1fdc1e4229cb884847290414",
  "prNumber": 11,
  "state": "PASSED",
  "acceptance": "OPERATOR-ACCEPTED: the technical lead accepted E06-T01 on the operator's verification. Not independently verified by the lead session; no independent H1 browser verification is claimed.",
  "mergedSha": "a0b3621d8cf2b26fd9a2923c2a3428bfac3407e7",
  "mergedAtUTC": "2026-12-10T19:32:12Z",
  "operatorEvidence": "From planning/progress/E06.md, H3 Windows 10 / Git Bash, Node 22.22.0, npm 10.9.4, Playwright 1.58.2 with Chromium 145.0.7632.6 (build 1208), gitleaks 8.24.3, at local commit ab8fd47 on base ea6594f, Commit tier: diff check, staged gitleaks, staged ownership (12 E06 paths), V1 11/11, E06-T01 21/21 zero skipped (fixture mode, loopback 127.0.0.1:8561), web tsc build, imports 22 PASSED; inventory FAILED pending registry (resolved by PR #15); just build and strict NOT_RUN (no strict trigger path; G7 runs strict).",
  "leadObservations": "Merged result checked on H1 within PR #15: inventory 174, imports 26, artifacts 30, test-foundation 15/15 and just build PASSED. verification/E06/E06-T01.test.mjs could not run on H1 (Playwright chromium_headless_shell-1208 not installed; no Playwright install on H1 by lead decision), so no H1 verdict on its 21 cases. The merge preceded the registry batch and had no pre-merge latest-base run on the PR #13 lock change.",
  "limitations": "Fixture mode only; production entry fails closed with PROVIDER_UNAVAILABLE. /accounts/new and /connect-agent are not available until E06-T02. No wallet key, provider or public chain used. Live adapters replace fixtures at G7 (E06-T03). Browser evidence is operator-host only.",
  "consumers": [
    "E06-T02"
  ],
  "nextAction": "E06-T02 released by the verified merged handoff; E06 syncs develop (npm ci required by the PR #13 lock change)."
}
```

```json
{
  "id": "WRITERS-ALLOWLIST",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "host": "H1",
  "branch": "foundation/f0",
  "changeSha": "7fabd17a710201de7d0e2264ff0fa7d4fe9638aa",
  "prNumber": 17,
  "state": "PASSED",
  "decision": "Technical lead approved (2026-12-11) a lead-owned tools/ownership/writers.json allowlisting the Dimank92 fork for feat/e06-web-wallet (E06) and feat/e07-verification-release (E07) only, with trusted repository identity checks.",
  "content": "Canonical Zerovant-Labs/warppact id 1491254893; fork Dimank92/warppact id 1491726115, parentId 1491254893, owner Dimank92 id 204583967; branches feat/e06-web-wallet -> E06, feat/e07-verification-release -> E07. Registered as lead (230 entries, partition agrees); usage documented in tools/ownership/README.md.",
  "tests": "D11 Commit tier on H1 at changeSha: diff check, staged gitleaks, staged ownership (3 lead paths), inventory 175, V1 11/11, test-foundation 15/15, imports 26, artifacts 30 PASSED (log SHA-256 ceade8f6f66a3aecda8376292644278a7661424fe9f980f932a30927954a0dae). Strict NOT_RUN: no strict trigger path.",
  "consumers": [
    "E07 CI0 finding C3 (trusted-base writer identity)"
  ],
  "nextAction": "Released to E07 for CI0 finding C3 (read from the trusted base).",
  "baseSha": "83a9f5d051ffb36ec1f4396452da42eb0fd3f143",
  "headSha": "d019de231076184e96f9bf6492b2094492d2a7b5",
  "headTree": "67dcebe1cdce66b92dcda5e521b927ab21e1e7ac",
  "mergedSha": "0a2f54367fea08a6934b984f4b11c7e969448e3a",
  "mergedTree": "67dcebe1cdce66b92dcda5e521b927ab21e1e7ac",
  "mergedAtUTC": "2026-12-10T19:42:17Z",
  "mergeEvidence": "Merged by integral-830 on technical lead authorization through the SETUP section 4 queue; parents 83a9f5d and the head; merged tree equals the head tree; Commit-tier evidence reused under the identical-tree rule."
}
```

```json
{
  "id": "EXECUTOR-PAUSE-2026-12-11",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "BLOCKED",
  "detail": "E02 (H1, feat/e02-wallet-engine, E02-T02) and E03 (H2, feat/e03-x402-commerce, PR #10 step 4) have temporarily reached their Codex usage limits. Their worktrees, branches and progress files are preserved unchanged; no other writer is assigned and the lead does not take over their implementations.",
  "nextAction": "Resume each from its committed progress when capacity returns, per the AGENTS resume protocol."
}
```

```json
{
  "id": "E01-T02",
  "revision": "WP-PLAN-R2",
  "owner": "E01",
  "host": "H1",
  "branch": "feat/e01-smart-accounts",
  "requirements": [
    "P0-03",
    "P0-04",
    "WP-01",
    "WP-02",
    "WP-03",
    "WP-04",
    "WP-05",
    "WP-06",
    "WP-07",
    "WP-09",
    "WP-10"
  ],
  "baseSha": "0a2f54367fea08a6934b984f4b11c7e969448e3a",
  "headSha": "504627d4cdf8f794493cafc4f2bba5710612ee1f",
  "headTree": "553f0d22bd517f6b2ad8780a7b1bef4c552c5e1e",
  "prNumber": 16,
  "state": "PASSED",
  "mergedSha": "68e03e417ebff5275818eb1bdbf5efc38c1d90b7",
  "mergedTree": "553f0d22bd517f6b2ad8780a7b1bef4c552c5e1e",
  "mergedAtUTC": "2026-12-10T19:53:17Z",
  "tests": "D11 Strict checkpoint on the exact head (frozen develop 0a2f543 ancestor), H1, Node 22.22.0/npm 10.9.4, Aiken 1.1.24+bacbeb3, just 1.46.0, Yaci 0.12.0, exclusive window granted 19:42Z: just build then CARDANO_INIT_REQUIRE_DEVNET=1 just test 19:44:22Z to 19:51:31Z PASSED exit 0 (Aiken 581 checks 0 errors: 185 tests incl. 4 property x100; foundation 15/15; inventory 177; imports 26; artifacts 30 manifest 77011d6b…; unit 9+1 deferred; smoke height 35, 7 validators; integration 10/10). Log SHA-256 84af6b67be33f6e0dbeeeb73b6e41499f4ec34172414550a5c62bf3cbd16ea6b (71,936 bytes), re-verified by the lead on the operator-local file. Sync checks (no inventory bypass): npm ci, ownership 8 E01 paths (re-run by lead), inventory 177, V1 11/11, E01-T01 11/11, E01-T02 21/21, E02-T01 11/11, build. Teardown re-verified by the lead.",
  "evidenceReuse": "Merged tree equals the strict-tested head tree; D11 identical-tree rule; no post-merge rerun.",
  "scriptIdentity": "Unapplied account hash 18994ff2810bd98a927c51e968a08784d6a6eb410e4c52d25a0e3585; applied (owner 11…, seed 44…#0) 3ff0397408d9f95c4ae5daf349a1586ac03277cc90ba7c8b9fe26ca6 (test parameters only, not a deployment).",
  "review": "Lead independent review against 04 and WP-01..07/09/10: single authentic input and marker successor with seq+1 and verbatim copy; owner-signed Fund/Set/Revoke/Withdraw, delegate-signed Pay; Pay bounds (0<a<=cap, spent+a<=ceiling, a<=P, finite validity strictly before expiry, one exact merchant output, at most one ADA-only delegate change, delegate-only ADA fee inputs, no mint/certificates/withdrawals/votes/proposals/donation); ceiling can only decrease and survives revoke/regrant; Withdraw exact owner payout with policy preserved. Carried T01 findings fixed. No blocking or medium findings.",
  "findings": "Low: on-chain delegate and merchant key-hash lengths (28 bytes) not checked (owner-only, off-chain schema enforces) - fix in E01-T03 before G1 vectors. Info: lifetime ceiling only decreases; E06 policy UX to explain.",
  "limitations": "No WarpPact account transaction submitted on any chain; devnet run covered the scaffold live flow. G1 NOT claimed; E01-T03 requires verified CI0. Not audited.",
  "consumers": [
    "E01-T03 (also requires CI0)"
  ],
  "nextAction": "E01-T03 waits for CI0; E01 may prepare T03 locally without devnet."
}
```

```json
{
  "id": "OQ-E01-1",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "DEFERRED",
  "question": "Whether the Pay merchant output may carry a datum (04 is silent).",
  "decision": "Lead decision 2026-12-10, as recorded by E01 in planning/progress/E01.md and confirmed in this ledger: keep the merged validator behaviour (merchant output constrained by exact address, exactly a lovelace, single occurrence, no reference script; datum unconstrained) until a reviewed E03 x402 compatibility decision. If that decision requires NoDatum or a specific datum, it is a lead-approved protocol change to 04, the validator, its tests and the G1 vectors.",
  "deadline": "Before E01-T03 freezes the G1 vectors.",
  "owner_next": "E03 compatibility decision (paused) -> lead"
}
```

```json
{
  "id": "LEDGER-BATCH-PR18",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "branch": "foundation/f0",
  "baseSha": "68e03e417ebff5275818eb1bdbf5efc38c1d90b7",
  "headSha": "bf88bcf5a866be24b9dd0dfb548be7f811bd5fdf",
  "headTree": "f66259e4e4adf5eda77aa6956d21f0d688a54259",
  "prNumber": 18,
  "state": "PASSED",
  "mergedSha": "b81284b22f208b0d32a7312824db1480759a46d0",
  "mergedTree": "f66259e4e4adf5eda77aa6956d21f0d688a54259",
  "mergedAtUTC": "2026-12-10T19:56:20Z",
  "mergeEvidence": "Merged by integral-830 on technical lead authorization through the SETUP section 4 queue; parents 68e03e4 and the head; merged tree equals the head tree. Docs tier; no strict trigger path.",
  "standingInstructions": "CI0 pending until E07's corrected implementation passes acceptance. E01 may prepare the carried 28-byte credential-length correction with regressions, but must not publish G1 before CI0 passes. OQ-E01-1 stays open pending the reviewed E03 compatibility decision. E02 and E03 worktrees preserved until their usage limits reset. H1 devnet available for the next authorized acceptance window."
}
```

```json
{
  "id": "E06-SUPPLEMENTAL-STRICT-83a9f5d",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "host": "H1",
  "state": "PASSED",
  "purpose": "Supplements E06-T01 acceptance and closes the failed historical E06 Sync strict on develop 83a9f5d (two WSL2 infrastructure failures on H3, planning/progress/E06.md at Dimank92/warppact 9432d04).",
  "testedSha": "83a9f5d051ffb36ec1f4396452da42eb0fd3f143",
  "testedTree": "8ac8255e53f87ffa8e715db876fb387df9c4aa12",
  "tests": "Clean isolated detached checkout (removed afterwards; no executor worktree touched). Node 22.22.0, npm 10.9.4, Aiken 1.1.24+bacbeb3, just 1.46.0, Yaci 0.12.0. Preflight: no devnet process; 10000/8080/3001/8090 free. npm ci exit 0; artifacts 30 (manifest 77011d6b…). just build then CARDANO_INIT_REQUIRE_DEVNET=1 just test 2026-12-10T20:04:56Z to 20:12:04Z PASSED exit 0: Aiken 62 checks 0 errors, foundation 15/15, inventory 174, imports 26, unit 9 + 1 devnet-deferred, smoke height 36 with 7 validators, integration 10/10 including GiftCard + Settings (376 s). Log SHA-256 963b34c4814bedd8ab630b5aa3a9de363d3b294ce7a5aec22aeeecd01b66e2bc (29,514 bytes, operator-local). Teardown verified.",
  "limitations": "Exact-tree evidence for 83a9f5d only; not reusable for the E06 fork head f3edb27 (tree a45ade96…) or any other tree. Does not change E06-T01's recorded acceptance basis. H3 WSL2 failures are infrastructure (memory, Yaci Store lag)."
}
```

```json
{
  "id": "DEP-E02-2",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "requestedBy": "E02 (PR #12 comments 2026-12-10T19:18:19Z and 19:21:35Z)",
  "approvedBy": "technical lead, 2026-12-11",
  "change": "off-chain/engine/package.json: add dependencies @harmoniclabs/cbor 1.6.0 and blakejs 1.2.1 (both already locked at those versions, Apache-2.0 and MIT); build script becomes `tsc -p . && esbuild src/browser.ts --bundle --platform=browser --format=esm --outfile=dist/browser.bundle.js` using the root-pinned esbuild 0.27.3. package-lock.json: only packages[\"off-chain/engine\"] changed (442 entries before and after; no other version or integrity change), f61b5283… -> 504b7d156d5ecbe7fc4f3aeed070a1bd34dc3366b26aed0b4206547a78c645fd. shared/v1/manifest-v1.json 77011d6b… -> 0febcededbc0ed60801f8cfb122b7ebae88306bd1c74ce3acc17b109304ffca9 (lock hash only; aiken.lock unchanged). No export, interface or shared/v1 source change; dist stays ignored. Also registers verification/E06/E06-T02.test.mjs as E06 (PR #19 path; policy partition E06).",
  "checks": "npm ci exit 0; artifacts 30; imports 26; inventory 177; V1 11/11; engine build exit 0; E02-T01 11/11; npm audit unchanged at 2 critical, 7 high, 9 moderate, no advisory for either new package; browser bundle 18 KB, no import/require/node: references, Node load exports addressBytes, addressKeyHash, dataToCbor, datumData, enterpriseAddress, schemas. Strict on the exact head 2026-12-11T04:19:52Z to 04:27:07Z PASSED exit 0 (581 Aiken checks, foundation 15/15, inventory 186, imports 29, artifacts 30, smoke height 35, integration 10/10); log SHA-256 d182e629982f8d79031202ba8107734ed4d9d06fa40cbfff4953b9c42ceea012 (77,540 bytes). Ordered rerun: just build exit 0, V1+E02-T01+E03-T01 36/36 (log 5797e0c0…), bundle 17,518 bytes with 0 import/require/node:/Mesh references. Merged tree equals tested tree (D11 reuse).",
  "conditions": "All DEP-E02 audit conditions remain. Additionally: the browser bundle must stay free of Mesh core/provider and Node built-ins; E02-T02 adds a bundle check that fails on any node: or Mesh reference and a browser runtime check of witness assembly. Signature verification uses WebCrypto Ed25519 and fails closed. No local CBOR or crypto primitives.",
  "state": "PASSED",
  "consumers": [
    "E02-T02"
  ],
  "baseSha": "524c198dd90ac1be71460ae1e7b4d687bcb175ab",
  "headSha": "119894881f5126eb3cf3b56981c218a55428261c",
  "headTree": "8f7f4e13bd3647415d63e947e4fc5cfa42628817",
  "prNumber": 20,
  "mergedSha": "e8d5385a5ca49a236a3dcbd95c712a28b1087bff",
  "mergedTree": "8f7f4e13bd3647415d63e947e4fc5cfa42628817",
  "mergedAtUTC": "2026-12-11T04:28:59Z",
  "nextAction": "E02-T02 may use the declared packages; bundle and audit conditions apply."
}
```

```json
{
  "id": "E03-T01",
  "revision": "WP-PLAN-R2",
  "owner": "E03",
  "host": "H1",
  "branch": "feat/e03-x402-commerce",
  "baseSha": "b81284b22f208b0d32a7312824db1480759a46d0",
  "headSha": "637d9f8e13ff6c69d6837bad2125c1b883aa9d5f",
  "headTree": "8db4cf5a216d8727f79ab16fda1fcd57905e3cf6",
  "prNumber": 10,
  "state": "PASSED",
  "mergedSha": "524c198dd90ac1be71460ae1e7b4d687bcb175ab",
  "mergedTree": "8db4cf5a216d8727f79ab16fda1fcd57905e3cf6",
  "mergedAtUTC": "2026-12-11T04:18:51Z",
  "tests": "E03 D11 Strict on the exact head, clean E03 worktree, H1 toolchain Node 22.22.0/npm 10.9.4/Aiken 1.1.24/just 1.46.0/Yaci 0.12.0: just build then CARDANO_INIT_REQUIRE_DEVNET=1 just test 2026-12-11T04:09:21Z to 04:16:33Z PASSED (Aiken 581 checks 0 errors, foundation 15/15, inventory 186, imports 29, artifacts 30 manifest 77011d6b…, unit 9+1 deferred, smoke height 34 with 7 validators, integration 10/10). Strict log SHA-256 e9abb5fbbdd8e733b0ee6269c05ec09bfbe635f8ab11b6dbb0563d0064d4d3ec (76,411 bytes), build log e2271edd…, task log 2a450a98… (E03-T01 14/14), verified by the lead on the operator-local files. Earlier passing run on 16d273b (tree ac4bd2d6…) not reused: different tree. Ownership 13 E03 paths (re-run by lead). Teardown verified 04:16:48Z.",
  "review": "Lead review: closed x402 v2 exact/cardano:preprod/lovelace profile with header size, canonical base64, duplicate-key-safe parsing and fixed price/payTo; frozen 120 s quotes; payload wraps the wallet's signed attempt without constructing, signing or submitting; startLive fails closed. No blocking findings.",
  "findings": "Low: commerce relies on hoisted @x402/* and @types/node not declared in its package.json (lead dependency request in T02). Low: empty getAddress adapter.",
  "process": "E03 started the native devnet twice without an explicit lead window; acknowledged by the technical lead. Explicit coordinated window authorization is required before any future native devnet start.",
  "limitations": "No x402 payment, Preprod operation, facilitator call or script-payer evidence. G4 not claimed.",
  "consumers": [
    "E03-T02"
  ],
  "nextAction": "E03-T02 released."
}
```

```json
{
  "id": "E02-T02-COMPILER",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "raisedBy": "E02, PR #21 body (head b4fe947)",
  "finding": "Lead reproduction on b4fe947 in a clean detached checkout (npm ci, V1 built, `tsc -p off-chain/engine --noEmit`): 16 errors, all inside node_modules/@cardano-sdk/{core,crypto,util} declaration files (missing lodash/pouchdb/CML types, type-fest incompatibility); 0 errors in E02 source. With --skipLibCheck: 0 errors (esModuleInterop not needed).",
  "proposal": "Scaffold-equivalent library-check exception: E02 adds \"skipLibCheck\": true to its own off-chain/engine/tsconfig.json (E02-owned), matching the cardano-init scaffold off-chain/tsconfig.json. Third-party .d.ts files only; E02 sources stay under the lead base config strict mode. tsconfig.base.json unchanged; no @types/* additions or type-fest overrides, which would be unapproved dependency changes. Pending technical lead approval.",
  "consumers": [
    "E02-T02"
  ],
  "decision": "DECISION-E02-SKIPLIBCHECK"
}
```

```json
{
  "id": "REGISTRY-E04",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "requestedBy": "E04, PR #22 body",
  "change": "Registers 16 E04 paths (partition agrees): off-chain/gateway/migrations/001-initial.sql; off-chain/gateway/src/{auth,main,operations,owner-activity,reconcile,server,signer-ipc,signer-worker,store}.ts; verification/E04/{E04-T01,E04-T02,E04-T03}.test.mjs; verification/E04/{crash-harness,fixture-server,fixtures}.mjs. off-chain/gateway/package.json gains devDependency @types/node 22.20.8 (already locked); lock changes only packages[\"off-chain/gateway\"] (442 entries before and after); manifest lock hash refreshed. node:sqlite (D06 SQLite) is built into the pinned Node 22.22.0 without a flag (stability: experimental, prints a warning); no new third-party package.",
  "deferred": "Superseded by DECISION-E04-GATEWAY-DEPS.",
  "coordination": "E04 syncs develop after this PR merges, before PR #14 (CI0) lands; E04-T01 G3 strict needs an explicit lead window; target H24 2026-12-11T12:00Z (17:30 IST).",
  "consumers": [
    "E04-T01",
    "E04-T02",
    "E04-T03"
  ],
  "baseSha": "e8d5385a5ca49a236a3dcbd95c712a28b1087bff",
  "headSha": "3b3131ef6391fe7068ac3524849e25d6fb9814d8",
  "headTree": "cab0ea6f853d3d3e96d1c23b01726534730f9a73",
  "prNumber": 23,
  "mergedSha": "5020f407277aae4405894ec10368f9dcf87ecbe9",
  "mergedTree": "cab0ea6f853d3d3e96d1c23b01726534730f9a73",
  "mergedAtUTC": "2026-12-11T04:48:40Z",
  "tests": "Clean detached checkout, H1, Node 22.22.0/npm 10.9.4/Aiken 1.1.24/just 1.46.0/Yaci 0.12.0: npm ci, artifacts 30 (manifest 8027dc7f…), inventory 186, imports 29, audit unchanged, just build, foundation 15/15, V1+E02-T01+E03-T01 36/36 (log 0b00baf8…). Strict in the authorized exclusive window 2026-12-11T04:40:13Z to 04:47:29Z PASSED exit 0 (581 Aiken checks, integration 10/10, smoke height 35); log SHA-256 663e5729a085aab8602406ebe1995d2bff633f69fd97d0e3981ac93cbee82e2e (77,542 bytes). Merged tree equals tested tree (D11 reuse). Teardown verified.",
  "nextAction": "E04 syncs develop (npm ci) before PR #14; G3 strict needs an explicit lead window."
}
```

```json
{
  "id": "E06-T02-REVIEW",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "WAITING",
  "prNumber": 19,
  "headSha": "09ec86f83880124d1f8408db4f945244215a50f6",
  "review": "Lead code review of owner.ts/policy.ts: build, review, signTx(partial=true), owner-service assemble, wallet submit; re-read before build and before signing, STALE_STATE on change; submitted state never shown as effective; Set validation follows 04 (budget only decreases, never below spent, 0<cap<=budget, delegate != owner, merchant key != owner/delegate); Close payout principal+reserve to the owner enterprise address; no key storage. No blocking findings.",
  "findings": "Low: web hand-rolls bech32 encoding (testnetAddressFromHex) and CBOR UTxO parsing (outRefFromUtxoHex); prefer browser-safe V1/engine helpers when available. Low: merchant field should require an enterprise key address explicitly (validator refuses a stake part). Low: getUtxos is read twice (seed choice, then build inputs); rely on the owner service to reject a seed not among the inputs.",
  "nextAction": "E06 syncs develop (registry now includes verification/E06/E06-T02.test.mjs; npm ci required). Incoming PR #10/#20 changes touch strict trigger paths, so the synced head needs Sync checks, its browser suites (H3 operator evidence acceptable) and one strict run (H1 lead window recommended given the H3 WSL2 failures)."
}
```

```json
{
  "id": "CI0-REVIEW-R2",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "WAITING",
  "prNumber": 14,
  "headSha": "08c9567c88d298dc4631e346e61351c267f5c7ca",
  "status": "Round 2 posted 2026-12-11T04:12:58Z. Resolved: C2, C4, C5 (pins verified against tags), C6; C3 partial. Open: R1 High (head npm ci before trusted checks in the same job), R2 Medium (PR author id unchecked), R3 Medium (BOOTSTRAP_UNTRUSTED fallback can pass), R4 Low (persist-credentials). No Actions runs exist in the repository; org Actions policy unreadable with the lead token (technical lead to check as org admin). Bootstrap: fix R1-R3, local strict on latest develop, SETUP section 4 local-verified merge, trusted push run on develop, positive and negative canary PRs, ruleset requiring ci-required; CI0 PASSED only after those are verified.",
  "nextAction": "E07 corrected candidate."
}
```

```json
{
  "id": "DECISION-E02-SKIPLIBCHECK",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "approvedBy": "technical lead, 2026-12-11",
  "state": "PASSED",
  "decision": "Approve \"skipLibCheck\": true exclusively in off-chain/engine/tsconfig.json (E02-owned) to address the upstream @cardano-sdk/Mesh declaration incompatibilities reported in PR #21.",
  "rationale": "Lead reproduction on E02 head b4fe947: 16 tsc errors, all in node_modules/@cardano-sdk/{core,crypto,util} .d.ts files; 0 in E02 source; 0 with skipLibCheck. Matches the cardano-init scaffold off-chain/tsconfig.json setting.",
  "conditions": "Strict application-source checking (tsconfig.base.json strict) and all runtime validation retained. No root or base configuration change, no blanket suppression (no @ts-ignore/any-casting to silence errors), no unapproved dependency or @types additions or upgrades, no weakened tests. E02 implements it in its own session when it resumes; the lead does not touch the E02 worktree or implementation.",
  "consumers": [
    "E02-T02"
  ]
}
```

```json
{
  "id": "DECISION-E04-GATEWAY-DEPS",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "approvedBy": "technical lead, 2026-12-11",
  "state": "PASSED",
  "decision": "Architectural approval: off-chain/gateway may declare @warppact/engine 0.1.0 for E04-T02 and @warppact/commerce 0.1.0 for E04-T03, each subject to that task's existing predecessor gates. Neither dependency is introduced during E04-T01.",
  "conditions": "All DEP-E02 audit conditions preserved (no Mesh UTxORPC provider; restricted Blockfrost/Yaci providers or global fetch; no Mesh core/provider in browser entries; bundle checks). Restricted provider selection, signer isolation (privileged signer process, no engine-gateway import inversion) and browser import boundaries preserved. A renewed dependency reachability assessment of the audit findings on the gateway runtime path is required before live integration (G5) and before release (G8). This is architectural approval, not acceptance of unresolved exploitable vulnerabilities. Manifest and lock changes stay lead-owned and satisfy D11 (strict on the exact head).",
  "consumers": [
    "E04-T02",
    "E04-T03",
    "E07 release audit"
  ]
}
```

```json
{
  "id": "E04-T01",
  "revision": "WP-PLAN-R2",
  "owner": "E04",
  "host": "H1",
  "branch": "feat/e04-agent-gateway",
  "requirements": [
    "P0-06",
    "P0-10"
  ],
  "baseSha": "5020f407277aae4405894ec10368f9dcf87ecbe9",
  "headSha": "6a8c1972f0fd6823466074fd37ee5c27cf84d047",
  "headTree": "59efa8ad41846b835711d90a43d52e5091e7f21c",
  "prNumber": 22,
  "state": "PASSED",
  "mergedSha": "e8b1626118c76c44711fa0bd6fc20eee50229ac5",
  "mergedTree": "59efa8ad41846b835711d90a43d52e5091e7f21c",
  "mergedAtUTC": "2026-12-11T05:01:47Z",
  "tests": "E04 exclusive H1 window granted by the technical lead (develop frozen at 5020f40); E04 script refused unless head and clean tree matched. npm ci, just build, CARDANO_INIT_REQUIRE_DEVNET=1 just test 04:52:59Z to 05:00:07Z PASSED (581 Aiken checks, foundation 15/15, inventory 200, imports 38, artifacts 30 manifest 8027dc7f…, smoke height 34, integration 10/10); strict log SHA-256 0c83669cc445e51cce342495fea446b4324efaa85f3a5155cba929668a796c1b (77,029 bytes); E04-T01 41/41, log 648139b12663e2a0dc1fc4adfcb0f886fc3065d9bf1f00df91283217d7e00733. Artifacts read and hashed by the lead; teardown verified 05:00:24Z. Merged tree equals tested tree (D11 reuse).",
  "review": "Lead review: keyed token hashes with constant-time comparison and revocation; fixed principal grant; signer as separate process with one typed method, per-connection HMAC both ways, frame bound, timeout, account allowlist, per-account serialization, fail-closed without backend, private socket directory; HTTP body limit, strict JSON, Origin refusal for agent routes, one-time owner pairing with strict cookie; serve/signer fail closed until E04-T02. No manifest change; no engine/commerce import (DECISION-E04-GATEWAY-DEPS). No blocking findings.",
  "findings": "Low: agent tokens have no expiry (revocation only). Info: socket chmod after listen is safe only because the directory is private. Info: until E04-T02 the signer checks account and input only; amount/merchant policy comes from the backend and validator.",
  "g3": "NOT CLAIMED. Blocked on OS-user isolation verification: E04 fixes probe finding P1 (world-writable pid directory) in a progress-only change, lead re-reviews, and the human operator runs the probe as root on H1 with the dummy fixture key; required 12/12 PASS with platform, users/groups and script SHA-256.",
  "consumers": [
    "G3 (after isolation evidence)",
    "E04-T02 (needs G2 and G3)"
  ],
  "nextAction": "E04 posts the P1 fix; operator runs the isolation probe.",
  "correction": "2026-12-11: test count corrected from 40/40 to 41/41. The lead re-read log 648139b1… (# tests 41, # pass 41, # fail 0); the earlier figure came from a truncated excerpt. Reported by E04 in PR #24."
}
```

```json
{
  "id": "G3-ISOLATION-PROBE-REVIEW",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "prNumber": 24,
  "headSha": "d134063e0151a0fffec8dabc4e0d3b2d6fe3843d",
  "base": "e8b1626118c76c44711fa0bd6fc20eee50229ac5",
  "scriptSha256": "d15b338f616b5e6144207ad51a0b8df7c6b51e6ea7cdff0b7e4637cb95a93a21",
  "review": "Lead re-extracted the isolation-probe block from planning/progress/E04.md at d134063 with the documented awk command: SHA-256 matches. P1 resolved (accepted alternative to the sticky directory): run/ is root-owned 0755; root pre-creates each PID file and chowns it to its role user; cleanup signals a PID only if >1, owned by the expected user and running this run's probe path; survivors are reported. Privilege separation: root runs only shell tools (cp, chmod, chown, id, ps, pgrep, kill, rm) and never repository JavaScript, which runs only via sudo -u with env -i; three distinct non-root users enforced; agent must not be in the IPC group; dummy key, fixture backend, no chain or network; temporary directory removed. Local users checked read-only on H1: nobody (uid 4294967294), daemon (uid 1, IPC group daemon), _www (uid 70, not in daemon).",
  "findings": "Low L1: between `chmod 755 $ISO` and the signer-file chmods, ipc.key (per-run random) and the dummy delegate key are briefly world-readable; the signer has not started and the measured end state is unaffected; tighten in a later revision. Low L2: stray fence fragment (lines 124-126 of E04.md) renders as a bogus block; extraction unaffected. Info: P2/P3 platform limits recorded; macOS-only result.",
  "decision": "Approved for a single manual run by the human operator as root on H1 from a clean detached checkout of d134063. No agent executes sudo.",
  "acceptance": "failures: 0 with 12 PASS; post platform, users, IPC group, printed script SHA-256 (must equal d15b338f…) and full output on PR #24. G3 remains NOT CLAIMED until the lead reviews that evidence.",
  "operatorRun": {
    "by": "human operator (technical lead), H1, output file written 2026-12-11T05:18:37Z; no agent executed sudo",
    "commit": "d134063e0151a0fffec8dabc4e0d3b2d6fe3843d (clean detached checkout; npm ci and just build passed)",
    "scriptSha256": "d15b338f616b5e6144207ad51a0b8df7c6b51e6ea7cdff0b7e4637cb95a93a21 (printed by the script; matches review)",
    "result": "12/12 PASS, failures: 0, exit 0 (operator-reported), control=0. DENIED: agent reads delegate key, IPC secret, gateway database, token hashing key; agent connects to signer; agent reads signer and gateway environment; gateway reads delegate key; signer reads gateway database. ALLOWED: gateway reads IPC secret; gateway signs through socket; signer reads delegate key.",
    "platform": "Darwin 27.3.0 arm64",
    "users": "signer nobody (uid 4294967294); gateway daemon (uid 1); agent _www (uid 70); IPC group daemon",
    "outputLog": "$HOME/warppact-work/evidence/E04/isolation-d134063.log (operator-local), 1,864 bytes, SHA-256 0bc42546fb0f238498094f3372a5741098e57eb70e6c58a25e62a911ddc9169f; lead read the complete output. Two 'Terminated: 15' job notices are the cleanup signalling the role processes; no leftover-process warning; lead confirmed no probe process and no /Users/Shared/wp-e04-iso.* directory afterwards. node:sqlite ExperimentalWarning expected (D06)."
  },
  "limitations": "macOS H1 only; Linux not run. The two environment checks are best-effort on macOS (ps eww omits other users' environments). IPC group is the shared system group daemon (disposable probe only; production needs a dedicated IPC group). The agent's socket refusal comes from directory permissions; socket mode 0660 is not tested on its own. Fixture backend and dummy key: no real delegate key, no body-verifying backend (E04-T02). L1 brief secret-file exposure window before the signer starts (does not affect the measured end state)."
}
```

```json
{
  "id": "VERIFY-CONCERN-COMMERCE-RUNNER",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "BLOCKED",
  "reportedBy": "E04, planning/progress/E04.md at d134063",
  "concern": "`just test` reaches off-chain `vitest run --passWithNoTests`, which imports off-chain/commerce/tests/{profile,quote,client}.test.mjs. They use node:test: they execute on import but Vitest counts 0 tests, and a failing node:test file under Vitest still exits 0. Commerce test failures therefore do not fail `just test` or strict runs.",
  "impact": "Strict evidence since PR #10 did not gate the commerce unit tests. E03-T01 acceptance is unaffected because it relied on the explicit `node --test verification/E03/E03-T01.test.mjs` run (14/14). Any gate claiming commerce coverage through `just test` alone is insufficient.",
  "resolution": "No lead edit to E03, E06 or E07 files. Owners: E07 (CI0 run-verifications and root test orchestration must run verification/E0x node:test suites as a failing gate) and E03 (choose one runner for commerce tests, coordinated through E07). Until fixed, every acceptance including commerce must run the explicit node --test verification command.",
  "consumers": [
    "E07-T01 (CI0)",
    "E03-T02",
    "G4"
  ]
}
```

```json
{
  "id": "G3",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "producer": "E04-T01",
  "state": "PASSED",
  "evidence": [
    "E04-T01 PR #22 merged e8b1626118c76c44711fa0bd6fc20eee50229ac5 (tree 59efa8ad…): strict on exact head PASSED, log 0c83669c…; E04-T01 41/41, log 648139b1…",
    "OS-user isolation probe (G3-ISOLATION-PROBE-REVIEW): 12/12 PASS by the human operator on H1, script d15b338f…, output 0bc42546…",
    "PR #24 (probe correction and platform limits, progress-only) merged 770f3296c056d1beb93cef955b03f6145d57b95e at 2026-12-11T05:33:31Z; head c138d3c46f4de4d27a7875fb9babfc9f95d7f5ee, merged tree = head tree 2d4c09cc…; develop 625d6f4 ancestor; diff planning/progress/E04.md only; probe digest re-verified d15b338f…; no gateway/shared/tools/lock/manifest change since d134063; Docs checks passed (lead); Sync log d893570d… (inventory 201, build, E04-T01 41/41) verified by lead; no strict trigger path."
  ],
  "scope": "Qualifies the injected gateway boundary with verified fixtures (D09): scoped agent API, durable SQLite store, idempotency, concurrency, restart/ambiguity/rollback handling, separate signer process with authenticated IPC, and OS-user isolation on macOS.",
  "notCovered": "Real wallet engine (E04-T02, needs G2), real commerce (G4/G5), real delegate key and body-verifying signer backend, Linux isolation, any devnet or Preprod WarpPact transaction.",
  "outstandingConcerns": "VERIFY-CONCERN-COMMERCE-RUNNER (does not affect G3: gateway tests ran via explicit node --test).",
  "pending": "None for G3.",
  "consumers": [
    "E04-T02 (also needs G2)",
    "E05-T02/T03 per plan",
    "E07"
  ],
  "passedAtUTC": "2026-12-11T05:33:31Z",
  "conditions": "Platform limitations retained (macOS H1 only; Linux not run; environment checks best-effort on macOS; shared daemon IPC group; socket mode not independently tested; fixture backend and dummy key). L1 is NOT dismissed: before any real signer integration (E04-T02 real delegate key/backend), secret files (IPC secret, delegate key, token pepper) must be created with restrictive permissions from creation (umask 077 or open with mode 0600/0640 before any write; no world-readable window), with a test proving it.",
  "dependents": "Per plan 07 DAG: E04-T02 needs G3 and G2 -> G3 edge satisfied, still WAITING on G2 (E02-T03). E02-P needs E02-T02, E07-D and E04-T01 -> E04-T01 edge satisfied, still WAITING on E02-T02 and E07-D. No task is newly fully released. Optional non-blocking G3 handoff: E05-T02 and E06-T02 may exercise scoped reads, permissions and status against the merged gateway with its explicit test adapter (endpoint/schema at 770f329)."
}
```

```json
{
  "id": "E06-T02-MERGE",
  "revision": "WP-PLAN-R2",
  "owner": "E06",
  "prNumber": 19,
  "state": "RECORDED",
  "mergedSha": "625d6f4cd066f14e6215fa88503774dd056de1af",
  "mergedAtUTC": "2026-12-11T05:18:01Z",
  "mergedBy": "Dimank92",
  "note": "Merged on the E06/E07 operator side. Per the technical lead's instruction, E06 and E07 are handled by that operator; the lead session did not review this merge's final evidence and records the fact only. Changed paths: off-chain/web/*, verification/E06/*, planning/progress/E06.md (no strict trigger path)."
}
```

```json
{
  "id": "REGISTRY-E05",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "requestedBy": "E05, PR #25 (head da50725)",
  "approvedBy": "technical lead, 2026-12-11",
  "state": "READY_FOR_REVIEW",
  "change": "Registers 10 E05 paths (partition agrees; 257 entries, 0 mismatches): off-chain/sdk/src/{client,errors,stdio-server,tools}.ts, off-chain/sdk/examples/purchase.mjs, verification/E05/{E05-T01,E05-T02,E05-T03}.test.mjs, verification/E05/fixture-gateway.mjs, verification/E05/E05-T03-transcript.md. off-chain/sdk/package.json: dependency @modelcontextprotocol/sdk 1.26.0, devDependency @types/node 22.20.8 (both already locked). types [\"node\"] in off-chain/sdk/tsconfig.json is approved but is E05's own file; E05 implements it.",
  "lockVerification": "Independent lead refresh (npm install --package-lock-only --ignore-scripts): 442 entries before and after; no version, resolved or integrity change. Changed: packages[\"off-chain/sdk\"] plus exactly 78 entries whose only change is removal of dev:true. All 78 are inside the @modelcontextprotocol/sdk runtime dependency closure (95 packages; the other 17 were already non-dev); none outside it. Cause: MCP SDK was previously only a root devDependency and is now a runtime dependency of @warppact/sdk, so npm reclassifies its closure as production. Manifest lock hash refreshed (manifest b11608d4…).",
  "auditPaths": "Full audit unchanged (2 critical, 7 high, 9 moderate). Production-only audit before 0/2/5, after 0/3/6. Added to the production path: @modelcontextprotocol/sdk 1.26.0 high (GHSA-22jm-h49p-29qw experimental tasks; GHSA-46jr-4wx8-v453 and GHSA-f897-62hf-6gxq HTTP server request/body limits; GHSA-rvq5-wwqv-78pq bearer auth audience; GHSA-6prh-2h8m-c8cw HTTP client/OAuth redirects; GHSA-6qxp-vccf-f47h OAuth client) and @hono/node-server moderate (GHSA-rmxm-3fg6-px4f serveStatic; used by MCP HTTP transports). zod: the vulnerable copy is node_modules/@x402/core/node_modules/zod 3.25.76 (dev-only, E03 commerce path), not in the MCP closure; MCP resolves the root zod 4.6.7 (>= fixed 4.6.6). undici and @fastify/busboy highs are pre-existing and outside the MCP closure.",
  "conditions": "Retain MCP SDK 1.26.0 under the foundation dependency freeze; no upgrade to 1.32.2 without a separate reviewed dependency decision. Stdio transport only; no MCP HTTP/streamable-HTTP or SSE transport; no OAuth client or server; no bearer-auth middleware; no experimental taskStore or task capabilities; one isolated MCP server/transport instance per client process; scoped gateway credentials only. Static assessment: none of the listed advisories is reachable under these conditions. Reachability must be verified (imports limited to stdio/server modules, no task capability, test asserting forbidden modules are not loaded) before E05-T02 acceptance, G6 and release. Any reachable high or critical vulnerability blocks the affected integration.",
  "sequencing": "Lands after PR #24 merges and G3 is recorded PASSED; strict (D11) on the lead PR head required. Then E05 syncs once against the resulting develop and requests its exclusive H1 devnet window.",
  "consumers": [
    "E05-T01",
    "E05-T02",
    "E05-T03",
    "G6"
  ]
}
```

```json
{
  "id": "E05-T01",
  "revision": "WP-PLAN-R2",
  "owner": "E05",
  "host": "H2 (strict on H1 exclusive window)",
  "state": "PASSED",
  "pr": "#25",
  "head": "7620307f1f08f5212047989fd5967f9c897d78cf",
  "tree": "49705fce49539c3f49e05c989f9a20b52737a895",
  "base": "dec4d22ac1e5c7860b8d7190fa83565ed3d399e9",
  "merged": "448082f2faa7cb481f9c591046d00ceb6ca54793",
  "mergedAtUTC": "2026-12-11T05:56:33Z",
  "mergedTreeEqualsHead": true,
  "evidence": [
    "Strict on exact head (H1 exclusive window 05:46:05Z-05:53:24Z, exit 0): log strict-7620307.log 78,174 bytes SHA-256 7d899ed59c8c63cb1c4f550f6992aa6d47f4b4a9201d455804cfdd87de58fe12 (hash verified by lead); Aiken 581/0, foundation 15/15, inventory 205, imports 40, artifacts 30 (manifest b11608d4…), devnet integration 10/10.",
    "Task test node --test verification/E05/E05-T01.test.mjs 20/20 and V1 conformance 11/11: Sync log sync-abd9057.log SHA-256 56d58b15521f0dae70a7116c7dc37ad63b3ea07fa22e8519709ac8d7c9507fe1, run on abd9057 (tree d25a3b09…). Reuse basis disclosed: not identical tree; the only difference abd9057->7620307 is planning/progress/E05.md, which no SDK source, test or fixture reads (lead-verified). Accepted by the lead on that basis; not re-run.",
    "Ownership: 7 E05 paths, base/head check passed (lead, read-only from E05 worktree). SDK imports only @warppact/v1 and its own modules."
  ],
  "scope": "Fixture-only SDK evidence. No live gateway, provider, chain transaction or gate claimed.",
  "released": "E05-T02 (sole predecessor E05-T01) under REGISTRY-E05 conditions: stdio only; no HTTP/streamable-HTTP/SSE; no OAuth client/server or bearer-auth middleware; no experimental taskStore/tasks; one server/transport instance per client process; scoped credentials only; @modelcontextprotocol/sdk 1.26.0 (no 1.32.2 without a separate decision); reachability proof required before T02 acceptance, G6 and release; any reachable high/critical blocks integration.",
  "followUp": "E05 updates planning/progress/E05.md (strict PASSED) in its next increment."
}
```

```json
{
  "id": "HANDOFF-B09-E02-E03",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "kind": "single-writer model handoff (B09: transfer one writer)",
  "authorizedBy": "technical lead, 2026-12-11",
  "reason": "Codex quota exhausted for E02 and E03.",
  "transfer": "Previous Codex writers for E02 and E03 are stopped by the lead. Claude Code continues as the sole writer under the same executor identities, branches, worktrees, ownership boundaries and assignments. At no time may both writers be active on a branch or worktree.",
  "checkpoint": {
    "E02": {
      "branch": "feat/e02-wallet-engine",
      "worktree": "$HOME/warppact-work/wt/E02",
      "localHead": "b4fe94703f22e65012b2f97dc49ce5572e12c1cb",
      "remoteHead": "b4fe94703f22e65012b2f97dc49ce5572e12c1cb",
      "pr": "#21 (draft)",
      "workingTree": "0 staged, 2 modified, 3 untracked files present and preserved (counts only; not inspected by the lead)"
    },
    "E03": {
      "branch": "feat/e03-x402-commerce",
      "worktree": "$HOME/warppact-work/wt/E03",
      "localHead": "637d9f8e13ff6c69d6837bad2125c1b883aa9d5f",
      "remoteHead": "637d9f8e13ff6c69d6837bad2125c1b883aa9d5f",
      "pr": "none open (E03-T01 merged via #10)",
      "workingTree": "clean"
    }
  },
  "preservation": "All commits, staged and uncommitted work, PRs and progress records are preserved; no reset, stash, clean, rebase, force-push or reimplementation of completed work. The replacement writers reconcile their own local checkpoints (progress record, branch, worktree state) before implementing and resume from the last evidence-backed checkpoint.",
  "unchanged": "Dependency decisions (DEP-E02 audit conditions, DECISION-E02-SKIPLIBCHECK, DECISION-E04-GATEWAY-DEPS, REGISTRY-E05), acceptance gates, D11 tiers, ownership, devnet window rule (explicit lead authorization before any native devnet startup) and lead-only merge authority are unchanged.",
  "notAffected": "E04, E05 (active), E06 and E07 (managed by the E06/E07 operator) are not interrupted."
}
```

```json
{
  "id": "DEP-E02-3",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "requestedBy": "E02, PR #21 (head 7895858), optional lead decision",
  "approvedBy": "technical lead, 2026-12-11",
  "state": "READY_FOR_REVIEW",
  "change": "off-chain/engine/package.json: add @meshsdk/common 2.0.1 and @meshsdk/transaction 2.0.1 (both already locked). @meshsdk/core 2.0.1 stays declared until E02's imports no longer reference it (removing it first would break develop's engine build); its removal goes in the next scheduled lock change, not a separate strict run.",
  "lockVerification": "442 entries before and after; only packages[\"off-chain/engine\"] changes; no version, resolved, integrity or dev-flag change (the scaffold off-chain workspace still depends on @meshsdk/core). Manifest lock hash refreshed.",
  "reason": "DEP-E02 conditions were met on paper (no UTxORPC provider instantiated; fetch-based reads), but importing @meshsdk/core loads @meshsdk/provider -> @utxorpc/sdk -> @connectrpc/connect-node -> npm undici (high) and @fastify/busboy (high) at module load inside the gateway and owner-service processes. The @meshsdk/transaction closure (151 packages) and @meshsdk/common closure (9) contain none of the flagged packages; @meshsdk/common provides customNetwork and networkConfig. Removing the load path is cheaper and stronger than proving non-reachability at G5/G8.",
  "e02Requirements": "After this merges: E02 syncs once, switches engine imports to @meshsdk/transaction, @meshsdk/common and @meshsdk/core-cst only (no @meshsdk/core or @meshsdk/provider import anywhere in off-chain/engine/src), and adds a test proving @meshsdk/provider and npm undici are not loaded by the engine (and gateway) entry points. Then E02 runs its final D11 strict on that synced head in an exclusive H1 window granted by the lead.",
  "unchanged": "All DEP-E02, DEP-E02-2 and DECISION-E04-GATEWAY-DEPS conditions remain, including the renewed reachability assessment before G5 and G8.",
  "chromiumH1": "Approved pinned Playwright Chromium on H1: already present when the lead checked (installed 2026-12-11 06:26Z). Matches the locked Playwright 1.58.2: revision 1208, Chrome for Testing 145.0.7632.6, installer completion and dependency-validated markers present. Not verified against a publisher signature: ad-hoc signed (no Team ID), codesign --strict fails ('code has no resources'), typical for Chrome for Testing; Playwright publishes no download hashes. Test-only use (verification/E02/owner-browser.test.mjs).",
  "consumers": [
    "E02-T02",
    "E04-T02",
    "G2",
    "G5",
    "G8"
  ]
}
```

```json
{
  "id": "E02-T02",
  "revision": "WP-PLAN-R2",
  "owner": "E02",
  "host": "H1",
  "writer": "Claude Code (B09 handoff)",
  "state": "PASSED",
  "pr": "#21",
  "head": "3a6a39d2c229c6f93630a7be3f25de80e7aa76ba",
  "tree": "3cd7005b1de21723e9c355d91d719f60cdd221ca",
  "base": "e85c6efe32757edecfadd71da6391be800312efa",
  "merged": "f1a302d42bc6444809149b7d99342360b7c8f709",
  "mergedAtUTC": "2026-12-11T07:03:11Z",
  "mergedTreeEqualsHead": true,
  "evidence": [
    "Strict on exact head in lead-released exclusive H1 window (06:54:03Z-07:01:18Z, exit 0): log 77,016 bytes SHA-256 71aa4ce7003446399119082d1dc57b85ea8c1017ea5d324ae5bcf4a239067dbd, build log 34d53cec… (hashes verified by lead); Aiken 581/0, foundation 15/15, inventory 218, imports 50, artifacts 30 (manifest b9a7c00f…), smoke height 35, integration 10/10; teardown verified.",
    "Sync + task tests reused (not re-run): log SHA-256 cf96955472f27b6bbe38817f83f70059fded5fe499ea69da3e282e00a87e1ddc: artifacts, inventory, ownership, imports, diff check, build exit 0; E02-T02 + owner-browser 45/45, 0 skipped, including the Chromium WebCrypto Ed25519 runtime case and the Mesh provider / npm undici load-path test. Disclosure: the log does not record its commit; it completed 28s after 3a6a39d was committed (consistent with pre-commit checks on the staged change). Exact-tree identity is not provable from the log; accepted by the technical lead with the exact-head strict run and a clean worktree at 3a6a39d.",
    "Ownership: 19 E02 paths, base/head check passed (lead, read-only from E02 worktree). Engine src imports only @meshsdk/common, @meshsdk/transaction, @meshsdk/core-cst (DEP-E02-3 satisfied)."
  ],
  "scope": "Local fixtures and fake Blockfrost chain only. No WarpPact transaction submitted on any chain. G1, G2, E02-P and live/Preprod behaviour not claimed.",
  "carried": [
    "Engine-restart limitation: observe(txId,stateRef) carries no validity, so after an engine restart an expired attempt appears as unseen or conflicting, not expiredUnspent; E04 keeps the reservation (fail-safe) until a conflicting spend or manual reconciliation. Changing this needs a V1 interface decision.",
    "Unused @meshsdk/core declaration in off-chain/engine/package.json: removal scheduled for the next lead lock change.",
    "Yaci /mempool and /blocks/{hash}/previous support probe: E02-T03."
  ],
  "dependents": "Per plan 07 DAG: E02-P (E02-T02 satisfied; WAITING on E07-D); E07-D (WAITING on G1 and E07-T02). Nothing newly fully released.",
  "followUp": "E02 commits its planning/progress/E02.md record as a docs-only increment."
}
```

```json
{
  "id": "CI0-R5-CHROMIUM-INTEGRITY",
  "revision": "WP-PLAN-R2",
  "owner": "lead (evidence); E07 (implementation)",
  "state": "WAITING",
  "checkedAtUTC": "2026-12-11",
  "finding": "PR #14 fast job runs 'playwright install --with-deps chromium' without hash verification (conflicts with the verified-downloads requirement).",
  "publisherDigest": "Playwright publishes no browser digests (browsers.json has revision/version only; Chrome for Testing JSON index has url/platform only). For Playwright 1.58.2 / revision 1208 / Chrome for Testing 145.0.7632.6, cdn.playwright.dev/builds/cft/145.0.7632.6/linux64/* 307-redirects to Google's storage.googleapis.com/chrome-for-testing-public bucket. Google Cloud Storage object metadata (independent of Playwright) publishes size, MD5 and CRC32C, not SHA-256 and not signed.",
  "leadVerification": {
    "chrome-linux64.zip": {
      "googleSize": 175440843,
      "googleMd5": "LA7HK/xlhLVUAoauiyGBcg==",
      "googleCrc32c": "TdQRLw==",
      "generation": "1768358510410016",
      "downloadedSize": 175440843,
      "downloadedMd5": "LA7HK/xlhLVUAoauiyGBcg==",
      "sha256": "b5e3195041af345a668d110f5daf5581961fa3608626ea588c97dd0fe81c4e38"
    },
    "chrome-headless-shell-linux64.zip": {
      "googleSize": 116288461,
      "googleMd5": "4krD50Uqqx5NuHHxwVMYDg==",
      "googleCrc32c": "1Gb17w==",
      "generation": "1768358543170116",
      "downloadedSize": 116288461,
      "downloadedMd5": "4krD50Uqqx5NuHHxwVMYDg==",
      "sha256": "2536e97d8f410df0394b3e7c4252e88ce9f239f04f3af4e247a26caf45baf49e"
    }
  },
  "limitation": "The only independent publisher digest is GCS MD5/CRC32C metadata (MD5 is not collision resistant; metadata is not a signature). The SHA-256 pins are lead-derived from bytes whose size and MD5 match Google's metadata.",
  "approach": "Bounded reviewed alternative: E07 downloads the needed archive(s) from the fixed storage.googleapis.com/chrome-for-testing-public/145.0.7632.6/linux64/ URL, verifies the pinned SHA-256 with sha256sum -c, unpacks into PLAYWRIGHT_BROWSERS_PATH in Playwright's expected layout, asserts the executable path, and installs OS packages via signed apt (playwright install-deps chromium or explicit list). A test asserts no unverified 'playwright install <browser>' remains. Any Playwright upgrade requires new pins and lead review."
}
```

```json
{
  "id": "VERIFY-CONCERN-E04-ECONNRESET",
  "revision": "WP-PLAN-R2",
  "owner": "E04",
  "state": "PASSED",
  "reportedBy": "E07 on PR #14 (2026-12-11)",
  "concern": "verification/E04/E04-T01.test.mjs:542-553: asynchronous 'read ECONNRESET' race on the rogue client socket after its subtest resolves; may surface as a flaky failure on Linux CI.",
  "impact": "E04-T01 acceptance (PR #22, 41/41 strict on H1) is not reopened. Blocks CI0 only if it makes the live ci-required run flaky; then E04 fixes it in its own branch (handle the socket error/close before the subtest resolves) under D11.",
  "consumers": [
    "CI0",
    "E04-T02"
  ],
  "resolution": "PR #33 (issue #30) merged 5531ffe40e3349fef20ce528429336e4ebc8afc7 at 2026-12-11T09:30:34Z; head 7daa3d1d87a043f7a5d22f33f2fba1278c4439e1, merged tree = head tree 87c1a1af…. Test-only (verification/E04/E04-T01.test.mjs + progress). Fixes: order-independent duplicate-intent and concurrent_limit assertions (one creator/one fulfilled, one signature, one send, one row); rogue server tolerates only ECONNRESET/EPIPE and fails on any other error code, waits for both peers, destroys them in t.after; wrongly started workers are closed. No assertion removed, no test skipped.",
  "evidence": "Lead-verified log hashes: 20/20 consecutive runs on exact head, 41/41 each, 0 uncaughtException (0179bebabed91147f28ad75d3a6e80c383bc4e7503b62bf238e8d3a02a314b27); 60-run stress incl. reversed order, injected reset, CPU load, 0 failures (655f39eeca025866e30b47f014078a896033fa6636ef021833b251d43cb0712a); merged-tree Sync checks (ccc61c4c158ed28cecc1e29ad1b0e5056fc91d16274027d20a23546f329c3034). Lead: ownership 2 E04 paths, diff check, gitleaks. Commit tier; strict not required (no trigger path in diff; incoming develop changes were PR #32's strict-verified changes).",
  "limitation": "Not yet confirmed on Linux; first Linux confirmation is PR #29's Actions run after sync. The 50 ms delay in 'signer: one signature at a time per account' is unchanged."
}
```

```json
{
  "id": "DEP-E03",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "requestedBy": "E03 for E03-T02",
  "approvedBy": "technical lead, 2026-12-11",
  "state": "READY_FOR_REVIEW",
  "change": "off-chain/commerce/package.json: dependencies @x402/core 2.26.0 and @x402/cardano 2.26.0 (both already locked); devDependency @types/node 22.20.8; scripts.test = 'node --test' (existing declarations and scripts preserved). Batched: removal of the unused @meshsdk/core 2.0.1 declaration from off-chain/engine/package.json (DEP-E02-3 follow-up; engine src no longer imports it since PR #21). No version upgraded.",
  "lockVerification": "442 entries before and after; no version, resolved or integrity change. Changed: packages[off-chain/commerce], packages[off-chain/engine], and 14 entries whose only change is removal of dev:true. All 14 are exactly the @x402/core + @x402/cardano runtime closure (14 packages); none outside. Cause: x402 was previously only a root devDependency and is now a runtime dependency of @warppact/commerce. @meshsdk/core stays installed and production-classified through the scaffold off-chain workspace; verification/E02 tests that import it resolve from root as before. Manifest lock hash refreshed (manifest a6c6e417…).",
  "auditPaths": "Full audit unchanged (2 critical / 7 high / 9 moderate). Production-only 0/3/6 -> 0/6/6. Newly on the production path, one root cause: zod 3.25.76 nested at node_modules/@x402/core/node_modules/zod (GHSA-mrhx-c7xc-m3w5, memory exhaustion validating oversized constrained collections, fixed in 4.6.6), surfacing as @x402/core and @x402/cardano high. The root zod 4.6.7 used by MCP is unaffected. Fix requires @x402/* >= 2.34.0, which is a separate reviewed dependency decision (not made here).",
  "conditions": "F0 condition retained and now load-bearing: E03 must bound remote payment terms and payloads (byte length, collection counts, string lengths) before any x402/zod parse, as off-chain/commerce/src/profile.ts does for E03-T01 (MAX_SUPPORT_BYTES 65536, header length cap, kinds <= 16, 256-char strings). E03-T02 acceptance requires: every x402 parse/verify entry point reachable from merchant or facilitator input is preceded by these bounds, with negative tests for oversized inputs. Recheck before G4, G5 and release; any reachable high/critical blocks the affected integration.",
  "testPropagation": "See PR evidence: npm test --workspace @warppact/commerce runs node --test and exits non-zero on a failing test (lead negative check in a scratch checkout).",
  "ci0Coordination": "Lands before E07's final CI0 sync (PR #29 must resync anyway for R6 and the E04 test fix), so CI0 strict runs once on the resulting develop.",
  "consumers": [
    "E03-T02",
    "E03-T03",
    "G4",
    "G5",
    "G8",
    "E02-T02 (engine manifest)"
  ]
}
```

```json
{
  "id": "E05-T02",
  "revision": "WP-PLAN-R2",
  "owner": "E05",
  "state": "PASSED",
  "pr": "#31",
  "head": "8b59565a615aab5d5c0cf9120632936972875505",
  "tree": "f0d3d202faf033c90a45bbf8c1db1cfbe2392a23",
  "base": "f1a302d42bc6444809149b7d99342360b7c8f709",
  "merged": "1d0c07c814e6596ffdd34399f8fa7ebc9011bb55",
  "mergedAtUTC": "2026-12-11T09:20:00Z",
  "mergedTreeEqualsHead": true,
  "evidence": [
    "Commit-tier evidence reused: log commit-t02.log SHA-256 ed60758f7153bc79217a1eb5d426c97117fc796714840003163189ef35e4272a (hash verified by lead): just build, V1 11/11, E05-T01 20/20, E05-T02 25/25, 0 skipped, imports 52, inventory 222. Ran on code tree bd464ac (35e60a4); head differs only in planning/progress/E05.md (lead-verified).",
    "Lead: ownership 7 E05 paths (base/head from E05 worktree), diff check, gitleaks over new commits.",
    "Strict NOT_RUN: not required by D11 (no strict trigger path in diff; E05-T02 is not a strict task)."
  ],
  "scope": "Fixture-only stdio MCP server, tools and launcher example. No live gateway or chain claims.",
  "dependents": "E05-T03 remains gated by G5 (E04-T03).",
  "mcpDisposition": {
    "advisory": "GHSA-22jm-h49p-29qw (experimental tasks not tied to the creating session), @modelcontextprotocol/sdk >=1.24.0 <1.32.0; installed 1.26.0",
    "moduleLoading": "server/index.js imports ExperimentalServerTasks and experimental/tasks/helpers at module load; loading is confirmed.",
    "behaviourReachability": "NOT REACHABLE under the implemented configuration: (1) Protocol registers tasks/get, tasks/result, tasks/list and tasks/cancel handlers only when a taskStore option is supplied; createAgentServer supplies none (shared/protocol.js ~37-150). (2) Server capabilities are exactly {tools:{}} with no tasks entry; no tool declares task execution. (3) For a request carrying params.task, Protocol calls assertTaskHandlerCapability before the handler (shared/protocol.js 357-363), which throws without capabilities.tasks.requests.tools.call, so a task-augmented wallet_pay never reaches the gateway. E05-T02 tests assert: task methods -> -32601; task-augmented wallet_pay rejected with 0 gateway requests; no HTTP, SSE, auth or task-store module loaded; server sources import only stdio, server and types modules.",
    "otherMcpAdvisories": "HTTP transport, bearer-auth, HTTP-client/OAuth advisories require modules that are not loaded (asserted by the reachability test).",
    "conditions": "Disposition holds only while: stdio transport only; no taskStore; no tasks capability; one server/transport per process; the reachability and import tests remain. Any change to these requires a new lead review. Recheck at G6 and release. No upgrade to 1.32.2 without a separate reviewed decision."
  }
}
```

```json
{
  "id": "LEAD-RUNNER-SCOPE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "requestedBy": "E03 (PR #34 strict failure, comment 7617032515)",
  "approvedBy": "technical lead, 2026-12-11",
  "state": "READY_FOR_REVIEW",
  "problem": "E03-T02 strict on 4f7685a failed: the scaffold script 'vitest run --passWithNoTests' scans nested off-chain/commerce/tests/*.test.mjs (node:test files); Vitest 2.1.9 cannot resolve the Node 22 node:sqlite builtin imported by merchant.test.mjs. Strict log 25e145e9… (E03, operator-local).",
  "change": "off-chain/package.json scripts.test: 'npm run bundle-blueprint && vitest run --passWithNoTests' -> 'npm run bundle-blueprint && vitest run --dir src --passWithNoTests'. No other change; package-lock.json and shared/v1/manifest-v1.json unchanged (verified).",
  "scope": "Vitest now collects exactly off-chain/src: contract.test.ts, settings.test.ts, contract.integration.test.ts (devnet-dependent; still run by devnet/scripts/devnet-test.sh via off-chain/Justfile test). The only files dropped from Vitest discovery are off-chain/commerce/tests/{client,profile,quote}.test.mjs, which are node:test files that Vitest counted as 0 tests and could not fail (VERIFY-CONCERN-COMMERCE-RUNNER).",
  "commerceTests": "Commerce tests run under node:test via 'npm test --workspace @warppact/commerce' (DEP-E03; failures exit non-zero). Until E07's PR #29 merges (its off-chain/Justfile runs off-chain/*/tests/**/*.test.mjs under node --test), 'just test' on develop does not run commerce tests, so E03 acceptance and lead PR checks MUST run 'npm test --workspace @warppact/commerce' explicitly and record its result.",
  "ci0Compatibility": "PR #29 does not modify off-chain/package.json; its off-chain/Justfile test recipe calls 'npx vitest run --passWithNoTests src' directly and then node --test for package tests, so it is unaffected and needs no extra change. No conflict expected when E07 syncs.",
  "consumers": [
    "E03-T02",
    "CI0",
    "E07-T01"
  ]
}
```

```json
{
  "id": "H1-WINDOW-POLICY-2026-12-11",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "approvedBy": "technical lead, 2026-12-11",
  "state": "PASSED",
  "policy": "Exclusive H1 strict windows for E03-T02 (PR #34) and CI0 (PR #29) are serialized. If both final synced heads are ready at the same time, CI0 goes first (it unlocks E01-T03 -> G1 -> E07-D -> E02-P). If E03 is ready first, it is granted its window without waiting for E07. develop is frozen for the duration of each strict run; evidence is reused where D11 permits and only mandatory or affected checks are rerun.",
  "commerceRequirement": "Explicit 'npm test --workspace @warppact/commerce' remains mandatory in every acceptance and lead PR check until PR #29's aggregate test orchestration is merged and its live CI run is verified.",
  "h4": "H4 is being provisioned as an independent verification support host. No capacity allocated until its eligibility and readiness are confirmed; E06/E07 ownership unchanged."
}
```

```json
{
  "id": "E03-T02",
  "revision": "WP-PLAN-R2",
  "owner": "E03",
  "host": "H1 (Claude Code writer, B09 handoff)",
  "state": "PASSED",
  "pr": "#34",
  "head": "d5529c23f62c79c0c6f1b15fdfb94e02b6f2658f",
  "tree": "f5f7e4d94f36cab4f48bf0c226c14507a4d11662",
  "base": "5974d7455fa0d310d9b7afb8d46af449f9fa1cf2",
  "merged": "e2bbeddeba926dbd1f25a4664e49024930d46a5c",
  "mergedAtUTC": "2026-12-11T10:43:05Z",
  "mergedTreeEqualsHead": true,
  "evidence": [
    "Strict on exact head in lead-released exclusive H1 window (10:30:35Z-10:37:53Z, exit 0, develop frozen): log 70,423 bytes SHA-256 bc133965df988d2d50282b60073f3f1e40dbafb7e81fac93e63fff9c708230ce (verified by lead); Aiken 581/0, inventory 230, imports 57, artifacts 30, devnet smoke height 35, scaffold integration 10/10; clean teardown.",
    "Explicit commerce node:test (LEAD-RUNNER-SCOPE requirement): npm test --workspace @warppact/commerce 39/39, log 69b0669629c014438391104294df4aa49e21930fb6fd854f93e5eb672eb5702d; V1 + E03-T01 + E03-T02 50/50, log dca292c20f5e507d31b4e8e3968ed341e85c9c9dd7fec9290d7901174319b90c (hashes verified by lead, same head).",
    "Earlier failed strict on 4f7685a (log 25e145e9…) preserved; cause fixed by LEAD-RUNNER-SCOPE (PR #35).",
    "Lead: ownership 14 E03 paths, diff check, gitleaks."
  ],
  "dep_e03_bounds": "Lead verified all x402/zod entry points in off-chain/commerce/src receive bounded input: merchant HTTP GET-only, no body, duplicate payment headers rejected, PAYMENT-SIGNATURE <= 65536 base64 chars; normalizeProof: closed keys, transaction <= 43692 chars / 32768 bytes, nonce via V1 schema, strings <= 256, terms checked against stored quote, before PaymentPayloadSchema.safeParse; inspectProof: same payload bounds before decodeCardanoTransaction; parsePaymentRequired: header <= 16384, closed keys, exactly one offer validated by V1 schema, before PaymentRequiredSchema.safeParse; remote responses <= 65536 bytes (declared and streamed). Negative tests cover oversized header, transaction, nonce, payTo, facilitator body and support document. Condition satisfied for E03-T02; upstream zod advisory remains open, recheck at G4, G5 and release.",
  "scope": "Fixture-backed merchant/facilitator and scaffold devnet only. No script-funded x402 purchase, public facilitator probe, Preprod transaction, signer use or G4 claimed.",
  "dependents": "Per plan 07: E03-P needs E03-T01, E03-T02 and E02-P (WAITING on E02-P); E03-T03 needs E03-T02, E03-P and G2 (WAITING). Nothing newly fully released."
}
```

```json
{
  "id": "CI0-PR29-MERGED",
  "revision": "WP-PLAN-R2",
  "owner": "E07",
  "gate": "CI0",
  "state": "IN_PROGRESS",
  "pr": "#29",
  "supersedes": "#14",
  "head": "94ee8bb7c9152f86ec131ce15baa9f19f9dd73ad",
  "tree": "294e7f2851526a459bd64fc0d817753615d14ba8",
  "base": "e2bbeddeba926dbd1f25a4664e49024930d46a5c",
  "merged": "ed23984c6b75e6ebd493ab15f5197242af8d7524",
  "mergedAtUTC": "2026-12-11T11:28:30Z",
  "mergedTreeEqualsHead": true,
  "evidence": [
    "Lead strict on H1 (clean checkout, exclusive window, develop and head frozen): just build && CARDANO_INIT_REQUIRE_DEVNET=1 just test, 11:11:56Z-11:19:35Z, exit 0; log 90,819 bytes SHA-256 b2f8efdb393a36b91def7297296cd97b68d21c6ffe3aff21538bbb1637cb649b; Aiken 581/0, foundation 15/15, inventory 236, imports 57, artifacts 30 (manifest a6c6e417...), scaffold unit 9 + 1 deferred, workspace node:test 39/39 (now collected by strict), devnet height 36, integration 10/10, clean teardown.",
    "Lead on same built tree: E07-T01 10/10 via symlinked TMPDIR (R6 test included); explicit commerce 39/39; ownership 12 E07 paths; diff check; gitleaks.",
    "R6 RESOLVED: all four main guards compare realpathSync of import.meta.url and argv[1]; only planning/progress/E07.md changed after reviewed fix b22c755d.",
    "Live PR runs 48766565433 (b22c755d+e2bbedd) and 48770580924 (94ee8bb7): classify, fast (238/238), strict success on Linux; ci-required failed closed on BOOTSTRAP_UNTRUSTED as designed (develop lacked trusted scripts)."
  ],
  "remaining": [
    "Trusted push run on develop ed23984 green including ci-required",
    "Positive canary PR passes ci-required",
    "Negative canary PR fails ci-required",
    "Technical lead configures ruleset requiring ci-required on develop; lead verifies enforcement",
    "Then CI0 PASSED and E01-T03 released"
  ],
  "freeze": "develop frozen until CI0 bootstrap integration completes (technical lead instruction)."
}
```

```json
{
  "id": "VERIFY-CONCERN-E04-ECONNRESET-LINUX",
  "revision": "WP-PLAN-R2",
  "owner": "E04",
  "state": "PASSED",
  "related": "PR #33",
  "evidence": "GitHub Actions Linux runs 48766565433 and 48770580924 fast job: E04-T01 duplicate-intent, concurrent_limit and impostor-socket tests ok, 0 uncaught exceptions. Linux verification limitation recorded for PR #33 is cleared."
}
```

```json
{
  "id": "HANDOFF-E06-H3-H4",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "RECORDED",
  "approvedBy": "technical lead, 2026-12-11",
  "change": "E06 writer moved from H3 to H4 (GP-07). Original H3 E06 writer confirmed stopped by the technical lead; exactly one E06 writer. E07 remains exclusively under Dimank92 on H3.",
  "registry": "tools/ownership/registry.json: add verification/E06/E06-T02-gateway.test.mjs -> E06 (lead-owned registry change, approved by the technical lead).",
  "reportedEvidence": "H4 reports 48/48 across the E06 and optional G3 gateway compatibility suites (operator report; not lead-verified).",
  "writerIdentity": "tools/ownership/writers.json still lists E06 under fork Dimank92/warppact branch feat/e06-web-wallet. If H4 pushes from a different GitHub identity or fork, a separate lead-reviewed writers.json change is required before its PRs pass CI writer checks.",
  "batch": "Held on foundation/f0 for the first lead batch after CI0 acceptance; not merged while develop is frozen for CI0 bootstrap.",
  "openItems": "PR #26 (E06-T02 payment preview, head 213cc813): two outstanding findings requested from E06 for lead review."
}
```

```json
{
  "id": "CI0",
  "revision": "WP-PLAN-R2",
  "producer": "E07-T01",
  "owner": "E07",
  "state": "PASSED",
  "acceptedBy": "technical lead, 2026-12-11",
  "acceptedAtUTC": "2026-12-11T12:04:24Z",
  "merged": {
    "pr29": "ed23984c6b75e6ebd493ab15f5197242af8d7524",
    "positiveCanaryPr36": "9cea3a10860d8eb6aa429f2d18417b6476ad987e"
  },
  "evidence": [
    "Lead H1 strict on PR #29 head 94ee8bb7 (tree 294e7f28): exit 0, log SHA-256 b2f8efdb393a36b91def7297296cd97b68d21c6ffe3aff21538bbb1637cb649b (see CI0-PR29-MERGED).",
    "Trusted push run 48773396090 on develop ed23984: classify, fast, strict, ci-required all success, using develop's trusted scripts.",
    "Ruleset 29276595 on refs/heads/develop, active, no bypass actors: deletion, non_fast_forward, pull_request (0 approvals, merge method only), required_status_checks ci-required (integration 15368 GitHub Actions, strict up-to-date). Configured by the lead on the technical lead's instruction; effective rules verified via the branch rules API.",
    "Positive canary PR #36 (lead batch, head 4f06f6b9): run 48776422039 classify, fast, strict, ci-required SUCCESS; mergeState CLEAN; merged 9cea3a1 with merged tree = head tree cd67296b.",
    "Negative canary PR #37 (branch canary/ci0-negative editing an E01 path): run 48776436510 trusted base ownership check rejected 'Branch canary/ci0-negative has no registered owner in trusted base policy'; ci-required FAILURE; mergeState BLOCKED; closed unmerged, branch deleted."
  ],
  "limitations": "A PR that edits .github/workflows/verify.yml could still alter its own ci-required job; mitigate with code-owner review of .github/** or a required workflow (technical lead's repository settings).",
  "released": [
    "E01-T03 (needs E01-T02 PASSED and CI0)",
    "E07-T02 (needs CI0)"
  ]
}
```

```json
{
  "id": "OQ-E01-1",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "CLOSED",
  "decision": "KEEP_AS_MERGED",
  "approvedBy": "technical lead, 2026-12-11",
  "reason": "The financial specification and the E03 merchant implementation agree on the merchant output requirements. No datum restriction is introduced."
}
```

```json
{
  "id": "GITLEAKS-EXCEPTION-E01-T02",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "approvedBy": "technical lead, 2026-12-11",
  "file": ".gitleaksignore (root, lead-owned)",
  "entry": "21f017e1d0e46ac2a4c674a9af451353738bdc65:verification/E01/E01-T02.test.mjs:generic-api-key:32",
  "review": "Lead confirmed non-secret: gitleaks 8.24.3 generic-api-key matched test-case identifiers \"delegate_key_28_ok', 'rejects_delegate_key_27\" (entropy 3.56) in commit 21f017e on feat/e01-smart-accounts; renamed in fca9ea9. History is not rewritten.",
  "verification": [
    "origin/develop..feat/e01-smart-accounts without exception: 1 leak; with exception: no leaks; full history (--all) with exception: no leaks.",
    "Control repo with the same .gitleaksignore: synthetic generic-api-key in verification/E01/E01-T02.test.mjs and a private key are both detected; staged pre-commit mode detects a synthetic ghp_ token."
  ],
  "delivery": "Two lead PRs: batch 2a adds only the lead partition rule for .gitleaksignore (tools/ownership/policy.mjs, test); batch 2b adds the registry entry and the file once 2a is the trusted base, because CI checks the PR registry and changed paths against the base branch policy (first attempt e44824f failed trusted inventory: Registry disagrees with partition).",
  "scope": "Single exact fingerprint. No rule suppression, path or directory exclusion, allowlist, scanner bypass or config file. Executors cannot change it (lead-owned in the trusted registry)."
}
```

```json
{
  "id": "G1",
  "producer": "E01-T03",
  "revision": "WP-PLAN-R2",
  "owner": "E01",
  "state": "PASSED",
  "acceptedBy": "technical lead, 2026-12-11",
  "pr": "#39",
  "head": "a90e7c73f59fb8a1de41e97c0d8848840944fa50",
  "tree": "5817bbfcfc98c6fce59c19711e89f9040df6d758",
  "base": "07c637ff0635cbea501b6f40e003db1be4a47998",
  "merged": "39c71a0e03a38d669cfbbccabef911621b7ac6dd",
  "mergedAtUTC": "2026-12-11T14:57:58Z",
  "mergedTreeEqualsHead": true,
  "artifacts": {
    "blueprint": "blueprint/warppact-v1.json",
    "blueprintSha256": "ed71b822a6778832aaa1dbe95a6d38e5b43389b22aa72ad796065201b199baae",
    "preambleVersion": "1.0.0",
    "plutus": "v3",
    "unappliedAccountHash": "3bbd037136e1af0fbd0030e893fdfc4836196711f30d0f472f835ba1",
    "appliedAbiFixtureHash": "ffc7accf6da7388059cd414a90ecd47799759b7c3b27e062722c8ee1",
    "appliedSecondOwnerHash": "531b96b3ea9284154cbd291d203cfe4f23c807c17911c386ccd33a2b",
    "vectors": "blueprint/vectors-v1.json",
    "parameterOrder": [
      "owner",
      "seed"
    ]
  },
  "evidence": [
    "E01 strict on H1 in lead-granted exclusive window (develop frozen at 07c637f): 14:37:13Z-14:44:56Z exit 0; log 92,951 bytes SHA-256 d5241023e9e8374fb9aa60b4d4ac744b63f9afe507e96504632298ecf95cde67 (verified by lead); Aiken 589/0 (193 team tests incl. 4 properties x100), foundation 15/15, inventory 241, imports 57, artifacts 30, workspace node:test 39/39, devnet smoke height 35, integration 10/10, clean teardown.",
    "E01 Sync on 3a354ec (differs from head only in planning/progress/E01.md): E01-T03 41/41, E01-T02 22/22, E01-T01 11/11, CI runner 280/280.",
    "GitHub CI run 48804009954 attempt 2: classify, fast, strict, ci-required SUCCESS. Attempt 1 strict failed on runner Yaci faucet HTTP 500 'Topup failed' in the scaffold GiftCard test (no off-chain/src or devnet change in the PR; same test passed on H1).",
    "Lead review: blueprint and on-chain identical to reviewed ef0b42c; version 0.0.0 vs 1.0.0 rebuild gives identical validator hashes and compiledCode (only preamble differs); published blueprint equals fresh rebuild; test-only BLAKE2b (RFC 7693) in verification/E01/aiken.mjs, self-tested vs Node blake2b512 and the empty-input 224-bit digest, imported only by verification/E01 tests, no production import of verification/.",
    "Validator change since E01-T02: Set requires 28-byte delegate and merchant key hashes (PR #16 finding), included in the published hashes.",
    "PR #41 (E07-T02) validateBlueprintArtifact accepts this blueprint (lead run)."
  ],
  "decisions": [
    "Blueprint metadata version 1.0.0 approved by the technical lead (identities unchanged).",
    "OQ-E01-1 CLOSED / KEEP_AS_MERGED."
  ],
  "dependents": "Per plan 07: E07-D needs G1, E02-T02 (PASSED) and E07-T02 (PR #41 pending latest-base acceptance). E02-T03 needs E02-P and G1 (G1 edge satisfied; E02-P waits on E07-D). Nothing newly fully released except unblocking E07-D on E07-T02."
}
```

```json
{
  "id": "DEC-G1-CONSUMERS",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "approvedBy": "technical lead, 2026-12-11",
  "source": "E02 G1 compatibility report on PR #21 (planning/progress/E02.md at f7e2780)",
  "decisions": [
    "D1 Inline script for V1: E02 builders keep attaching the applied account script inline and do not consume reference inputs (plan 12 permits inlining). E07-D still publishes the reference output as deployment evidence per 12. No E02 code change.",
    "D2 Recovery prerequisite: pinned Aiken 1.1.24 is a documented prerequisite for owner recovery and for E07-D reconstruction, because the engine derives applied scripts with `aiken blueprint apply`. E07 documents it in README and recovery instructions. Hash-checked published applied bytes are not added in V1.",
    "D3 E02-P delegate payer: the human operator creates and funds a disposable Preprod delegate key (distinct from owner and merchant keys), at most 10 tADA including one ADA-only collateral UTxO, stored in a protected signer-only file referenced by WP_DELEGATE_KEY_FILE; never committed or given to an agent. Confirmed together with the E07-D account approvals."
  ],
  "notice": "Mesh 2.0.1 applyParamsToScript does not reproduce G1 identities (26c490a7... vs ffc7accf...); E07-D must reconstruct with Aiken or published applied bytes. Only the scaffold GiftCard off-chain/src/contract.ts uses applyParamsToScript; no WarpPact path does (lead scan of develop and open branches).",
  "e02Compatibility": "Blueprint digest match; engine aiken apply reproduces ffc7accf.../531b96b3...; vectors byte-equal; 7 builders accepted by aiken 1.1.24 tx simulate (fees 0.453-0.494 ADA, collateral at risk 0.680-0.741 ADA), 3 negative controls refused; E02 suites 34/34. Local fixtures only; ledger phase-1 acceptance not claimed."
}
```

```json
{
  "id": "E07-T02",
  "revision": "WP-PLAN-R2",
  "owner": "E07",
  "writer": "Dimank92",
  "state": "PASSED",
  "acceptedBy": "technical lead, 2026-12-11",
  "pr": "#41",
  "head": "2bcbad783a917347e0becedb5df3b6f0e1a06f24",
  "tree": "0c23ef14fa07b97dfc39869cd7e431bbebb37864",
  "base": "39c71a0e03a38d669cfbbccabef911621b7ac6dd",
  "merged": "33a344c1c56ebcb36a8dd61deb3ce4c78cb31ebe",
  "mergedAtUTC": "2026-12-11T15:44:24Z",
  "mergedTreeEqualsHead": true,
  "evidence": [
    "GitHub CI run 48813565474 on the synced head: classify, fast (284/284 across 15 verification files incl. E07-T02; foundation 15/15; workspace node:test 39/39; imports 57; gitleaks clean), strict (Aiken 589/0, devnet, All tests passed), ci-required SUCCESS. Accepted as the D11 Sync and Strict evidence for this head (E07 did not post a separate Sync report).",
    "Lead ownership with develop's trusted tools: 6 E07 paths, inventory 242.",
    "Lead content review of aa1159c3: closed manifest schema, forbidden secret fields, preprod-only, genesis and blueprint binding, parameters [ownerKeyHash, seedRef], address and policy bound to appliedScriptHash, separate seed/reference/creation txs, positive depth; provider probe pinned to Preprod URL, rejects credentials in URL, requires server-side BLOCKFROST_PROJECT_ID, devnet loopback only; loopback-only test fixtures with synthetic tokens. Lead ran validateBlueprintArtifact against the G1 blueprint: accepted.",
    "Sync delta 2bcbad7: E07-T02 test now verifies the published G1 blueprint and vectors read-only (digest, unapplied hash, parameter order, applied instance digests and address/accountId derivations)."
  ],
  "dependents": "E07-D (needs G1 PASSED, E02-T02 PASSED, E07-T02 PASSED): all edges satisfied once this ledger batch is on develop (E07 preflight reads G1 state from the ledger). First Preprod transaction still requires the technical lead's account, funding, network and mandate approvals (plan 12)."
}
```

```json
{
  "id": "DEC-E07D-3-DEPLOYMENT-SIGNER",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "approvedBy": "technical lead, 2026-12-11",
  "kind": "Approved deployment-only deviation from WP-PLAN-R2 (planning/12-DEPLOYMENT-AND-SUBMISSION.md: disposable owner CIP-30 wallet)",
  "scope": "E07-D Preprod deployment only: the reference-script publish and account Create transactions may be signed with a disposable owner key file under human operator control instead of a CIP-30 wallet.",
  "conditions": [
    "Preprod only; no mainnet configuration or fallback.",
    "Key file outside the repository, with restrictive permissions from creation.",
    "Refuse symlinks, non-regular files and files readable by unauthorized users.",
    "Verify that the signing key hash equals WP_OWNER_KEY_HASH before signing.",
    "Never expose key material in logs, agent prompts or configuration output.",
    "Explicit interactive operator approval for each transaction.",
    "Preserve transaction reconciliation; no blind resubmission."
  ],
  "unchanged": "The normal owner wallet and owner recovery architecture keep CIP-30 support. Public deployment authorization remains a separate technical-lead decision.",
  "implementer": "E07 (Dimank92) is authorized to implement the safeguards and tests in E07-owned paths (release/frontend.mjs, verification/E07/E07-D.test.mjs, .env.example).",
  "relatedFindings": "E07D-1 genesis pin and E07D-2 unsigned dry-run preview remain required before the authorization request (lead review on PR #41, 2026-12-11)."
}
```

```json
{
  "id": "E07-T02-EVIDENCE-CORRECTION",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "RECORDED",
  "correction": "The E07-T02 entry says E07 posted no separate Sync report. E07 did post its final Sync evidence on PR #41; the lead independently verified the ci-strict-report artifact (strict.log SHA-256 cf9a03873858b56353318e56dd5bad06f503d3969647ff50f862fcdf78376dda, PASSED). E07-T02 remains PASSED."
}
```

```json
{
  "id": "DEC-PROVIDER-DEMETER",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "approvedBy": "technical lead, 2026-12-11",
  "blocker": "Blockfrost stopped new accounts on 2026-12-01; Preprod closes 2026-12-30 (https://blog.blockfrost.io/blockfrost-is-shutting-down/). Replacement: Demeter, https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0, project_id header (https://demeter.run/docs/blockfrost). Differences: /mempool/* returns 400; cached responses (addresses and latest epoch up to 20 s, transactions up to a few minutes); network follows the key, not the host; /genesis and consumed_by_tx not documented.",
  "decisions": [
    "D1 The technical lead holds a working legacy Blockfrost Preprod key. E07-D deployment and the event demo use it with the existing provider URL; it stays in the operator's private shell and never enters agent context.",
    "D2 Demeter compatibility is a RELEASE (G8) requirement, because new evaluators can no longer obtain Blockfrost keys.",
    "D3 E02 (off-chain/engine/src/blockfrost.ts and E02 tests): allow exactly the Demeter Preprod base besides the legacy base; refuse the key-in-hostname form; explicit no-mempool setting; report unknown instead of expiredUnspent or conflicting until the tip is past the attempt's validity end by more than the provider cache horizon; Demeter-like fixtures (mempool 400, stale cache, wrong-network key).",
    "D4 E07 (release/frontend.mjs, .env.example, release/README.md, E07 tests): accept the same two bases, Preprod only; pin the genesis hash and an independently verified checkpoint block (extends E07D-1); document obtaining a Demeter key.",
    "D5 Read-only probe before D3/D4 implementation: E02 writes it, the lead reviews it, the human runs it with a free Demeter key in a private shell. If /genesis or consumed_by_tx is missing, E02 proposes a bounded fallback for technical-lead approval.",
    "D6 E03 confirms whether the hosted x402 facilitator depends on Blockfrost; no E03 code change."
  ],
  "unchanged": "Shared V1 interfaces, validator artifacts, financial semantics and E04 reconciliation rules are unchanged. Fail-closed reconciliation, network validation and credential isolation are preserved.",
  "observationRules": [
    "Unsupported mempool queries never establish transaction failure.",
    "Cached or inconsistent observations stay unknown until canonical evidence suffices: expiredUnspent or conflicting only from observations that cannot predate the attempt's validity end plus the required depth by the provider cache horizon, confirmed by a second consistent observation.",
    "No reservation is released solely because a cache timeout elapsed.",
    "Existing idempotency, transaction identity and fail-closed reconciliation are preserved.",
    "Focused regression tests: stale provider responses, unsupported mempool queries, delayed confirmation, ambiguous transaction outcomes."
  ],
  "acknowledged": "technical lead, 2026-12-11: legacy Blockfrost for E07-D and critical-path integrations; Demeter mandatory for G8 without delaying E07-D, E02-P or G2."
}
```

```json
{
  "id": "DEC-E02-P-DECISIONS",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "approvedBy": "technical lead, 2026-12-11",
  "source": "E02 progress record on feat/e02-wallet-engine (E02-P preparation, head 9335876)",
  "decisions": [
    "DEC-E02-SPONSOR: E07's separate sponsor-change identity requirement applies only to E07-D's deployment allocation. E02 Pay returns change to the delegate enterprise address, as plan 04 requires.",
    "DEC-E02-FEE-UTXO: E02-P keeps explicit operator-selected fee and collateral UTxOs. Bounded delegate UTxO discovery is scheduled for E04-T02: ownership checks, ADA-only selection, reservation exclusion, separate collateral, at most 10 tADA float, no automatic refill.",
    "DEC-E02-GRANT (provisional test mandate): principal 25 tADA (25000000 lovelace); reserve 5 tADA (5000000); lifetime ceiling 10 tADA (10000000); per-payment cap 3 tADA (3000000); initial purchase 2 tADA (2000000); expiry two hours after the authorized grant's creation. Final values require the actual merchant quote, the live minimum output value and A5 approval.",
    "DEC-E02-SIGNER: the signer side must refuse to authorize a conflicting transaction body for the same account input, keep identical-attempt idempotency and fail closed across restarts. E02 and E04 agree file ownership and placement before implementation; the lead approves it.",
    "DEC-E02-KEY-HANDOFF: E02's signer backend consumes the validated key material returned by E04's prepareSignerEnvironment startup checks and does not reopen the key file."
  ],
  "gate": "E02-P remains gated by E07-D acceptance and the operator approval checkpoints."
}
```

```json
{
  "id": "DEC-PROVIDER-FINAL",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "approvedBy": "technical lead (DEC-PROVIDER-FINAL directive)",
  "recordedAtUTC": "2026-12-11T19:00:39.480748+00:00",
  "supersedes": [
    "DEC-PROVIDER-DEMETER"
  ],
  "decision": "Use the legacy Blockfrost Preprod endpoint https://cardano-preprod.blockfrost.io/api/v0 with the existing valid private credentials throughout E07-D deployment, integration, G8, submission and judging.",
  "supersession": "The earlier mandatory G8 Demeter compatibility requirement and Demeter migration, allowlist and probe implementation instructions are superseded. The DEC-PROVIDER-DEMETER entry is retained as history, not current release guidance.",
  "source": {
    "url": "https://blog.blockfrost.io/blockfrost-is-shutting-down/",
    "checkedUTC": "2026-12-11T19:00:39.480959+00:00",
    "verified": "The official announcement states that Preprod closes on 2026-12-30 and existing API keys work until the network closes. This source check does not authenticate the project credentials or verify its selected network."
  },
  "credentials": "Existing credentials remain private and externally provisioned to the authorized operator processes. No credential was read, copied, committed or tested by this documentation update.",
  "deferred": "Demeter is deferred to the post-hackathon roadmap. No provider migration, dual-provider support, failover or dependency/lockfile change is authorized by this decision; Demeter compatibility is not a G8 prerequisite for this event.",
  "e07DDisposition": "Provider selection is resolved subject to authenticated Preprod network verification. This is not E07-D acceptance or authorization to sign or submit a transaction.",
  "safeguards": "R1/R2, authenticated network/genesis/checkpoint verification, unsigned transaction previews, operator approval checkpoints, signer isolation, financial bounds, reconciliation, file ownership and all existing task/gate requirements remain in force.",
  "priority": "E07-D → E02-P → E02-T03/E03-P, then the existing plan 07 DAG. Existing predecessor sets are unchanged; this priority does not permit a task or live gate to bypass its prerequisites.",
  "schedule": {
    "H78": "2026-12-13T18:00:00Z",
    "presentationDate": "2026-12-15"
  },
  "documents": [
    "planning/12-DEPLOYMENT-AND-SUBMISSION.md",
    "planning/16-FUTURE-ROADMAP.md"
  ]
}
```

```json
{
  "id": "LEDGER-PR43-PR44",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "acceptedBy": "technical lead (DEC-PROVIDER-FINAL coordination directive), recorded by LEAD-FOUNDATION",
  "recordedAtUTC": "2026-12-11T19:40:00Z",
  "prs": [
    {
      "pr": "#43",
      "executor": "E05",
      "task": "E05-T02 follow-up (wallet_pay result phase, gateway compatibility record)",
      "head": "8724f74611e5d75124f1a8b2451dd8fa7e531aeb",
      "base": "bf969d137a3990dba305d2ef0e807bdb77195f95",
      "merged": "c9d469ba399ef6e8b5e5bc4e2415d043a04285e3",
      "mergedAtUTC": "2026-12-11T16:21:52Z",
      "mergedTreeEqualsHead": true,
      "tree": "99df0a37407343ac494a9d5ceae5b512c9194357",
      "checks": "classify, fast, strict, ci-required SUCCESS on the head"
    },
    {
      "pr": "#44",
      "executor": "E04",
      "task": "E04-T01 G3 L1 correction and signer environment preflight",
      "head": "8ac8e97e1249030ae5d21eb97d6c8d9d0f77cf65",
      "base": "c9d469ba399ef6e8b5e5bc4e2415d043a04285e3",
      "merged": "98a765f9616d8f01ae5f48b5d93adab27b23bb9e",
      "mergedAtUTC": "2026-12-11T16:44:20Z",
      "mergedTreeEqualsHead": true,
      "tree": "bd92185375220d93eabacac1c55cca954971fc15",
      "checks": "classify, fast, strict, ci-required SUCCESS on the head"
    }
  ],
  "developCI": "Run 48828347048 (push, develop 98a765f) attempt 2: classify, fast, strict, ci-required SUCCESS, completed 2026-12-11T17:40:49Z.",
  "unchanged": "G3 is not reopened; E04-T02 stays gated by G2 and G3; E05-T03 stays gated by G5. No live gate passes from these merges."
}
```

```json
{
  "id": "DEC-PROVIDER-FINAL-DISPOSITION",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "RECORDED",
  "recordedAtUTC": "2026-12-11T19:40:00Z",
  "implements": "DEC-PROVIDER-FINAL",
  "cancelled": [
    "DEC-PROVIDER-DEMETER D2 (Demeter as a G8 requirement)",
    "D3 E02 Demeter increment: the read-only probe script (step 1) and the blockfrost.ts second-base, no-mempool, cache-margin and Demeter-fixture work (step 2), including the 17:05Z observation rules that were scoped to that increment",
    "D4 E07 two-base allowlist"
  ],
  "branchAudit": "origin fetched 19:30Z. No Demeter endpoint, provider base, probe or fixture exists on any unmerged branch (E02 c746d1d, E03 6e0c6c8, E04 8ac8e97, E05 8724f74, E06 53ac97f/334687e: none). E07 PR #46 head 04ee336 adds only 'DEMETER_API_KEY' to the SECRET_ENV_KEYS redaction list in release/frontend.mjs; it is not a provider path. E07 removes it in the R1/R2 increment so that no Demeter-specific configuration remains. No other work is stopped and no unrelated implementation or security fix is reverted.",
  "retained": "DEC-PROVIDER-DEMETER D1 (legacy Blockfrost key for E07-D and the demo) is retained under DEC-PROVIDER-FINAL. Existing reconciliation rules (identical signed bytes only, fail-closed, release only on canonical evidence at the required depth) are unchanged.",
  "e03": "The E03 read-only facilitator investigation on PR #42 (17:36Z) is acknowledged as history. Hosted script-funded compatibility remains UNKNOWN (B03 REQUIRES_PROBE). PR #42 stays draft; the readiness record does not need a separate merge.",
  "provenance": "Historical DEC-PROVIDER-DEMETER and PR comments are not rewritten."
}
```

```json
{
  "id": "DEC-E02-SIGNER-REVIEW",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "WAITING",
  "recordedAtUTC": "2026-12-11T19:40:00Z",
  "subject": "E02 'Signer equivocation guard: design for review with E04' (off-chain/engine/README.md at feat/e02-wallet-engine c746d1d, PR #21 comment 17:11:55Z)",
  "e04Response": "NOT RECEIVED. No reply on PR #21 or #44 and no new commit on feat/e04-agent-gateway (8ac8e97) as of 19:30Z. Approval cannot be recorded before E04 answers.",
  "proposedPlacement": "Guard inside E02 createDelegateSigner, off-chain/engine/src/signer.ts, with tests in verification/E02 (E02-owned: plan 07 'signer validation library'). No E04 file, V1 schema, validator, blueprint or financial semantics change. Any start-up quarantine log line is E04-owned E04-T02 work.",
  "leadFindings": [
    "S1 BLOCKING: The restart and release rules rely on the signer's wall clock agreeing with chain slot time within M. If the signer clock runs ahead by more than M, a different body could be signed while an earlier one is still valid. Required: a bounded clock check by a component that reads the chain (proposal: E04-T02 compares the provider tip time with the local clock before each sign request and refuses with an existing V1 code when skew exceeds M/2), plus an operator time-sync check in the E02-P runbook. E04 must accept this.",
    "S2 BLOCKING: The quarantine must cover the largest window any earlier process could have used, not the current configuration: use the profile cap (121 s) plus the maximum M (120 s), a fixed 241 s, unless E02 shows that W and M cannot change between restarts.",
    "S3 BLOCKING: Rule 1 must use the validity upper bound decoded from the body being signed. Refuse a body without an upper bound and refuse metadata that disagrees with the body (SIGN_DENIED). Add both tests.",
    "S4 E04 CONFIRMATION: During quarantine the same body returns BUSY, not identical bytes. This keeps identical-attempt idempotency only if no gateway recovery path needs a re-signature; rebroadcast must use the durably stored signed bytes.",
    "S5 E04 CONFIRMATION: BUSY may be terminal for the intent key only if a BUSY operation never recorded a signed attempt, its reservation is released on that basis alone, and the agent sees a retryable error naming a new intent key.",
    "S6 ACCEPTED: per-account scope (stricter than per-input).",
    "S7 RECORDED LIMITATION: 'one signer process per delegate key' is operational (runbook plus E04 socket check) and is not enforceable in code; it goes into the plan 06 limitations at release."
  ],
  "nextAction": "E04 answers Q1–Q3 and S1/S4/S5 on PR #21. E02 revises the design for S2/S3 (docs only). The lead then requests technical-lead approval of placement and file ownership. No implementation until approved; E02-P remains gated by E07-D."
}
```

```json
{
  "id": "E06-PR47-REVIEW",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "READY_FOR_REVIEW",
  "recordedAtUTC": "2026-12-11T19:40:00Z",
  "pr": "#47",
  "head": "334687efa46903aa79fef2aa7ac3466f40517412",
  "target": "feat/e06-web-wallet (53ac97f), not develop",
  "author": "GP-07 (Guido Pallas), the approved sole E06 writer under HANDOFF-E06-H3-H4; one commit, authored and committed by GP-07",
  "ancestry": "feat/e06-web-wallet 53ac97f is an ancestor of the head. 53ac97f merged d524582 (PR #38), not develop 98a765f, so PR #26 is BEHIND.",
  "paths": [
    "off-chain/web/src/app.ts",
    "off-chain/web/src/owner.ts",
    "off-chain/web/src/policy.ts",
    "off-chain/web/tests/fixture-entry.ts",
    "planning/progress/E06.md",
    "verification/E06/E06-T02.test.mjs"
  ],
  "leadVerification": "Throwaway clone: head merged with develop 98a765f (no conflict), tree 1c8b132f7a5512135beefb1b6047c368b2812761. npm ci, V1 and package build, node --test E06-T01 + E06-T02: 43/43, 0 skipped (log SHA-256 2f629498373a738b38ffbe9e3916668c5ac43fcadce3aa4057a6ad0592cb59e8). Ownership base develop: 11 paths accepted for E06.",
  "reportedVsVerified": "The reported 51/51 includes verification/E06/E06-T02-gateway.test.mjs, which is local and not in this PR. The pushed scope reproduces as 43/43.",
  "review": "Fixes both PR #26 findings: pending and stale accounts are refused, and the clock is read at submit. The wording no longer promises a payment can be made now. The test clock exists only in the fixture entry. No dependency, shared or strict-trigger path.",
  "findings": [
    "Low: checkPayment refuses 'pending' and 'stale' by name; the engine uses confidence !== 'confirmed'. Prefer the allow-list so any future value fails closed.",
    "Low: the 53ac97f merge message names a local 'feat/e05-web-wallet' branch; use the canonical branch name locally.",
    "Process: feat/e06-web-wallet-payment-preview is outside the canonical branch list. It must not target develop and is deleted after integration."
  ],
  "devnetObservations": "GP-07's strict report (PR #47, 19:10Z): Yaci writes to the real ~/.yaci-cli and listens on all interfaces. Tracked for the devnet owner; not an E06 finding.",
  "integration": "The E06 writer alone integrates #47 into feat/e06-web-wallet with an ordinary merge (no force), then merges current origin/develop with an ordinary merge, runs the E06 suites and pushes. PR #26 is then reviewed only on that latest-base head after CI. The gateway test stays a separate increment."
}
```

```json
{
  "id": "ASSIGNMENTS-2026-12-11T19:40Z",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "RECORDED",
  "recordedAtUTC": "2026-12-11T19:40:00Z",
  "active": {
    "E07 (Dimank92, H3)": "E07-D R1/R2 on PR #46, plus the provider-record and DEMETER_API_KEY cleanup",
    "E06 (GP-07, H4)": "Integrate #47, sync develop, PR #26 on the latest base"
  },
  "coordinationOnly": {
    "E02 (H1)": "Signer design revision S2/S3 (docs only); E02-P waits for E07-D",
    "E04 (H1)": "Reply on PR #21; no implementation; E04-T02 waits for G2"
  },
  "waiting": {
    "E03 (H2)": "E03-P waits for E02-P; PR #42 stays draft"
  },
  "stopped": [
    "E01",
    "E05"
  ],
  "priority": "E07-D → E02-P → E02-T03/E03-P, then plan 07 DAG unchanged (verified against the 13 rows in planning/07-DEPENDENCIES-AND-OWNERSHIP.md)."
}
```

```json
{
  "id": "SCHEDULE-RISK-2026-12-11T19:34Z",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "RECORDED",
  "recordedAtUTC": "2026-12-11T19:40:00Z",
  "clock": "2026-12-11T19:34Z = H31.6 elapsed. H42 = 2026-12-12T06:00Z, H66 freeze = 2026-12-13T06:00Z, H76 = 2026-12-13T16:00Z, H78 = 2026-12-13T18:00Z (unchanged).",
  "slip": "E07-D was planned for H24–H26 and is open with R1/R2 blocking: about 6 h behind.",
  "criticalPath": "Plan 07 windows after E07-D: E02-P 3 h → E02-T03 7 h → E03-T03 6 h → E04-T03 5 h → E05-T03/E06-T03 7 h → E07-T03 6 h → E07-R 6 h = about 40 h. If E07-D is accepted by about H35, G8 lands about H75, after the H66 freeze and inside the H76 buffer.",
  "h42": "B03 deadline H42: E03-P needs E02-P, which needs E07-D. The x402 probe can finish by H42 only if E07-D is accepted and deployed within about 4 h.",
  "unchanged": "Deadline, P0 scope and gate acceptance criteria are unchanged. Compression or fallback is a technical-lead decision."
}
```

```json
{
  "id": "LEDGER-PR48",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-11T20:12:00Z",
  "approvedBy": "technical lead, directive D1 (2026-12-11)",
  "pr": "#48",
  "head": "c2f31308e497da926c0de2c9fc44dee800f6de97",
  "base": "98a765f9616d8f01ae5f48b5d93adab27b23bb9e",
  "merged": "dd3dc914f23e3f836d4e15cd2d7ea553599ee9bb",
  "mergedAtUTC": "2026-12-11T19:56:57Z",
  "mergeMethod": "ordinary merge commit, --match-head-commit c2f31308",
  "tree": "a990a93cad6f678d99f7088391ed7f5071dcd4ec",
  "mergedTreeEqualsHead": true,
  "checks": "PR head: classify, fast, strict, ci-required SUCCESS on the latest base. develop CI run 48863585333 (push dd3dc914): classify, fast, strict, ci-required SUCCESS.",
  "attribution": "Commit c2f3130 carries a Co-Authored-By trailer contrary to the lead's attribution preference; history is not rewritten."
}
```

```json
{
  "id": "DIRECTIVE-TL-2026-12-11-D1-D7",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-11T20:12:00Z",
  "approvedBy": "technical lead",
  "decisions": [
    "D1 merge PR #48 (done, LEDGER-PR48).",
    "D2 schedule compression approved for execution overhead only: parallelize what plan 07 allows, prepare handoffs and operator prerequisites early, avoid repeated unchanged verification, prioritize critical-path reviews, drop optional and cosmetic work; D11, exclusive devnet windows and every acceptance criterion unchanged. H66/H76/H78 unchanged; the estimated H75 is not an approved schedule.",
    "D3 signer decision pending: needs E04's answers (Q1–Q3, S1/S4/S5) and E02's revision (S2/S3), then explicit technical-lead approval. No implementation.",
    "D4 E07-D highest priority; bring the deployment authorization request once R1/R2, required CI and sanitized dry-run evidence are ready. No public transaction authorized.",
    "D5 continue hosted x402; no fallback solely for schedule; B03 conditions, the 4 h self-hosted budget and H42 cutoff unchanged; never claim fixture or direct ADA as x402 settlement.",
    "D6 E07 E07-D; E06 #47 integration and #26 acceptance; E02/E04 design only; E03 gated on E02-P; E01/E05 stopped.",
    "D7 reporting."
  ]
}
```

```json
{
  "id": "E07-D-REVIEW-R1R2",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "IN_PROGRESS",
  "recordedAtUTC": "2026-12-11T20:12:00Z",
  "pr": "#46",
  "head": "20eaf9226c264bf7784d44f9a2a6ae61b8922864",
  "tree": "1cd2a85f7137aad28b3eae54b4644690ae6e6ef9",
  "r1": "Accepted in review, pending strict CI on the head: non-overridable Preprod genesis pin on all paths; exact /genesis era values; fixed checkpoint height 5215715 slot 134598619 hash a31c9616f0eb18b62f738b160c0bff1036f2713a7ca5ab00108773d995bcf5d4 matched against the provider; overrides refused. Lead cross-check 2026-12-11T20:0xZ: official peer snapshot (NetworkMagic 1, same slot and hash) and Koios (height 5215715, same slot and hash).",
  "r2": "Placeholder refusal, unsigned bodies from actual UTxOs without key reads (skipOwnerKeyRead), owner-key and ADA-only collateral checks, full preview and pre-prompt digest stop reviewed. Open: (a) technical-lead decision on a review digest that excludes the validity interval (lead recommends acceptance with b); (b) required addition: live check of the Create interval against the current slot and ttl, with a negative test.",
  "ci": "classify, fast SUCCESS; strict running at 20:11Z.",
  "nextAction": "Strict green; (b); writer confirmation (WRITER-CONCERN-E07); operator dry run with the sanitized JSON; then the deployment authorization request to the technical lead."
}
```

```json
{
  "id": "WRITER-CONCERN-E07",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "BLOCKED",
  "recordedAtUTC": "2026-12-11T20:12:00Z",
  "observation": "20eaf92 on feat/e07-verification-release was committed in a new H1 worktree (wt/E07, created 2026-12-11T19:42Z) and pushed at 19:54:08Z under the lead account. Earlier E07 commits and the recorded writer are Dimank92 on H3 (writers.json, HANDOFF-E06-H3-H4). No handoff entry records the change.",
  "required": "The technical lead confirms the single current E07 writer and that the other has stopped; the lead records the handoff (and a writers.json change if fork pushes continue). Until then E07-D is not recorded as accepted; content review continues."
}
```

```json
{
  "id": "DEC-E02-SIGNER-REVIEW-R2",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "WAITING",
  "recordedAtUTC": "2026-12-11T20:12:00Z",
  "subject": "E02 revised proposal at feat/e02-wallet-engine 8445a15 (pushed 19:33Z, before the 19:36Z lead review).",
  "acceptedInReview": "Backend placement off-chain/engine/src/signer.ts (E02), no E04 file change; D1 no durable record with a monotonic-clock quarantine; quarantine-end promise for E04-T02 log lines; the two BUSY meanings; clearStaleSocket corrected to a liveness probe; per-input keying with the chained-body trade-off recorded as a limitation.",
  "open": [
    "S2 fixed 241 s quarantine (E02)",
    "S3 refuse a body without ttl, with tests (E02)",
    "S1 operator time-sync check (E02) and the E04-T02 skew refusal (E04)",
    "E04's own record of agreement, S4 and S5 (E04)"
  ],
  "e04": "No E04 comment or commit as of 20:11Z; the agreement appears only as a cross-session note in E02's README."
}
```

```json
{
  "id": "HANDOFF-E07-H3-H1",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "RECORDED",
  "recordedAtUTC": "2026-12-11T20:20:00Z",
  "approvedBy": "technical lead, 2026-12-11 ('confirm sole E07 writer')",
  "supersedes": "WRITER-CONCERN-E07 (resolved)",
  "change": "The sole E07 writer for feat/e07-verification-release is now the H1 session in worktree wt/E07, pushing to the canonical repository under the lead account.",
  "evidence": "Dimank92's last push to the canonical E07 branch was 04ee336 at 2026-12-11T17:10:07Z; the fork's E07 branch was last updated 07:30Z (98068993). Since 19:54Z only H1 has pushed (20eaf92, 7c9305e).",
  "notified": "Dimank92 on PR #46 (stop pushing; earlier commits stay). writers.json is unchanged: the fork entry is not used for this branch, and canonical-branch ownership comes from policy BRANCHES."
}
```

```json
{
  "id": "DEC-E07D-REVIEW-DIGEST",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-11T20:20:00Z",
  "approvedBy": "technical lead, 2026-12-11 (in principle, conditional)",
  "decision": "The E07-D review digest (Blake2b-256 of the unsigned body with only keys 3 and 8 removed; the reference publish binds to its exact body hash) replaces strict body-hash equality for the Create transaction.",
  "conditions": [
    "Before the approval prompt, the live path checks the Create body's interval against the current slot from the approved endpoint: invalid_before ≤ current slot if present, and invalid_hereafter present and ≤ current slot + ttlSlots + 1.",
    "Negative tests: an out-of-window interval with an otherwise identical digest is refused before the prompt, and a Create body without ttl is refused.",
    "The full preview, including the actual interval, is printed at the prompt."
  ],
  "status": "Conditions not yet implemented at 7c9305e; requested from E07 at 20:17Z. Not E07-D acceptance and no broadcast authorization."
}
```

```json
{
  "id": "E07-D-STATUS-2026-12-11T20:20Z",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "IN_PROGRESS",
  "recordedAtUTC": "2026-12-11T20:20:00Z",
  "pr": "#46",
  "head": "7c9305e488",
  "base": "98a765f (BEHIND develop dd3dc914)",
  "ci": "20eaf92: classify, fast, strict, ci-required SUCCESS (strict passed on a rerun after a scaffold Yaci faucet 'Topup failed' in off-chain/src/contract.integration.test.ts, outside this PR). 7c9305e is docs-only.",
  "remaining": [
    "interval safeguard and tests",
    "ordinary merge of develop and green latest-base CI",
    "sanitized operator --dry-run --probe --json with both review digests",
    "deployment authorization request to the technical lead"
  ]
}
```

```json
{
  "id": "DEC-E02-SIGNER-PROPOSAL-FINAL",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "READY_FOR_REVIEW",
  "recordedAtUTC": "2026-12-11T21:00:00Z",
  "awaiting": "Explicit technical-lead approval (directive D3). No implementation before approval.",
  "sources": [
    "E02 design at feat/e02-wallet-engine 791a016 (off-chain/engine/README.md, 'Signer equivocation guard')",
    "E04 answers by cross-session message to the lead (2026-12-11 ~20:55Z); E04's own GitHub/progress record is pending its operator's approval"
  ],
  "ownership": "Guard inside createDelegateSigner in off-chain/engine/src/signer.ts plus verification/E02 tests (E02). No E04 worker, store, socket or V1 change. E04-T02 (E04 paths) adds: the quarantine start/end log lines, the clock check below, and a gateway test that a backend BUSY gives a terminal failed operation and that a new intent key works after the guard clears.",
  "rules": [
    "Refuse a body without ttl, or with validToSlot different from the body's ttl (SIGN_DENIED).",
    "Refuse unless slotTime(ttl) ≤ now + W, W = (ttlSlots+1) × slotLengthMs (31 s pinned; cap 121 s; slot length ≤ 1000 ms enforced).",
    "One live body per (accountId, inputRef): same body re-signs to identical bytes; a different body gets BUSY until slotTime(ttl) + M (M 30 s default, max 120 s); at most 4 live records per account."
  ],
  "restart": "No durable record. A fixed 241 s quarantine on a monotonic clock after each signer start: every request gets BUSY, and the end is exposed as a promise. Covers any body signed by an earlier process under any configuration.",
  "clock": "Assumption: the signer clock agrees with chain time within M/2. Controls: OS time sync plus the E02-P operator check (NTP within ±1 s, local clock no more than 2 s behind the tip, tip under 120 s old, at A3 and after any sleep or clock change). E04-T02 refuses with PROVIDER_UNAVAILABLE before signing when the local clock is more than 2 s behind preview.point's tip, or the tip is more than 120 s old (operations.ts between previewFor and authorizePay). A fast clock is bounded only by OS sync and the operator check: this is the recorded limitation.",
  "idempotency": "Within the guard window the same body gives identical bytes. During quarantine it gives BUSY. The gateway never re-signs: authorizePay has one call site (operations.ts:85), rebroadcast uses only the stored signed_cbor and tx_id (reconcile.ts:117–125), and the bytes are dropped only at finality.",
  "reconciliation": "A pipeline BUSY is thrown before the attempt commit (operations.ts:85 vs :88), so no signed attempt exists. terminate sets open=0 and settled=1, which releases the reservation; reconciliation reads only rows with a tx_id. The agent sees a failed operation with BUSY, retryable=false and the opId. The new-intent-key guidance stays in E05's wallet_pay text; no V1, E04 or E05 change.",
  "limitations": [
    "One signer process per delegate key is operational only (runbook); the later signer's quarantine covers the earlier one.",
    "Per-input keying does not refuse a chained body that spends an earlier attempt's unconfirmed output. That is not equivocation: it stays bounded by the validator's budget and cap, and the honest gateway reads only depth ≥ 2.",
    "241 s of BUSY after every signer start."
  ]
}
```

```json
{
  "id": "DEC-E02-SIGNER",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-11T21:10:00Z",
  "approvedBy": "technical lead, 2026-12-11 (for the hackathon)",
  "approves": "DEC-E02-SIGNER-PROPOSAL-FINAL",
  "accepted": [
    "per-input keying",
    "fixed 241 s monotonic restart quarantine with no durable record",
    "one-sided clock validation in E04-T02 (PROVIDER_UNAVAILABLE before signing when the local clock is more than 2 s behind the tip, or the tip is more than 120 s old)",
    "existing gateway reconciliation and idempotency semantics"
  ],
  "conditions": [
    "Verified operator time synchronization (E02-P runbook time-sync check at A3 and after any sleep or clock change). If time sync cannot be established, fail closed: no signer start and no signing.",
    "The residual limitations in DEC-E02-SIGNER-PROPOSAL-FINAL are documented in the E02 runbook and carried into the plan 06 release limitations.",
    "V1 interfaces and all financial invariants unchanged."
  ],
  "ownership": "E02: off-chain/engine/src/signer.ts and verification/E02 tests. E04: E04-T02 clock check, quarantine log lines and the BUSY gateway test, all in E04 paths.",
  "schedule": "E02 implements the guard within E02-P. E02-P stays gated on E07-D acceptance and A1–A3. E04 work stays in E04-T02, gated by G2 and G3.",
  "e04Record": "E04 is authorized to post its own coordination responses on PR #21."
}
```

```json
{
  "id": "E07-D-DRYRUN-REVIEW",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "BLOCKED",
  "recordedAtUTC": "2026-12-11T21:20:00Z",
  "head": "40f95e31c8c683ec645a271990c263fea951ae47",
  "evidence": "Operator dry run (H3 operator, private shell): ~/warppact-ops/dryrun.json, exit 0, status TRANSACTIONS_BUILT, complete; only blocker the expected SCOPE_DENIED; clock offset +0.002664 s; no secrets (5 gitleaks hits are the public key-hash fields).",
  "leadVerified": [
    "Both txIds recomputed as Blake2b-256 of the bodies; both review digests recomputed with reviewDigestOfBody and equal to reviewedDigests (reference a1b7dc91…2580 = its body hash; Create e103e358…e743).",
    "Value conserved: reference 30 tADA in = 26.03671 holder + 3.538937 change + 0.424353 fee; Create 40 tADA in = 30 tADA account + 9.545004 change + 0.454996 fee.",
    "Applied script 0a58a516…6ea8c3 and script address re-derived offline with pinned Aiken v1.1.24 from the G1 blueprint (sha ed71b822…) and (owner d565800a…, seed 41eaf9ff…#0); the reference output script and mint policy match.",
    "Inline datum: version 1, seq 0, reserve 5000000, no ceiling, spent 0, disabled, no delegate, cap 0, no merchant, expiry 0. Principal 25 tADA = 30 tADA − reserve.",
    "All inputs and collateral at the owner's enterprise address; collateral ADA-only 5 tADA, total collateral 682494, return 4317506; owner is the only required signer; no reference inputs.",
    "Ledger gates CI0, E02-T02, G1, E07-T02 PASSED; genesis, era values and checkpoint accepted; tip 5517930."
  ],
  "finding": "E07D-4 BLOCKING: describeUnsignedTransaction reads body.validity_interval_start, but the Mesh prototype field is validity_start_interval. The Create body carries invalid_before 141339767 (key 8), yet the preview reports invalidBefore null, so the preview omits it and assertValidityWindow's invalid_before ≤ current check never runs. That is a condition of DEC-E07D-REVIEW-DIGEST. No funds risk (a future start only delays validity).",
  "fix": "One-line field-name fix in release/frontend.mjs, plus a test on a real built Create body asserting that invalidBefore is non-null and that a future start is refused before the prompt. Then green CI on the new head, and an operator dry-run rerun on that head (digests are expected to be unchanged).",
  "nextAction": "Technical lead releases E07 for E07D-4 only; then the deployment authorization request."
}
```

```json
{
  "id": "DEC-E07D-4-RELEASE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-11T21:30:00Z",
  "approvedBy": "technical lead, 2026-12-11",
  "scope": "Release E07 (H1, wt/E07) only for the E07D-4 field-name fix in describeUnsignedTransaction (validity_start_interval) and a regression test on a real built Create body. No other change.",
  "requirements": [
    "Green CI (classify, fast, strict, ci-required) and lead review of the new head",
    "Transaction construction, review fingerprints, authorization safeguards and financial invariants unchanged",
    "After acceptance the operator reruns the unsigned dry run; no signing or deployment authorized",
    "E02-P stays gated until E07-D acceptance"
  ]
}
```

```json
{
  "id": "E06-T02-PR26",
  "revision": "WP-PLAN-R2",
  "owner": "E06",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-11T21:15:00Z",
  "acceptedBy": "technical lead (authorized merge on acceptance), lead review",
  "pr": "#26",
  "head": "3c0a508dbce0186ef4fc7d362cb9a60a9cb6cd1a",
  "base": "dd3dc914f23e3f836d4e15cd2d7ea553599ee9bb",
  "merged": "896328ffcb3e7710e9c7dc5777c78ae78e6c29f3",
  "mergedAtUTC": "2026-12-11T21:12:07Z",
  "tree": "694c1d8cb3d35e60642a48a4eb30efd77305ab3d",
  "mergedTreeEqualsHead": true,
  "writers": "Dimank92 (E06 before HANDOFF-E06-H3-H4) and GP-07 (current sole E06 writer); PR #47 merged into the E06 branch as d1e45df.",
  "evidence": [
    "CI run 48870117104 on the head: classify, fast, strict, ci-required SUCCESS",
    "Lead: E06-T01 + E06-T02 44/44, 0 skipped, log SHA-256 c018f43e6007c04543d528cff661cf701646657d0a52986c0fbff27543182a07 (throwaway clone, npm ci, builds)",
    "Ownership: 11 E06 paths; inventory 242; gitleaks clean on develop..head"
  ],
  "findingsClosed": "PR #26 F1/F2 (pending/stale refusal, clock read at submit) and wording, PR #47 Low 1 (allow-list confidence !== 'confirmed', regression unit_payment_unrecognized_confidence). Low 2 needs no rewrite.",
  "notIncluded": "verification/E06/E06-T02-gateway.test.mjs stays a separate increment.",
  "progressNote": "planning/progress/E06.md at the head still describes pre-merge state (53ac97f BEHIND, 'not committed'). Superseded by this entry; E06 corrects it in its next commit.",
  "dependents": "E06-T03 gated on E06-T02 (PASSED), E05-T01, G2 and G5."
}
```

```json
{
  "id": "E07D-4-REVIEW",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-11T21:35:00Z",
  "pr": "#46",
  "head": "1c1e67309dab7f941a312224771cbbddb1fa7a20",
  "tree": "0047172c8c2bb8ebc33bab61ba1bdf047b7dfffc",
  "base": "dd3dc914 (behind develop 896328ff by the E06-only PR #26 merge; no E07 path affected)",
  "scope": "release/frontend.mjs: invalidBefore reads validity_start_interval (plus a comment); verification/E07/E07-D.test.mjs regression on a real built Create body (key 8 and key 3 read from raw CBOR, preview equality, a future start refused STALE_STATE); progress note. Transaction construction, reviewDigestOfBody and the authorization gates unchanged.",
  "ci": "Run 48876150126 on the head: classify, fast, strict, ci-required SUCCESS.",
  "leadVerified": [
    "E07-D suite on the head: 5/5 pass",
    "With only the field name reverted: 3/5, 2 fail ('E07D-4: real Create body reports its key-8 start')",
    "reviewDigestOfBody at the head reproduces both operator dry-run digests (a1b7dc91…, e103e358…)"
  ],
  "nextAction": "The operator reruns the unsigned dry run at 1c1e673. Expected: identical reviewedDigests, and a Create invalidBefore that is non-null and ≤ the observed current slot. Then the deployment authorization request."
}
```

```json
{
  "id": "E07-D-DRYRUN-2",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-11T21:45:00Z",
  "head": "1c1e67309dab7f941a312224771cbbddb1fa7a20",
  "evidence": "Operator unsigned dry run ~/warppact-ops/dryrun-2.json (written 21:28:09Z): exit 0, TRANSACTIONS_BUILT, complete, only blocker SCOPE_DENIED; clock offset -0.004711 s; project-ID check 0; 5 gitleaks hits are the public key-hash fields.",
  "leadVerified": [
    "reviewedDigests identical to the first dry run: reference a1b7dc91f159a82a0f181e454b9317ed2e4f51ed1a73e99b4ffd1642678e2580 (= its txId), Create e103e35855820b0ecb19c61a7c5ef64e95d7d38c81563f19e18abcdfe63ce743",
    "Both txIds and digests recomputed from the bodies at 1c1e673; value conserved",
    "Candidate, creation bounds and every non-interval field of both previews identical to the first dry run",
    "Create interval now reported and equal to raw body keys 8/3: invalid_before 141341285 (21:28:05Z), invalid_hereafter 141341405 (21:30:05Z), width 120 slots; tip 141341269 ≤ start",
    "Applied script 0a58a516…6ea8c3 re-derived with pinned Aiken from the G1 blueprint",
    "Ledger gates CI0, E02-T02, G1, E07-T02 PASSED; provider probe ready; checkpoint matched"
  ],
  "nextAction": "Deployment authorization request to the technical lead (DEPLOY-AUTH-REQUEST-E07-D)."
}
```

```json
{
  "id": "DEPLOY-AUTH-REQUEST-E07-D",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "READY_FOR_REVIEW",
  "recordedAtUTC": "2026-12-11T21:45:00Z",
  "request": "Authorize the H3 operator to run the E07-D live Preprod deployment once at 1c1e673 with WP_SMOKE_MODE=authorized and --confirm-submit, signing the reference publish and the account Create with the disposable owner key (DEC-E07D-3), bound to the reviewed digests a1b7dc91…2580 and e103e358…e743.",
  "transactions": {
    "publishReference": "spends split #3 (30 tADA); 26.03671 tADA plus the V3 script 0a58a516…6ea8c3 to the reference holder; change 3.538937 tADA; fee 0.424353 tADA",
    "createAccount": "spends split #0 (35) and #1 (5); 30 tADA (principal 25, reserve 5) plus marker 0a58a516…6ea8c3.5750 to addr_test1wq993f…; change 9.545004 tADA; fee 0.454996 tADA; collateral split #2 (5 tADA), at most 0.682494 tADA forfeitable only on script failure"
  },
  "maxOutlay": "Fees 0.879349 tADA; 26.03671 tADA held at the reference holder (recoverable only with its key); 30 tADA locked in the account (owner-recoverable through the protocol); all on Preprod only.",
  "afterwards": "Depth ≥ 2 verification writes release/preprod/manifest-v1.json in the operator checkout. The operator posts it on PR #46; E07 (released for this step only) verifies it independently, commits it, syncs develop and gets green CI; the lead reviews and merges; then E07-D is accepted and E02-P released (still subject to A1–A3)."
}
```

```json
{
  "id": "DEC-E07-D-LIVE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-11T21:50:00Z",
  "approvedBy": "technical lead, 2026-12-11",
  "answers": "DEPLOY-AUTH-REQUEST-E07-D",
  "authorization": "One operator deployment at 1c1e67309dab7f941a312224771cbbddb1fa7a20, restricted to the reviewed reference publication and account Create transactions, signed with the disposable owner key under DEC-E07D-3.",
  "mustMatch": {
    "WP_REVIEWED_REFERENCE_DIGEST": "a1b7dc91f159a82a0f181e454b9317ed2e4f51ed1a73e99b4ffd1642678e2580",
    "WP_REVIEWED_CREATE_DIGEST": "e103e35855820b0ecb19c61a7c5ef64e95d7d38c81563f19e18abcdfe63ce743"
  },
  "approvedAllocation": "26.04 tADA reference output (26036710 lovelace), 30 tADA smart account (principal 25000000, reserve 5000000), estimated fees 0.88 tADA within the 2 tADA per-transaction bound.",
  "safeguards": "Interval window, fingerprint stop, key-hash binding, per-transaction typed DEPLOY PREPROD, persisted state before submission, reconciliation without blind resubmission, depth ≥ 2 before the manifest. No other transaction, retry with different inputs, or second deployment is authorized.",
  "afterDepth2": "Release E07 solely for independent manifest verification, commit, develop synchronization and green CI. The lead reviews; merge on acceptance; then E07-D PASSED and E02-P released subject to A1–A3.",
  "status": "Authorized; not yet executed."
}
```

```json
{
  "id": "E07-D-LIVE-PARTIAL",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "BLOCKED",
  "recordedAtUTC": "2026-12-11T21:39:13Z",
  "authorizedBy": "DEC-E07-D-LIVE",
  "head": "1c1e67309dab7f941a312224771cbbddb1fa7a20",
  "operatorReport": [
    "Reference publication a1b7dc91f159a82a0f181e454b9317ed2e4f51ed1a73e99b4ffd1642678e2580 included in block 5518029, valid_contract true, canonical hash and slot matched, depth 3, reference output persisted; change 3.538937 tADA received",
    "First run stopped on HTTP 404 /blocks/5518029 (confirmation read); the endpoint recovered",
    "Resume stopped before the Create approval prompt with [PROVIDER_UNAVAILABLE] Chain provider data or operation is unavailable",
    "State: prospectiveReferenceTxId and referenceTxOutRef correct, prospectiveCreationTxId null; seed #0, fee #1, collateral #2 unspent; no Create submitted"
  ],
  "leadAnalysis": "The message is the generic engine error (off-chain/engine/src/blockfrost.ts unavailable()), not the release getter (which names path and status). In the Create path the engine raises it for any non-2xx non-optional read (request(): !response.ok), a fetch error or timeout, or a malformed row. Most likely the same Blockfrost lag as run 1: begin()/finish() read /blocks/{height} of a block just returned by /blocks/latest (and canonicalTx reads /blocks/{height} of the tx block); a 404 there becomes this generic error. The resume logic itself is correct and is covered by the passing E07-D resume test; the fake chain does not model the lag. To be confirmed by the read-only diagnostic.",
  "finding": {
    "id": "E07D-5",
    "severity": "low (operability; no funds risk, fails closed before the prompt)",
    "summary": "Engine provider errors discard path and HTTP status, and the newest-block reads have no bounded retry. Not changed now (no unrelated changes); follow-up after E07-D."
  },
  "diagnostic": "evidence/e07d-resume-diagnostic.mjs (lead workspace, SHA-256 d6f0e43538a06e1f12c8ff1fd79e380be9cafef1e7d2a070cfb16d3275851a81): runs runPreprodDeployment on a copy of the state file, no key, sign callbacks throw, approval always declines, logs method/path/status per request.",
  "recovery": "Run the diagnostic; if it reaches the Create prompt with digest e103e358…e743, rerun the unchanged authorized live command (same state file) — the reference is reconciled, not republished. Pre-prompt failures are read-only; at most 3 attempts. Never edit or delete the state file.",
  "nextAction": "Operator: diagnostic, then the unchanged live command under DEC-E07-D-LIVE."
}
```

```json
{
  "id": "LEDGER-TIMESTAMP-CORRECTION-2026-12-11",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-11T21:39:13Z",
  "correction": "recordedAtUTC values in E07D-4-REVIEW (21:35Z), E07-D-DRYRUN-2 and DEPLOY-AUTH-REQUEST-E07-D (21:45Z) and DEC-E07-D-LIVE (21:50Z) were estimates written ahead of the actual time; the git commit times of f03c1ee, 1b536be and 5cd63e5 are authoritative. Content unchanged."
}
```

```json
{
  "id": "DEC-E07D-5-RELEASE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-11T21:46:24Z",
  "approvedBy": "technical lead",
  "context": "Read-only resume diagnostic passed (all provider requests 200, evaluations succeeded, Create digest matched); the live resume then failed again before the approval prompt with the generic engine PROVIDER_UNAVAILABLE. State re-verified: prospectiveCreationTxId null, reference output intact.",
  "scope": "E07 (sole writer, H1 wt/E07) on PR #46, release/frontend.mjs and verification/E07 only: identify the diagnostic-versus-live difference; one release-side fetch wrapper for the engine provider and getJson with sanitized method/path/status/error detail; bounded GET-only retries for newest-block 404, 429, 5xx and network errors; never retry POST (/tx/submit, evaluate); optional-404 semantics unchanged; regression tests for transient failures and partial-deployment resume.",
  "constraints": "No engine (E02) change without lead coordination. Construction, digests, validity window, approval prompt, state order and reconciliation unchanged. Preserve reference a1b7dc91…#0, the state file, seed and both fingerprints. No key access or broadcast. Green CI and lead review required.",
  "nextAction": "E07 implements and reports; lead reviews; operator reruns the read-only diagnostic and then the live resume under DEC-E07-D-LIVE."
}
```

```json
{
  "id": "E07D-5-REVIEW",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-11T22:06:43Z",
  "pr": "#46",
  "head": "5d904f350c40c84e5009faf27e5489039d4193a8",
  "tree": "524e1a2d152af46790ffd7517564c9f0647df370",
  "featureCommit": "8fe8098",
  "mergedDevelop": "896328ff (ordinary merge)",
  "scope": "release/frontend.mjs only (plus E07-D tests and progress): createProviderDiagnostics wraps every provider fetch of runPreprodDeployment (engine provider, getJson, profile build, verification); sanitized method/path/status/duration/error cause, Blockfrost short message redacted, value-free block field-type summary; GET-only retries (404 on /blocks/{number|hash}, 429, 5xx, network) 4 attempts, 400/1200/2800 ms; POST never retried; optional-404 reads unchanged; provider-class errors append the last 3 request lines. Engine (E02) untouched.",
  "rootCause": "Not deterministically identified by code reading (E07 and lead agree no live-only cause in preflight, key load, signer check or fetch binding); leading explanation a transient on the engine's back-to-back reads. Any recurrence now names the exact request.",
  "ci": "Run 48883212640 on the head: classify, fast, strict, ci-required SUCCESS.",
  "leadVerified": [
    "E07-D 6/6 on the head (throwaway clone, npm ci, builds)",
    "Mutation: disabling the /blocks 404 retry fails 2 of 6",
    "reviewDigestOfBody reproduces both reviewed digests a1b7dc91… and e103e358…",
    "No diff lines touch construction, digest, validity window, approval, state persistence or submit",
    "gitleaks clean on develop..head"
  ],
  "nextAction": "Operator: read-only diagnostic optional, then the unchanged live resume at 5d904f3 under DEC-E07-D-LIVE (code change only; bodies and fingerprints unchanged)."
}
```

```json
{
  "id": "E07-D-LIVE-DEPLOYED",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "WAITING",
  "recordedAtUTC": "2026-12-11T22:11:41Z",
  "authorizedBy": "DEC-E07-D-LIVE",
  "head": "5d904f350c40c84e5009faf27e5489039d4193a8",
  "result": {
    "accountId": "preprod:0a58a5167aa073ddc95e619a546a18ea98754eeeb115de63cb6ea8c3.5750",
    "referenceTxOutRef": "a1b7dc91f159a82a0f181e454b9317ed2e4f51ed1a73e99b4ffd1642678e2580#0",
    "creationTxId": "cdc2593f8fc5ed8c9dc71cc0ad1db09b8c96ac32ad4c5f91d1fdabc163e40245",
    "confirmation": {
      "slot": "141343747",
      "time": "2026-12-11T22:09:07Z",
      "blockHash": "caf306ee95aec273278235cf319d3f705bbc3bb021b8ce2aaca92bd0ccf913af",
      "depth": "2"
    },
    "scriptAddress": "addr_test1wq993fgk02s88hwftese54r2rr4fsa2wa6c3thnredh23sc68vqc3"
  },
  "leadChecks": [
    "Run log ~/warppact-ops/deploy-run-3.log: reference reconciled (not republished); Create prompt showed reviewed digest e103e358…e743, inputs split #0/#1, collateral #2, outputs 30 tADA + marker with datum d8798a01001a004c4b40d87a800000d87a8000d87a8000 and 9.545004 tADA change, fee 0.454996, interval 141343714–141343834, sole signer owner; one Create; gitleaks clean",
    "Manifest (operator output in wt/E07, untracked): validateExpectedManifest passes for owner d565…b09a and seed 41eaf9ff…#0; blueprint SHA matches the repo pin; applied script hash equals the G1 reconstruction"
  ],
  "nextAction": "E07 verifies the manifest independently against Preprod, commits it to PR #46, green CI; lead review and merge; then E07-D PASSED and release of E02-P (A1–A3 still required) and E07-Q."
}
```

```json
{
  "id": "GITLEAKS-EXCEPTION-E07-D-MANIFEST",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-11T22:14:59Z",
  "approvedBy": "technical lead (foundation/f0 merge authorization)",
  "entry": "46a40b609e95bd991c601352554103c979511d87:release/preprod/manifest-v1.json:generic-api-key:13",
  "reason": "False positive: line 13 is the public ownerKeyHash d565800ae0dac7b5ff425a68a06603c9250395806f03fd60b5e7b09a of the verified Preprod deployment manifest (sha256 3284048e…eb17c, byte-identical to the operator output).",
  "scope": "Exact fingerprint (commit, path, rule, line): cannot suppress credentials, signing keys, other files, other rules, other lines or any later commit touching the file.",
  "leadVerified": "gitleaks git on develop..46a40b6: 1 finding without the entry, 0 with it."
}
```

```json
{
  "id": "E07-D",
  "revision": "WP-PLAN-R2",
  "owner": "E07",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-11T22:49:37Z",
  "acceptedBy": "technical lead (merge authorized after independent on-chain verification), lead review",
  "pr": "#46",
  "head": "309fd27041af170f954237a1bb9653f5ef496c78",
  "merged": "b450fa6437a7f13867bbfded083bf95956949b3a",
  "mergedAtUTC": "2026-12-11T22:48:52Z",
  "tree": "e8be2c6dba9182153099f5c14aa99855e678241f",
  "mergedTreeEqualsHead": true,
  "artifact": {
    "name": "deployment-v1",
    "path": "release/preprod/manifest-v1.json",
    "sha256": "3284048e4f3b18c55e8119329aa3dfffa909312da05b4c26dfdbb5cee91eb17c",
    "manifestCommit": "46a40b609e95bd991c601352554103c979511d87"
  },
  "deployment": {
    "network": "preprod",
    "accountId": "preprod:0a58a5167aa073ddc95e619a546a18ea98754eeeb115de63cb6ea8c3.5750",
    "scriptAddress": "addr_test1wq993fgk02s88hwftese54r2rr4fsa2wa6c3thnredh23sc68vqc3",
    "referenceTxOutRef": "a1b7dc91f159a82a0f181e454b9317ed2e4f51ed1a73e99b4ffd1642678e2580#0",
    "creationTxId": "cdc2593f8fc5ed8c9dc71cc0ad1db09b8c96ac32ad4c5f91d1fdabc163e40245",
    "sourceSha": "5d904f350c40c84e5009faf27e5489039d4193a8"
  },
  "evidence": [
    "CI run 48888599808 on the head: classify, fast, strict, ci-required SUCCESS (strict passed on rerun of failed jobs; first attempt failed on the devnet faucet 'Topup failed' in the untouched scaffold contract integration test)",
    "Lead: E07-D + E07-T02 10/10 on the head; manifest unchanged by test runs",
    "Operator independent read-only checker (sha256 3e05e61f…928d, ~/warppact-ops/manifest-verify.log): ALL CHECKS PASSED at tip 5518229 — reference depth 201, Create depth 109, canonical blocks, reference holds 0a58…c3 and unspent, holder not script/owner, seed spent by Create, one account output with exactly 30 tADA + 1 marker, unspent, marker minted once, datum 121[1,0,5000000,122[],0,0,122[],0,122[],0] (version 1, seq 0, reserve 5000000, empty mandate)",
    "Offline: validateExpectedManifest, blueprint SHA, genesis pin and applied script re-derivation pass"
  ],
  "openFindings": "E07D-5 root cause not confirmed (sanitized diagnostics and bounded GET retries in place).",
  "dependents": "E02-P RELEASED (A1–A3 retained); E07-Q RELEASED."
}
```

```json
{
  "id": "RELEASE-E02-P-E07-Q",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "IN_PROGRESS",
  "recordedAtUTC": "2026-12-11T22:49:37Z",
  "approvedBy": "technical lead",
  "E02-P": "Released to E02 (H1 session). Prerequisites E02-T02, E07-D, E04-T01 PASSED. A1 (before funding), A2 (before any Preprod transfer), A3 (before any engine Preprod read) each require posted evidence and explicit lead/TL approval; A4/A5 unchanged. DEC-E02-SIGNER implemented within E02-P with tests and green CI before any live Pay. No broadcast without TL authorization.",
  "E07-Q": "Released to E07 (H1 wt/E07). Versioned system suite; no Preprod transactions; E07-T03 stays gated on E07-Q, G6, G7.",
  "unchanged": "All WP-PLAN-R2 dependencies: E02-T03 (E02-P, G1), E03-P (E02-P, E03-T01, E03-T02), E03-T03, E04-T02, E05-T03, E06-T03, E07-T03, E07-R, LEAD-SUBMIT."
}
```

```json
{
  "id": "DEC-LEAD-RESUME",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T00:35:21Z",
  "approvedBy": "technical lead",
  "decision": "Lead session resumes full technical-lead coordination: E02 technical checkpoint review, foundation integration of registry commit 254fd93, the planning/10 location correction, exclusive devnet scheduling, PR #50 review and E07-Q acceptance, critical-path scheduling and downstream gate releases.",
  "retainedByTL": "Private key custody, actual transaction signing and transaction-specific broadcast authorization. A4, A5 and live payment-smoke approvals stay gated. Technical checkpoint acceptance is never authorization to sign or broadcast.",
  "constraints": "Do not repeat A1–A3, redesign the architecture or relax financial invariants or verification requirements."
}
```

```json
{
  "id": "E02-P-A1",
  "revision": "WP-PLAN-R2",
  "owner": "E02",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T00:35:21Z",
  "approvedAtUTC": "2026-12-11T23:17:00Z",
  "approvalProvenance": "Technical lead acting directly with the E02 executor (H1, feat/e02-wallet-engine) while the lead session was unavailable (temporary authority recorded by E02 at 2026-12-11T23:13Z); confirmed to the lead in DEC-LEAD-RESUME.",
  "scope": "Identity and provisioning evidence before any funding (E02 runbook A1): DR-1 identity-only output, layout check, signer-user key self-check.",
  "evidence": "E02 records on feat/e02-wallet-engine: 0f463d4 (preparation), 5e2d2c1 (temporary authority, review hold), d808542 and a46f438 (packet review, recommendation), fc27ae7 (explicit approval). Public identities: owner d565800ae0dac7b5ff425a68a06603c9250395806f03fd60b5e7b09a, delegate 40bb7bf28d709b40b1e9b1dd4ed40226883c6262a2772b1524945d92 (addr_test1vpqtk7lj34cfks93axca6nk5qgngs0rzv238w2c4yj29mysy498h4), merchant 5a6e21922088a7efe8a2f28c32bd4cabebae99813b9bf1dbacd3d050; allocation principal 25000000, reserve 5000000, delegate pool 10000000.",
  "grants": "Preparation of A2 only; no funding, signing or broadcast."
}
```

```json
{
  "id": "E02-P-A2",
  "revision": "WP-PLAN-R2",
  "owner": "E02",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T00:35:21Z",
  "approvalProvenance": "Technical lead acting directly with the E02 executor (H1, feat/e02-wallet-engine) while the lead session was unavailable (temporary authority recorded by E02 at 2026-12-11T23:13Z); confirmed to the lead in DEC-LEAD-RESUME.",
  "scope": "Exact Preprod funding transfer, owner to delegate pool 2 × 5 tADA, with a separate exact-body signing authorization and single submission.",
  "evidence": "E02 commits fcae298 (unsigned review from public snapshot), 8daf896 (refreshed review, gated operator execution), e18d94d (exact-body signing authorization, submission hold), 75d5ca1 (verified owner witness, one-submission authorization), 0276a8e (confirmed funding, updated public allocation). Registry 254fd93 (prepare-funding helper paths, integrated on foundation/f0 as 695eeb4). Funding tx 554d0e6e8473fa586290d0a7ba2d9aab891fbc3150fcca4bcfcafb8c3220ef5e: #0 delegate fee 5 tADA, #1 delegate collateral 5 tADA, #2 owner seed 9914.658174 tADA."
}
```

```json
{
  "id": "E02-P-A3",
  "revision": "WP-PLAN-R2",
  "owner": "E02",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T00:35:21Z",
  "approvalProvenance": "Technical lead acting directly with the E02 executor (H1, feat/e02-wallet-engine) while the lead session was unavailable (temporary authority recorded by E02 at 2026-12-11T23:13Z); confirmed to the lead in DEC-LEAD-RESUME.",
  "scope": "Before any engine read of Preprod for E02-P: E07-D acceptance, manifest genesis, named checkpoint sources, DR-1 and DR-3, time sync.",
  "evidence": {
    "directory": "/Users/integral0830/warppact-ops/a3-evidence.iABG2K (operator host, 11 public files; started 2026-12-11 23:54:29 UTC)",
    "contents": "manifest-v1.json byte-identical to the repository manifest (sha256 3284048e…eb17c); DR-1 sha256 1ee0a7f4…66f; DR-3 sha256 a578586…85f (seed 554d0e6e…#2, delegate fee #0 and collateral #1, owner collateral 41eaf9ff…#2 5 tADA and fee headroom cdc2593f…#1 9.545004 tADA, chain point slot 141350040 block 50ebe426…dcd0, epoch 330, genesis and checkpoint pins); NTP +0.000958 s ± 0.120271 (time.apple.com), within ±1 s; local minus tip 49 s, within −2…120 s; provenance names the official Preprod peer snapshot and Koios as checkpoint sources and E07-D/PR #46/b450fa6.",
    "leadCheck": "Lead read the 10 non-manifest files on the operator host; values consistent with the above; the 6 gitleaks hits are generic-api-key on public key-hash fields only.",
    "records": "E02 commits ebb0e4e (evidence sequence), 8392d0d (acceptance recommendation, independent A4 account), 9c2d110 (explicit approval entry)."
  },
  "grants": "Engine Preprod reads for E02-P and the signer implementation slice. Not A4 or A5, any signing or any broadcast."
}
```

```json
{
  "id": "E02-P-SIGNER-STATUS",
  "revision": "WP-PLAN-R2",
  "owner": "E02",
  "state": "IN_PROGRESS",
  "recordedAtUTC": "2026-12-12T00:35:21Z",
  "commits": "9c2d110 (createDelegateSigner, D1 guard, 241 s quarantine, E02-P tests), addb49c (A4 DR-2 independent account identity); not yet on a PR to develop.",
  "executorReported": "Replacement executor (Claude) on the existing E02 worktree: E02-P 13/13, verification/E02 50/50, contract 11/11, ownership 2/2, build clean; Spend-pointer ordering fixed with regression coverage; timing-boundary and quarantine tests added.",
  "pendingLeadVerification": "Lead review of signer.ts against DEC-E02-SIGNER, broader regression, strict CI on a PR, ownership. Required before any live Pay.",
  "next": "A4 (Create signing for the independent E02 account, seed 554d0e6e…#2) requires DR-4 preview and TL approval; A5 and live smoke remain gated."
}
```

```json
{
  "id": "PLANNING-10-LOCATION-CORRECTION",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T00:35:21Z",
  "change": "planning/10: added a location note for WP-08, WP-11, WP-12, WP-13, WP-15, WP-16, whose named cases currently exist as precursor coverage in E02-T02, E04-T01 and E05-T02 files. Accountable tasks, environments, pass conditions and gates unchanged; precursor runs are not gate verdicts.",
  "reason": "Re-attributing the rows to the earlier tasks would have relaxed the devnet/integration acceptance requirement."
}
```

```json
{
  "id": "E07-Q-INC1-PR50",
  "revision": "WP-PLAN-R2",
  "owner": "E07",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T00:49:09Z",
  "pr": "#50",
  "head": "fd49673c1571b60fc369fd2fe5946f63955b5076",
  "merged": "368018b69e7307b025f70d4bbe7ebbafe4cb809a",
  "scope": "verification/E07/E07-Q.test.mjs (system suite v1.0.0) and progress note: evaluator rejects failing/empty/inflated aiken reports; WP-01..16 case existence (not a verdict); independent pinned aiken check (v1.1.24) with passing validator tests for WP-01..07, 09, 10.",
  "evidence": "CI run 48906474083 all four SUCCESS; lead code review (read-only apart from aiken check); E07-Q 4/4 against develop + the planning/10 note.",
  "notCovered": "Devnet/public cases (WP-08, 11, 12, 13, 16), MCP redaction (WP-15), independent-case list; E07-T03 gated on E07-Q, G6, G7. E07-Q task stays IN_PROGRESS."
}
```

```json
{
  "id": "LEDGER-PR51",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T00:49:09Z",
  "pr": "#51",
  "head": "133c982650704633d7914344295833b11105ec56",
  "merged": "532c6c716dcaac6ecbb1931a84e05d27076da41f",
  "mergedTreeEqualsHead": true,
  "scope": "Registry cherry-pick of E02 254fd93 (695eeb4), planning/10 location note, ledger (E07-D PASSED, releases, DEC-LEAD-RESUME, A1–A3, signer status).",
  "ci": "Run 48907553947 all four SUCCESS."
}
```

```json
{
  "id": "E02-P-SIGNER-REVIEW-PR52",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "WAITING",
  "recordedAtUTC": "2026-12-12T00:49:09Z",
  "pr": "#52",
  "head": "addb49c3db9ae111f603360f384cdc16c980a56b",
  "leadReview": "signer.ts conforms to DEC-E02-SIGNER (per-input records, identical-body reuse, BUSY until slotTime(ttl)+M, 4-record cap, W from decoded ttl, validToSlot equality, fixed 241 s monotonic quarantine, slot length ≤ 1000 ms and ttl×slot ≤ 120 s, fee ≤ 2 tADA and collateral ≤ 5 tADA, ledger-sorted Spend pointer, restricted input set, single signer, generic errors). E02-P 13/13; verification/E02 50/50 in three runs; one cold-run file-level failure did not reproduce (E02 asked to report any recurrence). Non-blocking: successor lovelace conservation not checked by the signer (validator-enforced).",
  "waitingOn": "E02 sync of develop 532c6c7 (removes the registry.json ownership flag) and green CI; then lead merge and E02-P signer acceptance. A4 needs DR-4 and TL approval; A5 and live smoke gated."
}
```

```json
{
  "id": "DEC-COMMIT-ATTRIBUTION",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T01:10:41Z",
  "approvedBy": "technical lead",
  "decision": "All commits by every session use the host git config with no Claude attribution: no Co-Authored-By Claude trailer and no 'Generated with Claude Code' PR line. History is kept as is: the trailers already on c2f3130 (develop), 9c2d110, addb49c, 9211523 and 1546770 (PR #52) are not rewritten and nothing is force-pushed.",
  "enforcement": "E02 and E07 sessions instructed; the lead checks commit messages for trailers at each PR review."
}
```

```json
{
  "id": "E02-P-SIGNER-PR52",
  "revision": "WP-PLAN-R2",
  "owner": "E02",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T01:25:09Z",
  "acceptedBy": "lead (DEC-LEAD-RESUME)",
  "pr": "#52",
  "head": "1546770ef220827ee080c50d03d23c1a88e9aaa0",
  "merged": "cfc0be9313a363a5c80eb434f59f878c08e44e90",
  "tree": "92ea50a78de00faf6e34879df25353e959244515",
  "mergedTreeEqualsHead": true,
  "scope": "off-chain/engine/src/signer.ts (createDelegateSigner, DEC-E02-SIGNER guard, fixed 241 s quarantine), E02-P tests, shared serialized engine build for verification/E02 (buildOnce in fixtures.mjs), A2 helper, G1 conformance test, runbook and progress.",
  "evidence": [
    "CI run 48910685417 on the head: classify, fast, strict, ci-required SUCCESS (and 48908584352 on 9211523)",
    "Lead: E02-P 13/13; verification/E02 50/50 warm ×3 and cold (dist removed) ×3; ownership and gitleaks clean",
    "Executor: old code failed cold (E02-T02 import of a half-written dist); prepare-funding was a fifth unguarded dist consumer, now guarded"
  ],
  "residualLimitations": "As approved in DEC-E02-SIGNER, plus: the signer does not check successor lovelace conservation (validator-enforced).",
  "attribution": "Commits 9c2d110, addb49c, 9211523, 1546770 carry Claude trailers; kept per DEC-COMMIT-ATTRIBUTION.",
  "taskState": "E02-P remains IN_PROGRESS: A4 (Create of the independent E02 account, seed 554d0e6e…#2) needs operator DR-4 and TL approval; A5 and live Pay smoke gated. E02-T03 and E03-P stay gated on E02-P.",
  "nextAction": "E02 prepares the A4 request (no signing)."
}
```

```json
{
  "id": "E02-P-A4-REQUEST",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "READY_FOR_REVIEW",
  "recordedAtUTC": "2026-12-12T01:32:34Z",
  "procedure": "off-chain/engine/README.md lines 515–637 at ba6ec01 (section sha256 ad3c7052…942d)",
  "dr4p": {
    "file": "/Users/integral0830/warppact-ops/a4-preview.20261212T013003Z/a4-create-preview.json",
    "sha256": "8c7d2fd4a3d16dfdb6224248699bef7bee53d697047057c8d748ce3824b7b7e3",
    "builtAtUtc": "2026-12-12T01:30:38Z",
    "operator": "TL, live Preprod reads, nothing signed"
  },
  "dr4vLead": "Block 2 at ba6ec01 on the file: all checks passed.",
  "independentLead": [
    "txId c05dfe00f3da7d3b040f118ce86fe078b6f8a04aa35e36a251e7a6c99f06c6bf = blake2b-256 of bodyCborHex; body embedded; witness set has no vkeys",
    "E07 release decoder (describeUnsignedTransaction): input 554d0e6e…#2 9914.658174 tADA (owner); outputs #0 30 tADA + 1 marker 34e38b24…5750 to addr_test1wq6w8zey…pudnu, datum d8798a01001a004c4b40d87a800000d87a8000d87a8000, no script ref; #1 9884.204586 tADA owner change; fee 0.453588; conserved",
    "collateral 41eaf9ff…#2 5 tADA (owner), total 0.680382, return 4.319618 to owner; sole signer owner d565…b09a; mint exactly 1 marker; no reference inputs",
    "validity 141355835–141355865 (01:30:35–01:31:05 UTC, expired preview)",
    "Applied script 34e38b24…cc3a re-derived both by the engine and by the pinned Aiken v1.1.24 path from the G1 blueprint with owner d565…b09a and seed 554d0e6e…#2; independent from E07-D (0a58…c3)"
  ],
  "requestedApproval": "A4: owner signs one Create for preprod:34e38b24a09e7665458d89b346f8b6504f2218a0ad6f69747996cc3a.5750 via the DR-4 page, rebuilt fresh at signing; the page summary must match this review (seed, script address, 30 tADA, marker, fee ≈0.45 tADA ≤ 2, collateral 41eaf9ff…#2 at risk ≤ 0.69 tADA).",
  "notGranted": "A5, Pay, live smoke."
}
```

```json
{
  "id": "DEC-E02-P-A4",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T01:33:59Z",
  "approvedBy": "technical lead",
  "answers": "E02-P-A4-REQUEST",
  "authorization": "One Create transaction for preprod:34e38b24a09e7665458d89b346f8b6504f2218a0ad6f69747996cc3a.5750, conditional on fresh verification against the DR-4P/DR-4V evidence: seed 554d0e6e…#2, script address addr_test1wq6w8zey…pudnu, 30 tADA, single marker, initial datum d8798a01001a004c4b40d87a800000d87a8000d87a8000, owner-only signer d565…b09a, fee and collateral within the reviewed bounds (collateral 41eaf9ff…#2).",
  "preserve": "E07-D account cdc2593f…#0 and the owner fee-headroom UTxO cdc2593f…#1 must not be spent.",
  "conditions": "No automatic retries; canonical confirmation at depth ≥ 2; save the public account descriptor.",
  "notGranted": "A5, A6, A7 and all subsequent transactions.",
  "openQuestion": "The DR-4 page signs through a CIP-30 wallet; the E02-P owner identity is the E07-D owner key file under the task-only exception. Signing path to be confirmed by the TL before execution.",
  "status": "Authorized; not yet executed."
}
```

```json
{
  "id": "DEC-E02-P-OWNER-SIGNING",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T01:35:43Z",
  "approvedBy": "technical lead",
  "decision": "No verified CIP-30 wallet controls owner d565…b09a; the owner is the protected owner.skey under the existing E02-P key-file exception. E02 implements an operator-only Create (A4) key-file signing procedure and prepares the Set (A5) procedure on the same infrastructure, without executing either.",
  "requirements": "Reuse engine builders, DR-4P/DR-4V checks and A2 signing primitives; fresh rebuild and verification; exact owner key-hash check; separate transaction-bound SIGN and SUBMIT confirmations; signed body unchanged; durable attempt marker before broadcast; exactly one submission, no automatic retry; canonical depth ≥ 2; public descriptor saved; synthetic-key tests; independent lead review.",
  "paths": "verification/E02/owner-keyfile.mjs, verification/E02/owner-keyfile.test.mjs registered to E02 (lead registry change).",
  "preserve": "E07-D account, owner collateral 41eaf9ff…#2 (collateral only) and fee headroom cdc2593f…#1 unchanged.",
  "notSubstitute": "CIP-30 owner acceptance remains a separate mandatory requirement.",
  "authorization": "Implementation authorized; A4 signing and broadcast remain subject to the reviewed operator procedure and transaction-specific approval; A5 not authorized."
}
```

```json
{
  "id": "DEC-CI-OPTIMIZATION",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "IN_PROGRESS",
  "recordedAtUTC": "2026-12-12T01:45:47Z",
  "approvedBy": "technical lead",
  "p0": "strict needs classify only (if classify succeeded); ci-required unchanged. Lead PR #55 (281d8f7) was correctly refused by the trusted ownership check because verify.yml and E07-T01 are E07-owned; PR closed, commit reverted on foundation/f0 (86b8b18); identical patch reassigned to E07 (path owner).",
  "p0Evidence": "E07-T01 10/10, mutation 1 fail; evaluateRequiredGate fail-closed for fast failure/cancel, strict cancel, classify failure, required NOT_RUN.",
  "baseline": "run 48910685417: classify 12 s, fast 374 s, strict 600 s, ci-required 10 s; wall 1009 s.",
  "p2Profile": "strict step 576 s: just build 29 s; Aiken rebuild 13 s and aiken test 47 s; E01 node suites 20 s; MeshJS unit 18 s; Yaci start 56 s; scaffold contract.integration.test.ts 373 s (two setPaused cycles each waiting PROPOSE_TTL_MS=180 s, about 360 s); post suites 16 s.",
  "p2Candidates": "(1) off-chain/src (lead-owned) devnet test: shorter proposal TTL on devnet only, about 300 s saving; needs TL decision because it is scaffold behaviour. (2) Duplicate Aiken compiles in just test (about 25 s). (3) Strict artifact misses devnet/.yaci-devnet.log (upload-artifact excludes hidden files): observability fix, E07-owned."
}
```

```json
{
  "id": "GITLEAKS-EXCEPTION-E02-OWNER-PKH",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T01:47:07Z",
  "fingerprint": "b83c4f7a2a7f8edb6ffbccd974b2c9260679d7d7:verification/E02/owner-keyfile.mjs:generic-api-key:22",
  "value": "Public owner payment key hash d565800ae0dac7b5ff425a68a06603c9250395806f03fd60b5e7b09a (Blake2b-224 of the owner verification key), already public in the allocation, ledger and A4 packet; not a credential.",
  "scope": "Exact commit:path:rule:line, so it cannot suppress any other finding; E02 renamed the constant at fb6e698, so the current tree has no finding.",
  "evidence": "lead gitleaks 8.24.3 over develop..feat/e02-wallet-engine: 1 finding without the entry, 0 with it; full --all history scan 0 with it."
}
```

```json
{
  "id": "E02-P-OWNER-SIGNING-PR54",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T02:10:37Z",
  "decision": "DEC-E02-P-OWNER-SIGNING",
  "pr": "#54 merged (ordinary merge) into develop 990942548d41a0b8e74e84cf66bdcdef6c1af81e; head 16b9d1e1df564ad076a9a8e47e31cedc1da29ad1, tree 7b71076e52c3c412dde01138550a9c45bf627847 equals merged tree; CI run 48915820133 green on all four jobs.",
  "leadReview": "b83c4f7: 14/14 clean clone; engine request() has no retry; verifyCreation requires depth >= 2; mutations (no marker, submit retry, no depth check) each caught. Findings F1 read-only confirm after submit, F2 expiry check before marker, F3 full Set confirmation: fixed at 6efd0fa/fb6e698, 67/67 cold in clean clone, F2 mutation caught. No change to engine/src or release/frontend.mjs; no Claude trailers.",
  "operatorPath": "off-chain/engine/README.md section 'A4/A5 operator signing with the protected owner key file'.",
  "limits": "Preprod path (real provider, real owner.skey loader, ttl 120 on Preprod) unexercised; synthetic fake chain only. CIP-30 owner acceptance remains separately mandatory.",
  "authorization": "A4 signing and broadcast need the TL's go for this procedure under DEC-E02-P-A4; A5, A6, A7 not authorized."
}
```

```json
{
  "id": "DEC-E02-P-A4-LIVE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T02:12:02Z",
  "approvedBy": "technical lead",
  "authorization": "Reviewed key-file operator procedure (verification/E02/owner-keyfile.mjs at 16b9d1e1df564ad076a9a8e47e31cedc1da29ad1, merged as develop 9909425) for one Create of preprod:34e38b24a09e7665458d89b346f8b6504f2218a0ad6f69747996cc3a.5750, conditional on the fresh transaction matching the approved A4 parameters and passing all checks; operator types SIGN and SUBMIT manually after reviewing the summary.",
  "preserve": "E07-D account, owner collateral 41eaf9ff…#2 (collateral only) and fee headroom cdc2593f…#1.",
  "conditions": "No automatic resubmission or replacement transaction; uncertain outcomes reconciled only through the read-only confirm command; canonical depth >= 2; public descriptor saved.",
  "notGranted": "A5, A6, A7 and all subsequent transactions.",
  "status": "Authorized; not yet executed."
}
```

```json
{
  "id": "E02-P-A4-ATTEMPT-1",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "BLOCKED",
  "recordedAtUTC": "2026-12-12T02:20:01Z",
  "decision": "DEC-E02-P-A4-LIVE",
  "operatorReport": "Fresh body checks passed; signed body byte-identical with one verified owner witness; SUBMIT returned RECONCILE_REQUIRED (exit 1). No resubmission.",
  "txId": "6fe66395b7cd91f6cbaf2110415bbdbfac1d651aeff0916f05322cf149bcf474",
  "validity": "141358553–141358673 (02:15:53–02:17:53 UTC)",
  "marker": "/Users/integral0830/warppact-ops/e02p-runtime/e02p-a4-attempt.json written 2026-12-12T02:16:28.218Z; signedCborSha256 69ddddedd3181331b9550bf7d5bb09e1d8514c9add82eb84c652ffbb55b2332d; holds the public descriptor.",
  "leadReconciliation": "Read-only via public Koios Preprod API at 02:19:28Z: tx_status not found; blocks 5518812 (slot 141358698), 5518813 (141358737), 5518814 (141358756) are past the ttl; no transactions at addr_test1wq6w8zey…pudnu; seed 554d0e6e…#2 (9914.658174 tADA), collateral 41eaf9ff…#2, fee headroom cdc2593f…#1 and E07-D account cdc2593f…#0 all unspent.",
  "conclusion": "NOT INCLUDED and can no longer be included (validity expired, three blocks past ttl, seed unspent). Nothing spent, no collateral consumed, E07-D and preserved UTxOs intact.",
  "rootCause": "Undetermined. Engine provider.submit() first runs identity() GETs (/blocks/{checkpoint}, /genesis) and then POST /tx/submit; any failure of either, including a ledger rejection (HTTP 400), maps to the generic PROVIDER_UNAVAILABLE, and the CLI withholds details. Whether the POST was sent is unknown. First live use of the engine submit path on Preprod.",
  "next": "Marker is to be archived (mv, never delete). No new attempt without sanitized submit diagnostics and a new TL transaction-specific approval."
}
```

```json
{
  "id": "DEC-E02D-1",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "IN_PROGRESS",
  "recordedAtUTC": "2026-12-12T02:21:31Z",
  "approvedBy": "technical lead",
  "scope": "E02: sanitized Blockfrost submit diagnostics (stage, method, endpoint, status, provider reason) and outcome categories NOT_SUBMITTED / REJECTED / ACKNOWLEDGED / AMBIGUOUS; GET-only bounded retries per E07D-5; POST never retried; markers and reconcile preserved; regression tests (identity failure, 400 ledger rejection, 429, timeout, mismatching ack, at-most-once POST); read-only diagnose action (identity reads, fresh unsigned Create, evaluate-only).",
  "resolved": "E02-P-A4-ATTEMPT-1 resolved as not included; marker archived, not deleted.",
  "authorization": "No signing or broadcast; new A4 attempt needs a new TL approval after verification; A5–A7 gated."
}
```

```json
{
  "id": "E02D-1-PR59",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T02:46:41Z",
  "decision": "DEC-E02D-1",
  "pr": "#59 merged (ordinary merge) into develop 76e5ab40299abc981bc3a2f1bc474b56ae8eeddb; head cec86deef64f6c789d84e60e320ee8503d1f9172, tree 946e697567593d69055517d8aa1ad88800a52cbd equals merged tree; CI run 48919346815 green on all four jobs.",
  "leadReview": "Clean clone: E02 79/79 cold, E04 51/51 (downstream engine consumer unaffected). Mutation network-error->REJECTED caught (1 fail); E02's POST-retry mutation caught (3 fails). ContractError codes preserved (ProviderFailure subclass). POST /tx/submit and /utils/txs/evaluate attempted once; GET retries 4 at 400/1200/2800 ms on Preprod.",
  "findings": "(minor) scrub test uses a project id that also matches the generic preprod pattern, so removing the explicit project-id redaction is not caught; real Blockfrost ids are covered by both. (note) release/frontend.mjs adds its own GET retry layer over the engine, up to 16 read attempts, never POST; E07 follow-up. (note) a death mid-POST leaves a marker without submitOutcome: treat as AMBIGUOUS.",
  "next": "Operator runs read-only diagnose; A4 attempt 2 needs a new TL approval."
}
```

```json
{
  "id": "E02D-1-DIAGNOSE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T02:51:46Z",
  "operator": "TL ran owner-keyfile.mjs diagnose from detached worktree wt/E02-diagnose at cec86deef64f6c789d84e60e320ee8503d1f9172 (owner-keyfile.mjs bbbbb1f3…ff24, blockfrost.ts 6347f37a…6ce5); exit 0; no key, no signing, no submission.",
  "log": "/Users/integral0830/warppact-ops/e02p-diagnose.20261212T025016Z.log (869 bytes; no credential patterns)",
  "result": "Identity /blocks/5215715, /genesis, /blocks/latest OK. Fresh unsigned Create d61e8df1…5bcf: input 554d0e6e…#2, collateral 41eaf9ff…#2, fee 453588, collateral at risk 680382, 30000000 + marker 34e38b24…5750 at addr_test1wq6w8zey…pudnu, datum d8798a01001a004c4b40d87a800000d87a8000d87a8000, all DR-4V checks passed. Blockfrost evaluate: MINT 0 mem 213074 steps 77498420.",
  "leadAnalysis": "Create body and script evaluation are valid on Preprod, so attempt 1 was not a script or body defect. Its cause stays undetermined (most likely a transient provider failure in identity reads or the POST); the attempt-2 path now classifies any failure. Koios: attempt-1 tx still absent; seed, collateral, fee headroom and E07-D account unspent."
}
```

```json
{
  "id": "DEC-E02-P-A4-ATTEMPT-2",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T02:52:39Z",
  "approvedBy": "technical lead",
  "authorization": "One fresh Create for preprod:34e38b24a09e7665458d89b346f8b6504f2218a0ad6f69747996cc3a.5750 with owner-keyfile.mjs at cec86deef64f6c789d84e60e320ee8503d1f9172 from wt/E02-diagnose; conditional on all integrity checks passing and the fresh transaction matching every approved A4 parameter; operator types SIGN and SUBMIT manually.",
  "conditions": "Preserve all attempt markers and diagnostic logs; no automatic retry or replacement transaction; A4 acceptance needs independent canonical confirmation at depth >= 2.",
  "notGranted": "A5, A6, A7 and all subsequent transactions.",
  "status": "Authorized; not yet executed."
}
```

```json
{
  "id": "E02-P-A4",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T02:57:12Z",
  "decision": "DEC-E02-P-A4-ATTEMPT-2",
  "txId": "0020803159ed74b069675986ea8c60160b475ab30469459fd31f569be6089c2a",
  "accountId": "preprod:34e38b24a09e7665458d89b346f8b6504f2218a0ad6f69747996cc3a.5750",
  "inclusion": "block 5518914 c165c5482bc9d2e71b9f12cc449eb1381229a4a011773dfde08f0d903e3a106a, slot 141360918 (validity 141360868–141360988); followed by 5518915 87d79082…416f and 5518916 15dddc60…5c9f: depth 3 at verification (public Koios, independent of the operator's Blockfrost).",
  "onChain": "input 554d0e6e…#2 only (now spent); collateral 41eaf9ff…#2 (not consumed, still unspent); output #0 addr_test1wq6w8zey…pudnu 30000000 lovelace + exactly one 34e38b24…cc3a.5750, inline datum d8798a01001a004c4b40d87a800000d87a8000d87a8000, no reference script; #1 owner change 9884204586; mint exactly one marker under 34e38b24…cc3a; fee 453588; no withdrawals or certificates.",
  "preserved": "E07-D account cdc2593f…#0 (30 tADA + 0a58…c3.5750, datum unchanged) and fee headroom cdc2593f…#1 (9.545004 tADA) unspent.",
  "descriptor": "/Users/integral0830/warppact-ops/e02p-runtime/e02p-descriptor.json sha256 5e978a49eb8e2f1cefd3e200e9eb77d6a9d5375382cb39f953195c7cc19882cf: accountId, owner d565…b09a, seed 554d0e6e…#2, scriptHash 34e38b24…cc3a, blueprint ed71b822…baae, creationTxId 0020803…9c2a, genesis 162d29c4…bd86 — all match.",
  "marker": "e02p-a4-attempt.json preserved (submitOutcome ACKNOWLEDGED 2026-12-12T02:55:14.359Z, signedCborSha256 e78784d7…867d); attempt-1 marker and diagnose/attempt-2 logs preserved.",
  "next": "E02 released to prepare the A5 request (no signing). A5, A6, A7 not authorized."
}
```

```json
{
  "id": "CRITICAL-PATH-2026-12-12T03Z",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "RECORDED",
  "recordedAtUTC": "2026-12-12T03:00:28Z",
  "now": "H39 (2026-12-12 03:00 UTC / 08:30 IST); H66 freeze 2026-12-13 06:00 UTC (27 h left); H78 2026-12-13 18:00 UTC.",
  "passed": "G0, F0, CI0, G1 (E01-T03), G3 (E04-T01), E01-T01/T02, E02-T01/T02, E03-T01/T02, E05-T01/T02, E06-T01/T02, E07-T01/T02, E07-D; E02-P A1–A4.",
  "remaining": "E02-P (A5 Set, A6 signer, A7 first Pay) -> E02-T03/G2 -> E03-P -> E03-T03/G4; E04-T02 (G2,G3) -> E04-T03/G5 -> E05-T03/G6 and E06-T03/G7 -> E07-T03 -> E07-R/G8 -> LEAD-SUBMIT/G9.",
  "revisedTargets": {
    "A5 signed": "H41 05:00Z",
    "E02-P passed (A7)": "H43 07:00Z",
    "G2": "H47 11:00Z",
    "E03-P disposition": "H46 10:00Z",
    "G4": "H52 16:00Z",
    "G5": "H56 20:00Z",
    "G6/G7": "H60 00:00Z 13 Dec",
    "E07-T03": "H63 03:00Z",
    "G8": "H66 06:00Z",
    "G9": "H76 16:00Z"
  },
  "slip": "E02-P planned H26–H29; now about 14 h late, consuming all schedule buffer up to G8.",
  "blockers": "B03 x402 probe deadline H42 cannot be met (E03-P waits on E02-P); TL decision needed. No live E03 or E06 executor session on H1 inventory. Intermittent 600 s scaffold devnet-test hang in strict CI (pre-existing; diagnosed with phase logs).",
  "risks": "Provider flakiness on live submits; human availability for A5–A7 approvals and overnight G5–G7; strict CI cost about 10–16 min per PR."
}
```

```json
{
  "id": "E04-ENGINE-COMPAT-REVIEW-76e5ab4",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "RECORDED",
  "recordedAtUTC": "2026-12-12T03:00:56Z",
  "e04Review": "Gateway at 8ac8e97 needs no change for engine 76e5ab4: WalletPort.submitDirect returns a TxId or throws; reconcile.ts send() maps any throw, wrong txId or timeout to reconciliation_required (fail closed, no new payment). The only re-send (reconcile.ts:211-216) rebroadcasts the identical stored signed bytes while observe() is unseen and slot <= valid_to_slot; the lead accepts this as idempotent (one txId can be included at most once; WP-12).",
  "gaps": "Outcome category not on WalletPort V1 (no V1 change; treat all failures as ambiguous); 429 on submit is classed REJECTED by the engine and must not be read as 'not sent' by the gateway (it is not); authorizePay/submitDirect/observe are still unavailable until E02-T03 (the G2 wait).",
  "held": "E04-T02 fixture/runbook prep held by E04 under its user's standing instruction not to start T02 before G2; needs the TL's direct go-ahead in the E04 session."
}
```

```json
{
  "id": "DEC-B03-DEADLINE",
  "revision": "WP-PLAN-R2 (amendment D12)",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T03:01:25Z",
  "approvedBy": "technical lead",
  "amendment": "B03 x402 probe deadline H42 -> H50 (2026-12-12 14:00 UTC / 19:30 IST). Recorded in planning/14 D12 and the planning/11 B03 row.",
  "conditions": "Max 4 h active probe, stop earlier when exhausted; all x402 compatibility, settlement and script-payer criteria unchanged; no extension beyond H50 without separate approval; on failure activate the existing authorized direct ADA fallback immediately and flag P0-07/G4 incomplete; no live-commerce claim without verified settlement evidence; H66, H76, H78 unchanged.",
  "dependencyImpact": "E03-P START still needs E02-P; E03-T03/G4 and E04-T03/G5 targets follow CRITICAL-PATH-2026-12-12T03Z. Fallback path prepared concurrently."
}
```

```json
{
  "id": "E06-REASSIGN-H1",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "RECORDED",
  "recordedAtUTC": "2026-12-12T03:04:41Z",
  "approvedBy": "technical lead",
  "reason": "H3 and the E06 agent session are unavailable.",
  "change": "E06 writer moves from H3 to H1. Branch feat/e06-web-wallet unchanged; new worktree /Users/integral0830/warppact-work/wt/E06 created from origin/feat/e06-web-wallet at 3c0a508 (clean). Ports 8561-8564 unchanged (no H1 conflict).",
  "state_at_handoff": "E06-T01 and E06-T02 PASSED; PRs #11, #19, #26 merged; PR #47 merged into the feature branch; feature tip 3c0a508 is an ancestor of develop. Nothing in review.",
  "singleWriter": "The H3 E06 session must not push again. Any unpushed H3 commits are unrecoverable from H1 and are not assumed; the replacement resumes from 3c0a508 and planning/progress/E06.md.",
  "remaining": "Preparation only until gates: GP-07 progress correction, submit-outcome rendering review (AMBIGUOUS never success), E06-T03 fixtures and runbook. E06-T03 START needs G2 and G5. Open lead items from the E06 progress: web server side for just frontend (startLive throws), pairing-code field, PR #19 Low findings.",
  "priority": "Below E02 A5-A7 and E03 merchant confirmation; runs only where H1 resources permit."
}
```

```json
{
  "id": "E02-P-A5-MERCHANT-CONFIRMED",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "RECORDED",
  "recordedAtUTC": "2026-12-12T07:07:40Z",
  "evidence": "E03 offline confirmation: addr_test1vpdxugvjyzy20mlg5tegcv4afj47ht5esyaehuwm4nfaq5q4n47xz is a testnet enterprise key address, key hash 5a6e21922088a7efe8a2f28c32bd4cabebae99813b9bf1dbacd3d050, distinct from owner and delegate; matches e02p-allocation.json, E02 DR-1 and the A5 draft grant. Lead independently matched ~/warppact-ops/merchant.addr and merchant.keyhash. Not A5 approval and not proof of key custody."
}
```

```json
{
  "id": "DEC-B03-SELFHOST-REMOVED",
  "revision": "WP-PLAN-R2 (amendment D13)",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T07:07:40Z",
  "approvedBy": "technical lead",
  "decision": "Self-hosted facilitator step removed from B03; hosted no-go activates direct ADA fallback immediately. Probe wiring requirements: single broadcaster per attempt, at-most-once marker, pre-signature term checks, fresh successor state, quote only after signer READY (241 s quarantine untouched). Probe price 2000000 lovelace. Live x402 settlement, A5, A6, A7 not approved."
}
```

```json
{
  "id": "DEC-A6-SIGNER-LAUNCHER",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T07:17:42Z",
  "approvedBy": "technical lead",
  "decision": "The live delegate signer launcher is assigned to E02 as part of A6, in new E02 paths verification/E02/signer-launch.mjs and its test (registered here). It reuses the accepted signer implementation off-chain/engine/src/signer.ts and the protected H1 runtime; no signer implementation in E03 or E04 (gateway main.ts 'signer' stays E04-T02 and is not used for A6).",
  "requirements": "Preserve signer identity, IPC authentication, filesystem permissions and the 241 s quarantine; verifiable readiness via an authenticated IPC status call (a manual WP_SIGNER_READY flag alone is insufficient); E03 receives non-secret connection settings and the confirmed post-A7 account state; offline launcher tests before any live startup authorization.",
  "secretScan": "PR #42 at 23d68cc: merchant key hash is a literal public value; local gitleaks over the PR range found no leaks; no exception or renaming involved.",
  "notApproved": "A5, A6 signer startup, A7 payment and live x402 settlement."
}
```

```json
{
  "id": "E03-PR42-REVIEW-23d68cc",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "WAITING",
  "recordedAtUTC": "2026-12-12T07:21:42Z",
  "ci": "PR #42 head 23d68cc green (classify, fast, strict, ci-required).",
  "review": "probe.ts design accepted: marker before the only send, facilitator path refuses engine submit, fallback needs a new quote and new txId after proven expiry, signer readiness before quote, fresh confirmed state. Lead cold run commerce 50/50. Mutation: quote-before-ready caught; NOT caught: fallback retirement weakened to any non-included observation, and facilitator-path submit pass-through. Required: tests pinning both, pushed with 22fc114 (settle/delivery capture) and a develop sync in one push.",
  "risk": "A verify-only probe hands valid signed payment bytes to the hosted facilitator, which could broadcast them until ttl; the probe run therefore needs its own TL payment authorization.",
  "secretScan": "Literal public merchant hash; gitleaks clean over the PR range; no exception."
}
```

```json
{
  "id": "E02-P-A5-DIAGNOSE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T07:22:46Z",
  "run": "TL ran diagnose-set from wt/E02-a5 at fe9cf64 (owner-keyfile.mjs a3788763…f28e, blockfrost.ts 6347f37a…6ce5); exit 0; no key, no signing, no submit. Log ~/warppact-ops/e02p-diagnose-set.20261212T072054Z.log (no credential patterns).",
  "leadVerification": "Successor datum decoded independently: version 1, seq 0->1, reserve 5000000 and spent 0 preserved, ceiling Some(10000000), enabled 1, delegate 40bb7bf2…5d92, cap 3000000, merchant enterprise key 5a6e2192…d050 with no stake credential, expiryMs 1797232854879 (2026-12-14T07:20:54.879Z, 48 h). Inputs 0020803…#0 (state) and #1 (owner fee) only; collateral 41eaf9ff…#2; state output 30000000 + one marker; fee 481066; collateral risk 721599; SPEND ex-units mem 445532 steps 162130096. Koios: all inputs, collateral, delegate Pay UTxOs 554d0e6e…#0/#1, E07-D account and fee headroom unspent; diagnostic tx 273ebf57… not on chain (unsigned, expected)."
}
```

```json
{
  "id": "E02-P-A5-REQUEST",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "READY_FOR_REVIEW",
  "recordedAtUTC": "2026-12-12T07:22:46Z",
  "request": "One owner-signed Set from wt/E02-a5 at fe9cf64, expiry re-stamped to set time + 48 h, TL enters SIGN and SUBMIT, attempt marker e02p-a5-attempt.json, no automatic retry or replacement, confirmation at depth >= 2, independent lead verification before acceptance. A6, A7 and live x402 not included."
}
```

```json
{
  "id": "DEC-E02-P-A5",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T07:24:09Z",
  "approvedBy": "technical lead",
  "scope": "One owner-signed Set on preprod:34e38b24a09e7665458d89b346f8b6504f2218a0ad6f69747996cc3a.5750: limit 10000000, cap 3000000, delegate 40bb7bf2…5d92, merchant addr_test1vpdxugvj…n47xz, expiry 48 h from Set execution, fee input 0020803…#1, collateral 41eaf9ff…#2.",
  "conditions": "All pinned integrity checks (fe9cf64, owner-keyfile.mjs a3788763…f28e, blockfrost.ts 6347f37a…6ce5) pass and the fresh transaction matches the approved grant; TL enters SIGN and SUBMIT; no automatic retry or replacement; attempt marker preserved; independent canonical confirmation at depth >= 2 before acceptance.",
  "notApproved": "A6, A7, the x402 probe and live settlement."
}
```

```json
{
  "id": "E02-P-A5",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T07:27:31Z",
  "decision": "DEC-E02-P-A5",
  "txId": "943cff447b01e318d1fcf3f489f2c3fcea36c1fc1df7b14e61f16fcd0a7a409c",
  "inclusion": "block 5519665 f2ecf7ec918493935ca14adf8c41ca668a190126453f4ad306d490e350a88cdf, slot 141377146 (validity 141377090–141377210); tip 5519668 at verification (depth >= 2), public Koios.",
  "onChain": "inputs 0020803…#0 (state) and #1 (owner fee) only, both now spent; collateral 41eaf9ff…#2 not consumed; no mint; fee 481066. Successor 943cff44…#0: 30000000 + one 34e38b24…cc3a.5750, datum = diagnose-set datum except expiry 1797233055336 (2026-12-14T07:24:15.336Z): seq 1, ceiling 10000000, spent 0, enabled 1, delegate 40bb7bf2…5d92, cap 3000000, merchant 5a6e2192…d050 enterprise. Owner change 943cff44…#1 9883723520; value conserved.",
  "preserved": "delegate Pay UTxOs 554d0e6e…#0/#1, E07-D account cdc2593f…#0 and fee headroom cdc2593f…#1 unspent.",
  "marker": "e02p-a5-attempt.json txId matches, submitOutcome ACKNOWLEDGED; log has no credential patterns.",
  "next": "A6 launcher review; A6 and A7 not approved."
}
```

```json
{
  "id": "E02-P-A6-LAUNCHER-PR63",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T07:36:39Z",
  "decision": "DEC-A6-SIGNER-LAUNCHER",
  "merge": "PR #63 head ba8eecb (tree e60e3a7c) merged to develop 92c94948, tree equal; CI run 48947189194 all green attempt 1.",
  "review": "Lead cold E02 90/90. Launcher reuses engine createDelegateSigner and E04 worker/preflight; status served by the same process on signer-status.sock (HMAC both ways, server and client nonces, READY or BUSY+quarantineEndsAtMs only); delegate key buffer zeroed after load; start runs under env -i with no provider or allocation; config writes public values only; Pay verifyPay checks inputs, collateral, delegate-only signer, successor datum, merchant exactly 2000000, delegate change, fee/collateral bounds, validity <= 121 slots, redeemer bytes; marker before one submit; confirm at depth >= 2. Mutations caught: quarantine 241000->240000 (2 failures), status request HMAC skipped (1).",
  "pins": "signer-launch.mjs 3be55eb3…8a71, signer.ts 81c691a9…56b1, owner-keyfile.mjs f646e4da…50dc, blockfrost.ts 6347f37a…6ce5.",
  "hostCheck": "A1 layout present on H1 (names and modes only): users warppactsigner/gateway/agent, group warppactipc 705 (member warppactgateway), /opt/warppact-e02p/{signer,key} restricted to warppactsigner, tools/node. /opt/warppact-e02p/repo absent.",
  "notApproved": "A6 signer start, A7 Pay, x402 probe, live settlement."
}
```

```json
{
  "id": "DEC-E02-P-A6",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T07:37:26Z",
  "approvedBy": "technical lead",
  "scope": "Part 1 setup and one protected delegate signer startup from ba8eecb (signer-launch.mjs 3be55eb3…8a71, signer.ts 81c691a9…56b1, owner-keyfile.mjs f646e4da…50dc, blockfrost.ts 6347f37a…6ce5).",
  "conditions": "All integrity, configuration and isolation checks pass; config reports state 943cff44…#0 and authority end 2026-12-14T07:24:15.336Z; full 241 s quarantine; authenticated READY via signer-status.sock.",
  "notApproved": "A7 payment, x402 probe and live settlement."
}
```

```json
{
  "id": "E02-P-A6",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T07:45:12Z",
  "decision": "DEC-E02-P-A6",
  "evidence": "Signer process pid 16936 runs as warppactsigner from /opt/warppact-e02p/repo (ba8eecb) under env -i, started 2026-12-12T07:39:40Z; TL-reported authenticated health READY with quarantine end 07:43:42.460Z (>= 241 s after process start). Public signer-config.json: source state 943cff44…409c#0, authority end 1797233055336 (2026-12-14T07:24:15.336Z), delegate 40bb7bf2…5d92, payTo addr_test1vpdxugvj…n47xz, pool fee 554d0e6e…#0 and collateral 554d0e6e…#1, ttlSlots 120, layout uids 702/703/704 gid 705.",
  "gap": "Lead cannot read the signer directory or query status directly (no sudo); READY is the TL's health output, consistent with process start time."
}
```

```json
{
  "id": "E03-PR42-MERGED",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T07:45:12Z",
  "merge": "PR #42 head 3e5fa00 (tree 0e70e87e) merged to develop 2f4b0e193945e68b9c09e86c86714fc9654d0726, tree equal; CI run 48947995612 green.",
  "review": "Signer status swap: quote only on authenticated READY; BUSY, unreachable, wrong secret and bad-MAC READY refuse before any quote, sign or send. Lead cold commerce 63/63; ignoring status caught. Earlier mutations at 22652ad caught. This is E03-P preparation, not E03-P evidence."
}
```

```json
{
  "id": "E02-P-A7-PREVIEW",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T07:47:30Z",
  "evidence": "TL-run preview-pay from /opt/warppact-e02p/repo (ba8eecb), exit 0, all DR-5 checks matched: fee 494471, collateral risk 741707, successor 28000000, spent 2000000, remaining 8000000. No signer call, nothing sent."
}
```

```json
{
  "id": "DEC-E02-P-A7",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T07:47:30Z",
  "approvedBy": "technical lead",
  "scope": "One delegate-signed Pay of exactly 2000000 lovelace from preprod:34e38b24…cc3a.5750 to addr_test1vpdxugvj…n47xz via the running A6 signer, conditional on the fresh transaction matching the preview.",
  "conditions": "TL enters SIGN and SUBMIT; marker e02p-a7-attempt.json before one submit; no retry or replacement; confirmation at depth >= 2 and independent lead verification.",
  "notApproved": "Signer restart with rotated pool, x402 probe and live settlement."
}
```

```json
{
  "id": "E02-P-A7-ATTEMPT-1-AIKEN-PATH",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "BLOCKED",
  "recordedAtUTC": "2026-12-12T07:50:17Z",
  "event": "A7 pay under warppactgateway failed before SIGN: [PROVIDER_UNAVAILABLE] Pinned Aiken parameter application is unavailable, exit 1. Nothing signed or sent; no retry. Signer still READY.",
  "rootCause": "off-chain/engine/src/descriptor.ts runAiken uses execFile('aiken') resolved via PATH; the gateway env -i PATH=/usr/bin:/bin has no aiken, and the pinned binary exists only under the operator's ~/.aiken (not reachable by warppactgateway). preview-pay passed because it ran as the operator.",
  "reproduction": "Lead, own uid: env -i PATH=/usr/bin:/bin HOME=/var/empty -> createScriptSource fails; with a tools dir holding the pinned binary prepended to PATH and HOME=/var/empty -> verify(descriptor) returns scriptHash 34e38b24…cc3a (match).",
  "fix": "Operational only, no code change: install the pinned binary (aiken v1.1.24+bacbeb3, sha256 49ecb9d12452d97a4ae8a25e66f930cd26f486e708b6296eb1f42a919c1bb717) root:wheel 0755 at /opt/warppact-e02p/tools/aiken and set PATH=/opt/warppact-e02p/tools:/usr/bin:/bin in the gateway pay environment only. Signer environment unchanged. Verify with read-only preview-pay under the exact gateway environment before the authorized pay."
}
```

```json
{
  "id": "E02-P-A7",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T07:56:55Z",
  "decision": "DEC-E02-P-A7",
  "txId": "eabfae17708417fa205f5875a6690ae9a1e08d599ede6b3343796589039d66f8",
  "inclusion": "block 5519733 0d71bf7363a7d2fe…, slot 141378884 (validity 141378839–141378959); tip 5519740 at verification (depth >= 2), public Koios.",
  "onChain": "inputs 943cff44…#0 (account, 30000000) and delegate fee 554d0e6e…#0 (5000000) only; collateral 554d0e6e…#1 not consumed; no mint; fee 494471. Outputs: #0 account successor 28000000 + one 34e38b24…cc3a.5750, datum seq 2, spent 2000000, ceiling 10000000, cap 3000000, enabled, delegate/merchant/expiry unchanged; #1 merchant addr_test1vpdxugvj…n47xz exactly 2000000 plain ADA; #2 delegate change 4505529. Value conserved (35000000 = 34505529 + 494471).",
  "preserved": "E07-D account and fee headroom, owner collateral 41eaf9ff…#2 and owner change 943cff44…#1 unspent.",
  "attempts": "Attempt 1 stopped before SIGN on the Aiken PATH issue (no marker, nothing sent); this is the single authorized Pay."
}
```

```json
{
  "id": "E02-P",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T07:56:55Z",
  "evidence": "A1–A7 PASSED: real restricted script-funded ADA Pay from the E02 account on Preprod with explicit script witness, bounded fee and collateral, approved merchant and delegate-only signing; engine/owner tooling at develop. Remaining authority 8000000 of 10000000.",
  "releases": "E02-T03 START satisfied (E02-P, G1). E03-P START satisfied (E03-T01, E03-T02, E02-P); any live probe payment needs separate TL authorization.",
  "nextState": "account state eabfae17…#0; delegate fee eabfae17…#2 (4505529); delegate collateral 554d0e6e…#1."
}
```

```json
{
  "id": "DEC-E02-P-SIGNER-ROTATE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T07:57:40Z",
  "approvedBy": "technical lead",
  "scope": "Rotate the allocation feeRef 554d0e6e…#0 -> eabfae17…#2, preserve collateral 554d0e6e…#1, rebuild signer-config from confirmed state eabfae17…#0, restart the signer once from ba8eecb.",
  "conditions": "Pre-rotation allocation hash 423a0a87…c19ee checked and archived; config source state eabfae17…#0 and authority end 2026-12-14T07:24:15.336Z; full 241 s quarantine; authenticated READY.",
  "notApproved": "Live x402 payment and settlement."
}
```

```json
{
  "id": "E03-P-COMMANDS-REVIEW",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "READY_FOR_REVIEW",
  "recordedAtUTC": "2026-12-12T07:59:39Z",
  "file": "~/warppact-ops/e03p-operator-commands.md sha256 e20a2fdd…74ad, pin develop 2f4b0e1; all 18 listed file hashes verified by lead at the pin; extracted probe script 4321d2db…9bea and snapshot script 85d47d05…c28a read in full.",
  "review": "Snapshot: two read-only Blockfrost GETs written 0600 to the probe dir. Probe: separate root-owned repo-e03 copy (running signer repo untouched); gateway-user env -i with tools PATH; status READY required before quote; locally created quote for the registered merchant terms (2000000 to addr_test1vpdxugvj…n47xz); verify-only (WP_SETTLE_AUTHORIZATION absent under env -i); typed SEND-2-TADA-BYTES before execution; marker before the single /verify send; read-only reconcile up to 10 min; never resubmits.",
  "needs": "Signer rotation READY, then TL payment authorization for the probe (signed 2 tADA bytes handed to the hosted facilitator)."
}
```

```json
{
  "id": "E02-P-SIGNER-ROTATE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "IN_PROGRESS",
  "recordedAtUTC": "2026-12-12T08:01:30Z",
  "decision": "DEC-E02-P-SIGNER-ROTATE",
  "evidence": "Allocation sha256 423a0a87…c19ee -> 2ca9366f…3385; only feeRef changed (554d0e6e…#0 -> eabfae17…#2), collateral 554d0e6e…#1 kept; pre-rotation copy archived. signer-config source eabfae17…#0 generated 2026-12-12T07:59:31Z, pool fee eabfae17…#2, expiry 1797233055336 unchanged. New signer pid 18991 as warppactsigner started 2026-12-12T08:00:15Z; READY not before 08:04:16Z, awaiting TL health output."
}
```

```json
{
  "id": "DEVNET-WINDOW-E02-T03-1",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "IN_PROGRESS",
  "recordedAtUTC": "2026-12-12T08:04:35Z",
  "grant": "E02 exclusive H1 devnet window 2026-12-12 08:05–09:05 UTC, ports 8080/10000/1337 (verified free at grant). Ephemeral Yaci only; no access to /opt/warppact-e02p, the Preprod signer, ~/warppact-ops or Preprod providers; teardown reported by 09:05."
}
```

```json
{
  "id": "E02-P-SIGNER-ROTATE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T08:04:57Z",
  "evidence": "TL health output: BUSY -> READY, quarantine end 2026-12-12T08:04:17.341Z, 242 s after process start 08:00:15Z (pid 18991, warppactsigner)."
}
```

```json
{
  "id": "DEC-E03-P-PROBE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T08:04:57Z",
  "approvedBy": "technical lead",
  "scope": "One verify-only E03-P probe attempt: blocks 1–3 of ~/warppact-ops/e03p-operator-commands.md (sha256 e20a2fdd…74ad) at develop 2f4b0e1; signed 2000000-lovelace Pay bytes sent once to the hosted facilitator /verify.",
  "conditions": "Pinned hashes and block-2 preflight pass (pool eabfae17…#2 / 554d0e6e…#1 / 120; /supported shows x402 v2, exact, cardano:preprod); signer READY; typed SEND-2-TADA-BYTES.",
  "notApproved": "Settlement, any retry, and any direct fallback payment."
}
```

```json
{
  "id": "E03-P-PREFLIGHT",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T08:07:41Z",
  "evidence": "TL-run block 2: installed signer-config pool fee eabfae17…#2, collateral 554d0e6e…#1, ttlSlots 120; hosted /supported advertises x402 v2, exact, cardano:preprod with default, masumi and script methods; response sha256 e3502c9a0c2daab17926acf433e4ef8cb09ca98e791bdf9b0613b634e0e3bb86. Documentation-level support only; not evidence of script-payer verification."
}
```

```json
{
  "id": "E03-P",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T08:15:00Z",
  "decision": "DEC-E03-P-PROBE",
  "disposition": "Probe completed with a definitive hosted verify FAIL: HTTP 200, isValid false, invalidReason invalid_exact_cardano_payload_phase1_invalid; settle NOT_INVOKED; disposition retired; exit 0. TxId c45adba3e965ae5e4db6923118744d175b6d770c41b9e99efdd00c8c8998c747.",
  "leadVerification": "Koios 08:14Z: c45adba3… not on chain; account state eabfae17…#0, delegate fee eabfae17…#2 and collateral 554d0e6e…#1 unspent; tip slot 141380017, past the 120-slot validity.",
  "meaning": "E03-P (probe disposition) is complete; the result is a no-go for hosted x402 with the WarpPact script-funded payer. Root cause of the phase-1 rejection is not established (facilitator-side script-payer support vs. payload shape); no retry is authorized."
}
```

```json
{
  "id": "B03-NO-GO",
  "revision": "WP-PLAN-R2 (D12, D13)",
  "owner": "lead",
  "state": "RECORDED",
  "recordedAtUTC": "2026-12-12T08:15:00Z",
  "approvedBy": "technical lead",
  "decision": "Per D13 the hosted no-go activates the authorized direct ADA fallback immediately; there is no self-hosted step. P0-07 and G4 are flagged INCOMPLETE for x402: no x402 compliance or live x402 commerce claim may be made. G5/G6/G7 live-commerce claims remain incomplete; demonstrations use authorized direct ADA only, labelled as such.",
  "fallbackPayment": "Not authorized; request DEC-E03-P-DIRECT-FALLBACK pending."
}
```

```json
{
  "id": "DEC-E03-P-DIRECT-FALLBACK",
  "revision": "WP-PLAN-R2 (D13)",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T08:15:41Z",
  "approvedBy": "technical lead",
  "scope": "One fresh 2000000-lovelace direct payment to addr_test1vpdxugvj…n47xz through runDirectFallback (repo-e03 at 2f4b0e1, e03p-probe.mjs 4321d2db…9bea, WP_PROBE_MODE=direct).",
  "conditions": "Verified retirement of probe c45adba3…; fresh confirmed state eabfae17…#0 with fee eabfae17…#2; signer READY; durable direct marker before a single engine submit; canonical confirmation.",
  "notApproved": "Any retry, x402 settlement or replacement transaction."
}
```

```json
{
  "id": "DEVNET-WINDOW-E02-T03-1",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T08:16:54Z",
  "teardown": "E02 report: used 08:05–08:16Z; Yaci process group 19458 gone; no listeners on 8080/10000/1337/3001/1442; stale yaci-cli.pid removed; no /opt, signer, warppact-ops or Preprod access. E02-T03 4/4 on real Yaci (E02-reported, pending PR evidence and lead review). Devnet-only Yaci Store adaptations in engine blockfrost.ts must leave Preprod behaviour unchanged; live Preprod operations stay on installed pinned code until re-review."
}
```

```json
{
  "id": "E03-P-DIAGNOSIS",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "RECORDED",
  "recordedAtUTC": "2026-12-12T08:17:04Z",
  "finding": "E03 read-only diagnosis (facilitator main 2e1c2fa): a transaction with a script witness, script input or body keys 11/13/16/17 is not 'plain' and requires an operator-supplied Phase1Validator, otherwise the facilitator returns invalid_exact_cardano_payload_phase1_invalid; none ships with the facilitator. Earlier checks (decode, signatures, nonce, unspent inputs, payer authorization) passed. '/supported script' means paying to a script, not from one. Conclusion: hosted x402 does not support a script-funded payer; no payload change fixes it. Limitation: hosted revision unknown.",
  "evidence": "E03 progress commit 312352d on feat/e03-x402-commerce (unmerged; to be batched after G2). Probe request/response hashes, validToSlot, resourceHash and times not yet received from the TL."
}
```

```json
{
  "id": "E03-P-DIRECT-FALLBACK",
  "revision": "WP-PLAN-R2 (D13)",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T08:19:18Z",
  "decision": "DEC-E03-P-DIRECT-FALLBACK",
  "txId": "fab232421f6713d7a461dfa2831dd7798cc49c69800d90e1406915978ba86739",
  "tlReport": "exit 0, submission acknowledged, disposition included, x402=false, delivery=null, resourceHash b23db44991c8e29a4972bb5fa2565de57ac144df4d8334e08a5ed783bdab6c59.",
  "leadVerification": "Koios: block 5519791 b6c7e43e169a0653…, slot 141380298 (validity 141380260–141380380), tip 5519798 (depth >= 2). Inputs eabfae17…#0 (28000000) and #2 (4505529) only; collateral 554d0e6e…#1 not consumed; no mint; fee 494061. #0 account successor 26000000 + one 34e38b24…cc3a.5750, datum seq 3, spent 4000000, ceiling 10000000, cap 3000000, enabled, delegate/merchant/expiry unchanged; #1 merchant addr_test1vpdxugvj…n47xz exactly 2000000 plain ADA; #2 delegate change 4011468 (next fee UTxO). Value conserved. Probe c45adba3… still absent. E07-D account, fee headroom, owner collateral and owner change unspent.",
  "status": "Authorized direct ADA fallback payment with a merchant quote and resource hash; NOT x402. Merchant delivery not exercised (delivery=null). Remaining authority 6000000 of 10000000. The running signer still holds pool fee eabfae17…#2 (now spent); any further Pay needs a new rotation and restart, not authorized.",
  "downstream": "E03-T03 START still needs G2 (E02-T03 PR pending review). No further payment or signer restart authorized."
}
```

```json
{
  "id": "E03-P-EVIDENCE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "RECORDED",
  "recordedAtUTC": "2026-12-12T08:20:16Z",
  "probe": {
    "txId": "c45adba3e965ae5e4db6923118744d175b6d770c41b9e99efdd00c8c8998c747",
    "purchaseId": "58a9583c-ebe7-42c4-b5c3-d0f17cae3751",
    "inputRef": "eabfae17…#0",
    "validToSlot": "141380006",
    "atMs": "1797063153315",
    "completedAtMs": "1797063154553",
    "requestSha256": "7cac80d8b8f6bed94a8f343e8af40c66b5bce3725b8db9515cab4b973306990e",
    "responseSha256": "38026cf65e3675ce9c3d0c3270cf28f794e0a26bf3ed3f9b0724c61cc812260c",
    "resourceHash": "aaf14f35a482f9d70f1db588a3a34cdd87ef9d58c706f32da014950b38b2ea3b",
    "httpStatus": 200,
    "verifyVerdict": "FAIL",
    "invalidReason": "invalid_exact_cardano_payload_phase1_invalid",
    "settleResult": "NOT_INVOKED",
    "disposition": "retired"
  },
  "source": "TL-posted probe output lines; retirement independently confirmed by lead (tx absent, tip slot 141380017 > validToSlot 141380006, input unspent until consumed by the authorized direct fallback fab23242…)."
}
```

```json
{
  "id": "PR-64-REVIEW-1",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "WAITING",
  "recordedAtUTC": "2026-12-12T08:31:21Z",
  "head": "d8ba78cf5fe8e642b5a224980b53683268a26e13",
  "ci": "run 48951887683 green",
  "leadRun": "Cold r60: build OK; node --test verification/E02/*.test.mjs 101 tests, 100 pass, 1 skipped (devnet case, BLOCKED without Yaci); blockfrost.ts sha256 392bd208…adaf; no AI trailers.",
  "finding": "Compiling guard-removal mutations in blockfrost.ts: 1/5 caught (withoutDatumJson). Missed: unconditional epoch default, mint-count default, valid_contract-from-invalid adaptation, previousBlocks height walk on Preprod. The Preprod identical-trace test only covers well-formed responses.",
  "action": "Changes requested: one Preprod-mode negative test per guard, each failing under its mutation; one push. G2 not recorded; live operations stay on installed pinned code."
}
```

```json
{
  "id": "DEVNET-WINDOW-LEAD-G2",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T08:43:00Z",
  "record": "Lead window 08:40–08:43Z on H1 (ports verified free at 08:40:29Z): ephemeral yaci-devkit up --enable-yaci-store in scratch worktree; stopped by task id; afterwards no listeners on 8080/10000/1337/3001 and no yaci/cardano-node processes. No /opt, signer, warppact-ops or Preprod access."
}
```

```json
{
  "id": "G2",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T08:43:00Z",
  "task": "E02-T03",
  "pr": 64,
  "head": "39f807d367c3155d0af2127993565b74e1838b4f",
  "mergedSha": "52b900864dc43fbced7047142e1c1e94ba1bed70",
  "ci": "run 48952850455 classify/fast/strict/ci-required green; develop tree == reviewed head tree",
  "leadVerification": "Cold r60 at 39f807d: E02 suite 106 pass / 0 fail / 1 skip (devnet case offline). Seven compiling guard-removal mutations in blockfrost.ts (epoch default, mint-count default, datum-json stripping, valid_contract adaptation, previousBlocks walk, seed collateral default, output collateral default) each fail E02-T03. Live Yaci run WP_E02_DEVNET=1 node --test verification/E02/E02-T03.test.mjs: 20/20 pass, 0 skip, exit 0, log sha256 57e112791c243938da06c1b05eae3dcc1c6196ed5ca241d0a243394f860601e9. blockfrost.ts sha256 392bd208…adaf (devnet-gated; NOT installed under /opt — live Preprod stays on ba8eecb / repo-e03 2f4b0e1).",
  "limits": "Preprod half of P0-05 not rerun under G2 (Preprod real operations evidenced by E02-P A4/A5/A7 and the direct fallback). Yaci has no consumed_by_tx, so devnet observation reports unknown where Preprod reports conflicting.",
  "released": "E03-T03 (direct-ADA G4 evidence; START G2 met), E04-T02 (START G2 and G3 met). E06-T03 still needs G5."
}
```

```json
{
  "id": "PR-65-REVIEW-1",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "WAITING",
  "recordedAtUTC": "2026-12-12T08:51:28Z",
  "task": "E03-T03",
  "head": "436c8609230daf9b38292c26d721a8e307f28d60",
  "leadRun": "Cold r60: build OK; commerce tests + verification/E03 132 pass / 0 fail / 1 todo (x402 purchase INCOMPLETE); no AI trailers. Compiling mutations caught: depth<2, exact single output, ADA-only, frozen resourceHash, txId match.",
  "finding": "Not caught: deliverDirect replay guard (different prior delivery) and runDirectFallback pre-submit resource freeze check.",
  "action": "Changes requested: a test for each, plus verification/E03/E03-P.test.mjs (offline verdict record). Delivery authorization (~/warppact-ops/e03-t03-delivery-authorization.md, sha 08bbc8a1…) not relayed; to be re-pinned. TL asked to archive snapshot.json; awaiting hashes."
}
```

```json
{
  "id": "PR-65-MERGED",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T09:09:11Z",
  "task": "E03-T03 (code increment)",
  "head": "a61eaa4b2020930c94433b98b6bf32ae6c337af5",
  "mergedSha": "c1300db117b6bf932a990359cb58c47b78d937e1",
  "ci": "run 48954734332: strict attempt 1 failed on the scaffold Yaci faucet 'Topup failed' flake (GiftCard integration test, same as PR #60); one rerun of failed jobs passed; ci-required green; develop tree == reviewed tree be348998…",
  "leadRun": "Cold r60 at a61eaa4: commerce + verification/E03 138 pass / 0 fail / 1 todo. Compiling mutations caught: depth, exact single output, ADA-only, frozen resourceHash, txId, replay guard (2), direct pre-submit checkResource (2). Not caught (pre-existing, no-go x402 path): probe pre-submit checkResource at probe.ts:178. Correction: the round-1 'pre-submit freeze missed' result mutated line 178, not the direct path.",
  "g4": "G4 NOT passed: no merchant delivery evidence yet. Delivery authorization ~/warppact-ops/e03-t03-delivery-authorization.md (sha dd4f6d29…, pinned a61eaa4) awaits the archived snapshot path and hash from the TL."
}
```

```json
{
  "id": "DEC-E03-T03-DELIVERY-REQUEST",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "WAITING",
  "recordedAtUTC": "2026-12-12T09:09:30Z",
  "request": "One read-only merchant delivery check for direct payment fab23242…86739 via deliverDirect (no signing, no submit, no signer, no facilitator; read-only Blockfrost; writes direct.delivery.json). Commands: ~/warppact-ops/e03-t03-delivery-authorization.md sha dd4f6d29…, relayed with the clone source changed to GitHub; pins at a61eaa4 verified by lead (probe.ts 622100df…, delivery.ts ba7bddba…, blockfrost.ts 392bd208…, lockfile f12aa20f…, e03-deliver.mjs cccb5d7b…, read in full).",
  "note": "Uses the reviewed devnet-gated blockfrost.ts 392bd208… read-only in a separate repo-e03-t03 copy; the installed signing path stays unchanged.",
  "needs": "TL snapshot archive hashes (snapshot step ~08:18Z) and TL authorization."
}
```

```json
{
  "id": "DEC-E03-T03-DELIVERY",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T09:11:37Z",
  "approvedBy": "technical lead",
  "scope": "One read-only deliverDirect check for fab23242…86739 with resource hash b23db449…6c59 (steps 1–2 at a61eaa4).",
  "conditions": "Archived snapshot integrity; canonical depth >= 2; x402=false.",
  "notApproved": "Any new payment, signer restart or settlement."
}
```

```json
{
  "id": "G4",
  "revision": "WP-PLAN-R2 (D13 direct-ADA fallback)",
  "owner": "lead",
  "state": "PASSED",
  "scope": "DIRECT-ADA FALLBACK ONLY — x402 INCOMPLETE",
  "recordedAtUTC": "2026-12-12T09:18:20Z",
  "task": "E03-T03",
  "decisions": "DEC-E03-P-DIRECT-FALLBACK, DEC-E03-T03-DELIVERY",
  "code": "develop c1300db (PR #65, head a61eaa4)",
  "payment": "fab232421f6713d7a461dfa2831dd7798cc49c69800d90e1406915978ba86739: 2000000 lovelace ADA-only to the approved merchant from the WarpPact account under ledger policy (seq 3, spent 4000000/10000000).",
  "delivery": "TL-run deliverDirect at a61eaa4: kind included, depth 173, delivered true, x402 false, exit 0; resource cardano-parameters-v1 (preprod, slot 141380193) with hash b23db44991c8e29a4972bb5fa2565de57ac144df4d8334e08a5ed783bdab6c59. Archived snapshot /opt/warppact-e02p/tools/e03p-direct-snapshot.json sha256 c47d2b1ec5c32da908ea7b9385be7e225e2736a3ff9f29b097fb691515039cdb, equal to the original; snapshot 13:46 IST (08:16Z) precedes payment 13:48 IST.",
  "leadVerification": "Koios 09:18Z: fab23242… 176 confirmations; #0 account 26000000, #1 merchant 2000000, #2 delegate change 4011468, all unspent. Snapshot slot 141380193 < payment slot 141380298. Delivery script read in full and pinned (cccb5d7b…); its checks (depth >= 2, success, single exact ADA-only output, resource hash, txId, replay) are mutation-tested in PR #65.",
  "notClaimed": "No x402 verify or settle succeeded (hosted facilitator rejects script-funded payers, E03-P). P0-07 and the x402 part of G4 remain INCOMPLETE; G5/G6/G7 may claim direct ADA commerce only, labelled as such.",
  "released": "E04-T03 START = E04-T02 + G4; G4 now met, E04-T02 in progress."
}
```

```json
{
  "id": "RELEASE-COPY-COMMERCE-STATUS",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "RECORDED",
  "recordedAtUTC": "2026-12-12T09:18:59Z",
  "canonicalStatus": "Direct ADA payment confirmed and resource delivered (authorized fallback; not x402). x402 commerce is incomplete (P0-07). Transaction: fab232421f6713d7a461dfa2831dd7798cc49c69800d90e1406915978ba86739.",
  "consumers": "E07 (root README / acceptance record / submission checklist) and E06 (web wallet copy) adopt this wording verbatim at release.",
  "heldCommits": "E03 local unpushed on feat/e03-x402-commerce: 983e307 (G4 evidence), 3251210 (commerce README status); release batch."
}
```

```json
{
  "id": "LEAD-RECOVERY-2026-12-12",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "IN_PROGRESS",
  "recordedAtUTC": "2026-12-12T09:34:04.989094+00:00",
  "authorizedBy": "Technical lead: continue Lead integration; publish six pending foundation ledger commits, integrate E03 documentation and E01 evidence, coordinate active owners; no new Preprod operations.",
  "preservedLedgerCommits": [
    "abe7e58",
    "f275aa5",
    "0106ef4",
    "6a10803",
    "6966c7d",
    "5cfc20e"
  ],
  "published": "foundation/f0 5cfc20e and feat/e03-x402-commerce 3251210 were pushed; both remote heads confirmed by successful push. Lead branch synchronized with develop c1300db without conflicts.",
  "E03": "983e307 and 3251210 are documentation only: direct ADA delivery evidence and corrected commerce status. Integration review pending.",
  "E01": "Reserve verification/E01/G1-VALIDATOR-EVIDENCE.md to E01 in the literal registry so pushed documentation commit 7de6c11 can pass inventory and integrate without changing G1 artifacts.",
  "gateState": "G0-G3 passed; G4 passed for DIRECT-ADA FALLBACK ONLY at 6966c7d. P0-07/x402 remains INCOMPLETE. No G5 acceptance or E05-T03/E06-T03 release is recorded by this recovery increment.",
  "ownership": "Friend retains E04/E06 implementation; separate E05 agent retains PR #62 and SDK/MCP implementation; second agent retains E07 verification/release documentation. Lead handles integration and gate acceptance.",
  "nextAction": "Merge reviewed recovery and evidence PRs through the protected develop queue. Review E04-T02 then E04-T03/G5 with tested startup, reconciliation, receipt and honest resource-delivery evidence; release E05-T03 and E06-T03 immediately after verified G5 acceptance.",
  "limits": "No new Preprod operation, signer restart/rotation, secret access, dependency change or architecture change. Existing public evidence is reused with its original scope; missing downstream evidence remains incomplete."
}
```

```json
{
  "id": "DEC-E04-E06-ENGINE-AND-WEB-SERVER-BOUNDARY",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T09:54:05.841510+00:00",
  "approvedBy": "Technical lead: resolve approved gateway/web engine dependency declarations and E06 import-boundary decision (PR #69/#70 integration instruction). Gateway approval also recorded in DECISION-E04-GATEWAY-DEPS.",
  "declarations": "Declare existing workspace @warppact/engine 0.1.0 in gateway and web manifests. No third-party dependency, version, resolution or integrity change. Refresh only workspace lock metadata and the V1 lock digest.",
  "boundary": "off-chain/web/src/index.ts is the Node-only server entry and may import node: builtins. Browser entry src/main.ts and other browser source files cannot import/re-export this entry or load Node builtins via process.getBuiltinModule. Browser engine imports remain restricted to @warppact/engine/browser. E06 replaces its workaround with static Node imports after this handoff; Lead changes no E06 implementation.",
  "validation": "Targeted import-boundary regression first reproduced three failures on the old policy. The revised policy must allow server Node imports while rejecting browser Node/builtin-module access, server-entry imports/re-exports/dynamic imports and non-browser engine imports. Installed TypeScript 5.9.3 public typings checked for the AST guards; Context7 consulted at that exact version.",
  "acceptedRecovery": "PR #67 merged b5970448de250cc8ca3f2a24e4ff9daf303761a0; reviewed head e5a08199e2b6f89194e723bb403bb0e4a81c379b. V1/ownership 13/13 independently passed; required PR CI 48958541814 and forced mandatory strict run 48958764397 passed.",
  "reviews": "PR #69 at 092703f: independent targeted tests 13/13, zero skip, synthetic only; real local devnet evidence requested, E04-T02 acceptance held. PR #70 at 72383aa: independent new gateway/browser tests 4/4, zero skip, synthetic only. PR #68 corrections requested for evidence attribution, concurrency synchronization, stdio coverage and premature P0-10 PASS. PR #62 ready scope reviewed; T03 preparation remains held separately.",
  "gates": "G4 remains PASSED for direct ADA fallback only; P0-07/x402 INCOMPLETE. Release E04-T03 immediately after verified E04-T02 acceptance; release E05-T03 and E06-T03 immediately after verified G5 acceptance. None is released by this dependency/boundary increment.",
  "limits": "No new Preprod operation, signer restart/rotation, dependency upgrade or cross-owner implementation. G5/G8 dependency reachability rechecks remain required."
}
```

```json
{
  "id": "AUTH-G5-LIVE-PURCHASE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T14:49:36.932496+00:00",
  "approvedBy": "Technical lead (verbatim): I approve the following G5 authorization under WP-PLAN-R2: One signer pool rotation and restart using the verified allocation, preserving collateral, signing keys and existing security boundaries. Exactly one Preprod gateway purchase of 2,000,000 lovelace (2 tADA) to the previously approved reference merchant, under the D13 direct ADA fallback. Only the independently verified, pinned implementation and reviewed G5 operator runbook may be used. All preflight checks must pass before execution. I will manually execute privileged commands and confirm the payment. No x402 settlement, additional payment, automatic retry, key exposure or unauthorized configuration change. On failure or ambiguous submission, stop and reconcile before requesting further authorization.",
  "pin": "1ea5aa620c4048169d9c6748f3ed72a4206b48a1 (tree 59770b2a01d80aa43301e97a10ae90ebf8889912); PR #72 merged as 13b9ecbdf2f79b27b093a491fa115a97817073c9; CI run 48972982030 classify/fast/strict/ci-required success.",
  "scope": "Rotation: allocation feeRef eabfae17708417fa205f5875a6690ae9a1e08d599ede6b3343796589039d66f8#2 -> fab232421f6713d7a461dfa2831dd7798cc49c69800d90e1406915978ba86739#2 (4011468); collateral 554d0e6e8473fa586290d0a7ba2d9aab891fbc3150fcca4bcfcafb8c3220ef5e#1 (5000000) unchanged; signer started at the PIN with a full 241 s quarantine. Fresh gateway database g5.sqlite, principal g5-agent read,preview,pay. Exactly one direct ADA Pay (D13, not x402) of 2000000 lovelace from preprod:34e38b24a09e7665458d89b346f8b6504f2218a0ad6f69747996cc3a.5750 state fab23242…#0 (spent 4000000 of 10000000) to addr_test1vpdxugvjyzy20mlg5tegcv4afj47ht5esyaehuwm4nfaq5q4n47xz; fee at most 2000000 from the delegate fee input. One gateway restart and one idempotent repeat with the saved key that must return the same opId and txId and must not pay.",
  "notAuthorized": "x402 settlement; any additional payment or new idempotency key; automatic retry; retry after rejected/failed; key or token exposure; owner actions; any other UTxO; configuration changes beyond the rotation above.",
  "runbook": "Operator file ~/warppact-ops/g5/G5-OPERATOR-COMMANDS.md sha256 7053ea4151bf9ef0d71472151df9e71a147eac07df33def79cd83c6099f7401b (derived from E04 g5-live-purchase.md; g5-buy.mjs d4dfb40d0ffc3b9a9ca11c7cfc73f99756de7596139f5c7aa01a42a9d2fa4888; g5-koios-check.mjs d36838981012c6b2393e7121d320d75e6629d82b1589d2e7c21b74f126ac204b).",
  "preVerification": "Lead agent 2026-12-12 14:31–14:45Z, read-only: clean clone of PIN on H1 (Node 22.22.0/npm 10.9.4) builds; E04 73 pass/1 devnet skip (E04-T03 8/8), E03 70 pass/1 todo (x402 INCOMPLETE), E02 106 pass/1 devnet skip; just build + CARDANO_INIT_REQUIRE_DEVNET=1 just test PASSED on Yaci; gateway resolves @warppact/commerce via workspace link (manifest declaration still a lead follow-up); tools aiken 49ecb9d1…b717 and node 913b144f…b4d4 root:wheel; Koios: the three inputs unspent with expected values; old signer pid 18991 no longer running at 14:44Z; ports 8540/8541 free. Gateway database directory not inspected (needs sudo; preflight P3).",
  "failure": "On failure or ambiguous submission (reconciliation_required): stop, leave the gateway running, never delete g5.key or the database, reconcile, and request a new authorization before any further Pay.",
  "status": "Authorized; not yet executed. G5 not passed. E05-T03 and E06-T03 remain held until G5-ACCEPTANCE is recorded."
}
```

```json
{
  "id": "DEC-E06-OWNER-AND-T03-PATH",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T14:59:15.547600+00:00",
  "approvedBy": "Technical lead (verbatim, to the E06 session): Resume exclusive E06 ownership. Sync with latest develop, recover merged PR #70 and review E06-T03/G7 acceptance requirements. Prepare all independent implementation, tests and operator instructions while G5 is pending. Do not execute gated live operations.",
  "ownership": "Single E06 writer is the E06 session on H1 (worktree wt/E06). The earlier E06 writer on the other host is stopped by the human lead. Handover verified: origin/feat/e06-web-wallet was 50ea822 before the new writer's first push (68bbd81, after sync merge cddc412 of develop ccede48).",
  "registry": "tools/ownership/registry.json reserves verification/E06/E06-T03.test.mjs to E06 (exact path, no glob). Inventory 263 paths, one owner each; artifacts manifest unchanged.",
  "gates": "E06-T03 START still needs G5 (AUTH-G5-LIVE-PURCHASE recorded, not executed) and the PR #73 first-account launcher on develop. No live T03 or G7 run before an explicit lead release after G5-ACCEPTANCE."
}
```

```json
{
  "id": "AUTH-G5-LIVE-PURCHASE-R1",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T15:36:29.616292+00:00",
  "supersedes": "Extends AUTH-G5-LIVE-PURCHASE (05793b5) by one additional Step 8 execution; all other terms of that entry remain in force.",
  "approvedBy": "Technical lead (verbatim): AUTH-G5-LIVE-PURCHASE-R1 — APPROVED. I authorize one additional execution of Step 8 under the following conditions: Record the original aborted attempt, diagnostic evidence, confirmed absence of payment, and full revised operator runbook SHA-256 in the integration ledger. Require Step 8R to pass every precondition. Authorize exactly one new direct payment of 2,000,000 lovelace on Preprod to the previously approved merchant. Preserve the original logs, database, token, signer configuration and pinned runtime. No signer restart, pool rotation, dependency changes or x402 settlement. If Step 8b fails again, stop and report. No further attempt without explicit authorization. Step 9 may only replay the existing operation using its original idempotency key, without creating another payment. Complete independent Koios verification before accepting G5.",
  "attempt1": "Operator steps P, 1, 2, 3, 4, 5, 5b, 6 and 7 passed (preflight-ok, step-1/2/3/6-ok; signer pid 10441 BUSY until 2026-12-12T15:20:27.894Z then READY; gateway pid 10626 on 127.0.0.1:8540; Step 7 at 15:21:22Z: ready true, spent 4000000, ceiling 10000000, preview 200, amount 2000000, feeUpper 2000000, stateRef fab23242…#0). Step 8 at 15:25:03Z aborted in g5-buy.mjs at its initial health check (ready:false) before creating g5.key, before the BUY-2-TADA prompt and before any gateway request.",
  "diagnosis": "Lead agent, read-only, 15:30–15:32Z, no restart and no credential use: gateway readiness is provider.health() AND signer READY under timed(...,5000) (off-chain/gateway/src/operations.ts:226). Provider health makes five sequential Blockfrost GETs (/blocks/5215715, /genesis, /blocks/latest, /blocks/<tip>, /blocks/latest; off-chain/engine/src/blockfrost.ts:181-185,264) with retries after 400/1200/2800 ms for 429/5xx/network errors. Loopback /health timing: one sample 5.005 s ready:false (timeout), then 25 samples ready:true in 1.6–3.5 s. Signer IPC READY (operator). Cause: the 5 s health deadline exceeded by slow or retried Blockfrost calls; not a checkpoint, genesis, canonical-hash or network mismatch (those return early or raise NETWORK_MISMATCH). Whether the slow sample was a single slow call or a retried 429/5xx is not observable without the provider key and is not claimed.",
  "noPayment": "Koios 15:32Z: fab232421f6713d7a461dfa2831dd7798cc49c69800d90e1406915978ba86739#0 (26000000), #2 (4011468) and 554d0e6e8473fa586290d0a7ba2d9aab891fbc3150fcca4bcfcafb8c3220ef5e#1 (5000000) unspent; delegate address has no transaction after block 5519791; no g5.key in the agent directory (operator). The original one-Pay authorization was not consumed.",
  "evidence": {
    "logSha256": {
      "P-preflight.log": "160135ce9ad2728b8d68e37cfd81a5e8d554d71462153f34e60d7173d2a95825",
      "1-pinned-code.log": "02939362986eff344ba1583c5243a1d054c8be287ad88c4bb47dce0370dff395",
      "2-rotation.log": "70f2c023ceb26b2d1fecffff00fdb62285941b456a7e44c74ba495d7e0a5a792",
      "3-database.log": "55044a6caa29357747c634f318a40fd5045326935b1b4c574b6b856da126de40",
      "4-signer.log": "05248b9977b49054c981e86dd440cfb84a0e5ff184b92f3e4bf773ac09e6333a",
      "5-gateway.log": "94010a532b25ce2fcc57675227b15ba9238fdbe74b860e0de5b6c8dddf0f4323",
      "5b-health.log": "23bb0357ffdb7e978a07fb5009b4205db1b5f9ed168cd859286e1b739de31565",
      "7-preview.log": "8f892968539c7ccdee91f143ac72153f68c8ed93bfb15453c79460177c2249d4",
      "8-buy.log": "217ea270a220053518ecc1ed20a12e9a21fc766ce1ebb81f3fd7ebe5ca05fd52",
      "8-diagnostics.log": "dec95163638a38b43a4584793445c2811c744524cd1c43854f5c3420741eea79"
    }
  },
  "runbook": "~/warppact-ops/g5/G5-OPERATOR-COMMANDS.md sha256 d6b7a8c64f619cf9dd8bab942bc87fc95c31cf0d18d4ad78995fe45c4e95a197 (adds 8R precheck, 8b, 9R and 11R with logs 8R-precheck.log, 8-buy-2.log, 9-health.log, 9-repeat.log, 11-koios.log, 11-hashes.log; 8-buy.log kept). g5-buy.mjs d4dfb40d0ffc3b9a9ca11c7cfc73f99756de7596139f5c7aa01a42a9d2fa4888; g5-koios-check.mjs d36838981012c6b2393e7121d320d75e6629d82b1589d2e7c21b74f126ac204b.",
  "scope": "Exactly one new direct ADA Pay (D13, not x402) of 2000000 lovelace from preprod:34e38b24…5750 state fab23242…#0 to addr_test1vpdxugvjyzy20mlg5tegcv4afj47ht5esyaehuwm4nfaq5q4n47xz via Step 8b, only after 8R prints step-8R-ok (no g5.key, three inputs unchanged on Koios, health ready 3/3 under 4 s). Running services, database, token, signer configuration, PIN runtime and logs preserved. Step 9 replays the saved g5.key operation only.",
  "stop": "Any 8b failure, including another not-ready abort: stop and report; no further attempt without explicit authorization. reconciliation_required: leave the gateway running, never delete g5.key or the database.",
  "acceptance": "G5 only after 8b confirmed/delivered with resourceHashMatches true, 9R same opId and txId with no second transaction, and 11R koios-check-ok (depth >= 2, merchant exactly 2000000, state spent 6000000). Then G5-ACCEPTANCE releases E05-T03 and E06-T03.",
  "status": "Authorized; not yet executed."
}
```

```json
{
  "id": "FU-E04-PROVIDER-HEALTH-TIMEOUT",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "OPEN",
  "recordedAtUTC": "2026-12-12T15:36:29.616292+00:00",
  "assignee": "E04 (with E02 for the provider)",
  "finding": "Gateway /health gives provider.health() 5000 ms while the Blockfrost health check makes five sequential GETs with 400/1200/2800 ms retry backoff; observed 1.6–3.5 s normally and one 5.005 s timeout that reported ready:false on Preprod (G5 attempt 1).",
  "request": "After G5, propose a reviewed fix with tests (for example a bounded health budget derived from the retry policy, fewer sequential calls, or a short cached last-good result with an age limit) and a diagnostic reason on ready:false. Not applied to the pinned G5 runtime 1ea5aa62.",
  "impact": "Not a safety issue: not-ready refuses before any request. Availability only."
}
```

```json
{
  "id": "AUTH-G5-LIVE-PURCHASE-R2",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T15:59:21.463679+00:00",
  "supersedes": "Extends AUTH-G5-LIVE-PURCHASE-R1 (10d1d6d) by one new payment execution (8c); R1's other terms remain in force.",
  "approvedBy": "Technical lead: \"yes\", replying to the lead agent's question: \"Do you authorize AUTH-G5-LIVE-PURCHASE-R2: exactly one new execution of the 2,000,000 lovelace direct ADA payment (8c) through g5-driver.sh pay, under R1's other terms?\"",
  "attempt2": "Step 8R passed 15:39:55Z. Step 8b started 15:45:09Z, passed its health check and stalled at the BUY-2-TADA prompt: sudo 1.9.17 (use_pty) ran the agent on pty s017 in a background process group (pid 11683, pgid 11683, tty foreground 11682) because sudo ran inside `{ …; } 2>&1 | tee`, so typed input never reached readline. The log holds only the prompt, with no echoed input.",
  "reconciliation": "g5-driver.sh reconcile 15:57:42–15:58:44Z (logs/R2-reconcile.log sha256 7be72abad6da7859fe4d824b9fbb5f146573392b6be244d77edbe14fbada7c2f): agent 11683 identity checked and stopped with SIGINT; no g5.key; gateway database 0 operations; Koios: the three inputs unspent and no delegate transaction after fab23242; signer 10441 and gateway 10626 unchanged; runtime at PIN; preview 200, spent 4000000. Conclusively no payment from 8b; logs/8-buy-2.log sha256 21886d8a9c8868ee9f94fcfa6f88946f9c50ac9a7042b208dd491e848890c85e.",
  "procedure": "~/warppact-ops/g5/g5-driver.sh sha256 5040145f8e7c2fe117489aa44efcbe3996a0f8dc78d68a41f7a6e5af70cb3279, phase pay. It refuses unless this entry is pushed, the one-time 8c marker is absent, there is no g5.key, the database has 0 operations, the chain inputs are unchanged, health is 3/3 under 4 s and the preview matches. Then one payment under script(1) (no sudo in a pipe), confirmed/delivered with resourceHashMatches true; gateway restart in its own window; 9R replay with the saved key (same opId/txId, one operation); 11R Koios check (depth >= 2, merchant 2000000, spent 6000000); evidence hashes and secret scan; gateway and signer stopped.",
  "scope": "Exactly one new direct ADA Pay (D13, not x402) of 2000000 lovelace to addr_test1vpdxugvjyzy20mlg5tegcv4afj47ht5esyaehuwm4nfaq5q4n47xz from preprod:34e38b24…5750. No signer restart, pool rotation, runtime or dependency change, or x402. Any failure: stop and report, no retry.",
  "status": "Authorized; not yet executed."
}
```

```json
{
  "id": "G5-ACCEPTANCE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T16:13:09.897904+00:00",
  "gate": "G5 (E04-T03) PASSED for the DIRECT-ADA FALLBACK ONLY (D13). P0-07 x402 remains INCOMPLETE; no x402 compliance or settlement is claimed.",
  "authorizations": "AUTH-G5-LIVE-PURCHASE (05793b5), -R1 (10d1d6d), -R2 (2135047). Exactly one payment was made, under R2 (8c).",
  "pin": "1ea5aa620c4048169d9c6748f3ed72a4206b48a1 (tree 59770b2a01d80aa43301e97a10ae90ebf8889912), unchanged; repo-g5 root-owned copy; g5-buy.mjs d4dfb40d0ffc3b9a9ca11c7cfc73f99756de7596139f5c7aa01a42a9d2fa4888; tools/node 913b144fdb40638b1acef7974ab3c33fbd527cc0974cb5da467ab1e6ac51b4d4; aiken 49ecb9d12452d97a4ae8a25e66f930cd26f486e708b6296eb1f42a919c1bb717.",
  "payment": "8c via g5-driver.sh pay (sha256 5040145f8e7c2fe117489aa44efcbe3996a0f8dc78d68a41f7a6e5af70cb3279): step-8R-ok 16:08:13Z; opId 8e520d44-ac5d-4394-8eb6-6a1d166bfd5e, intentKey f2bcee50-f395-4ecc-aa22-4adf3da60e64, txId fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314. Phases: reconciliation_required (submit outcome unknown, 16:09:28Z) -> pending -> reconciliation_required -> confirmed (16:11:09Z) -> confirmed/delivered (16:11:19Z); the gateway resolved the ambiguous submit without resubmitting (one delegate transaction on chain). Receipt outputIndex 1; check resourceHashMatches true, x402 false.",
  "idempotency": "Gateway 10626 stopped (SIGINT) and restarted in a new process (Blockfrost key typed by the operator); health 3/3 ready (1.8–2.0 s). 9R replay with the saved g5.key: 'Saved key found', same opId and txId, confirmed/delivered, resourceHashMatches true; gateway database holds exactly one operation (8e520d44…, confirmed, delivered, amount 2000000).",
  "chain": "Independent Koios (lead agent and driver): fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314 at block 5521080, depth 7 at review; fee 494061; outputs: merchant addr_test1vpdxugvj…n47xz 2000000 (no tokens), delegate change 3517407 (= 4011468 - 494061), account state fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314#0 24000000 at the script address with marker, unspent, datum spent 6000000 of ceiling 10000000 (remaining 4000000), cap 3000000, expiry 1797233055336. Inputs fab23242…#0 and #2 spent; collateral 554d0e6e…#1 unspent (not consumed). Delegate address: exactly one transaction after fab23242.",
  "accounting": "P0-10 reconciled_receipt: settled purchase 2000000, fee 494061 from the delegate fee input (outside purchase authority), spent 4000000 -> 6000000, principal 21000000 -> 19000000 (lovelace 26000000 -> 24000000, reserve 5000000).",
  "history": "Attempt 1 (8, 15:25:03Z) refused by the 5 s gateway health deadline before any request; attempt 2 (8b, 15:45:09Z) stalled at the prompt (sudo use_pty in a pipe) and was stopped with no g5.key, 0 operations and unchanged chain (R2-reconcile.log). Neither sent anything.",
  "evidence": {
    "location": "H1 ~/warppact-ops/g5/logs (operator-local, sanitized: secret scan clean)",
    "logSha256": {
      "1-pinned-code.log": "02939362986eff344ba1583c5243a1d054c8be287ad88c4bb47dce0370dff395",
      "11-hashes.log": "1035b0016db937859530aaf109b3a830c00eae8de0989c27b632a4d4361e41fc",
      "11-koios.log": "0f844bafe9a71db9df8a146fff1c46627f534d4d75113fb3825edc9122ea9e6a",
      "2-rotation.log": "70f2c023ceb26b2d1fecffff00fdb62285941b456a7e44c74ba495d7e0a5a792",
      "3-database.log": "55044a6caa29357747c634f318a40fd5045326935b1b4c574b6b856da126de40",
      "4-signer.log": "05248b9977b49054c981e86dd440cfb84a0e5ff184b92f3e4bf773ac09e6333a",
      "5-gateway.log": "94010a532b25ce2fcc57675227b15ba9238fdbe74b860e0de5b6c8dddf0f4323",
      "5b-health.log": "23bb0357ffdb7e978a07fb5009b4205db1b5f9ed168cd859286e1b739de31565",
      "6-agent.log": "c120db71b0a03bd5b4376a0815149ee568a65228877f62cc6d7bafdda81c363e",
      "7-preview.log": "8f892968539c7ccdee91f143ac72153f68c8ed93bfb15453c79460177c2249d4",
      "8-buy-2.log": "21886d8a9c8868ee9f94fcfa6f88946f9c50ac9a7042b208dd491e848890c85e",
      "8-buy-3.log": "fc263c491d6aa22ec7ff01481176db3a17f2f122f0cc804f449da718cae0b4b9",
      "8-buy.log": "217ea270a220053518ecc1ed20a12e9a21fc766ce1ebb81f3fd7ebe5ca05fd52",
      "8-diagnostics.log": "dec95163638a38b43a4584793445c2811c744524cd1c43854f5c3420741eea79",
      "8R-precheck.log": "f0a580214a948637d58ab381e4742b9bccc0a669f9249c3183520112151c66ed",
      "8c-driver.log": "134422c6985697f007db379c35be2fd06238775114aeae0f4e6cb53038782fad",
      "9-gateway.log": "befbe2384b640384c837284b27ebc17563ac1398f444453dfa21cd34e4009555",
      "9-repeat.log": "b4b0e41d51f446ffe94adc0aac48c0535df65fd55eea00f901b763e24dbb0356",
      "P-preflight.log": "160135ce9ad2728b8d68e37cfd81a5e8d554d71462153f34e60d7173d2a95825",
      "R2-reconcile.log": "7be72abad6da7859fe4d824b9fbb5f146573392b6be244d77edbe14fbada7c2f"
    },
    "operatorFiles": {
      "G5-OPERATOR-COMMANDS.md": "d6b7a8c64f619cf9dd8bab942bc87fc95c31cf0d18d4ad78995fe45c4e95a197",
      "g5-koios-check.mjs": "d36838981012c6b2393e7121d320d75e6629d82b1589d2e7c21b74f126ac204b"
    }
  },
  "services": "Gateway and signer stopped by the driver at 16:12:19Z. The delegate fee input is now fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314#2 (3517407); any further Pay (E05-T03, E06-T03 or demo) needs a new pool rotation, signer restart and a separate TL authorization.",
  "limits": "No live Preprod rollback (WP-16 rollback_receipt) and no 8-way Preprod concurrency race (WP-13); those rest on E04-T03 (in-process) and E04-T02 (Yaci). Follow-up FU-E04-PROVIDER-HEALTH-TIMEOUT stays open.",
  "released": "E05-T03 and E06-T03 START (G5) satisfied and released by the lead at this record. Live runs that pay still need a TL payment authorization and a rotation. E07 notified for G6/G7/G8 evidence."
}
```

```json
{
  "id": "AUTH-E05-T03-G6-LIVE-MCP-PURCHASE",
  "alias": "AUTH-G6-LIVE-MCP-PURCHASE (technical lead's name; the AUTH-E05-T03 prefix is the ID format the E05-T03 runner requires)",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T16:19:08.566704+00:00",
  "approvedBy": "Technical lead (verbatim): AUTH-G6-LIVE-MCP-PURCHASE — APPROVED. I authorize one new Preprod direct ADA payment of exactly 2,000,000 lovelace through the E05 SDK/MCP execution path to the previously approved merchant. Conditions: Record this authorization in the canonical integration ledger before execution. Independently verify the current account state, remaining authority, collateral and fee UTxO. Authorize fee-input rotation to fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314#2, containing 3,517,407 lovelace. Authorize one controlled signer restart and the required gateway startup. Complete all quarantine, readiness and preview checks. Use the working interactive PTY approach established during G5 recovery. Do not repeat the problematic sudo/tee confirmation pattern. I will provide sudo authentication, Blockfrost credentials and explicit payment confirmation directly through the terminal whenever required. Exactly one new payment. No blind retries or duplicate transactions. Preserve the existing G5 evidence. Independently verify G6 settlement, accounting, SDK/MCP execution provenance and all mandatory acceptance conditions.",
  "scope": "Exactly one direct ADA Pay (D13, not x402) of 2000000 lovelace from preprod:34e38b24a09e7665458d89b346f8b6504f2218a0ad6f69747996cc3a.5750 (state fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314#0) to addr_test1vpdxugvjyzy20mlg5tegcv4afj47ht5esyaehuwm4nfaq5q4n47xz, requested by the E05-T03 runner through the E05 MCP stdio server and SDK as the agent OS user. Fee input rotation to fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314#2 (3517407); collateral 554d0e6e8473fa586290d0a7ba2d9aab891fbc3150fcca4bcfcafb8c3220ef5e#1 unchanged; one signer restart (full 241 s quarantine) and gateway startup from the pinned G5 runtime 1ea5aa620c4048169d9c6748f3ed72a4206b48a1 (repo-g5). New gateway database g6.sqlite with principals e05-agent (read,preview,pay) and e05-reader (read); g5.sqlite and all G5 evidence untouched.",
  "preVerification": "Lead agent, Koios read-only before recording: fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314#0 24000000 at the script address, datum seq 4, reserve 5000000, ceiling 10000000, spent 6000000 (remaining 4000000), cap 3000000, expiry 1797233055336; fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314#2 3517407 unspent; collateral 554d0e6e…#1 5000000 unspent; tip block 5521105.",
  "procedure": "g5-driver.sh g6 phase (lead agent), with every privileged step at an operator terminal under script(1), never sudo inside a pipe; operator types sudo, the Blockfrost key and the payment confirmation. One-time marker per authorization; the runner's own marker also fails closed on a second payment.",
  "notAuthorized": "x402 settlement; any second payment or new intent key after a payment request was sent; automatic or blind retry; owner wallet actions; key or token exposure; any other UTxO.",
  "stop": "Any failure: stop and report. reconciliation_required: keep services running and the original intentKey; never delete markers or the database.",
  "status": "Authorized; not yet executed."
}
```

```json
{
  "id": "AUTH-G7-READONLY-CONSOLE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "APPROVED",
  "recordedAtUTC": "2026-12-12T16:19:08.566704+00:00",
  "approvedBy": "Technical lead (verbatim): Once G6 produces its confirmed SDK/MCP operation and PRs #73 and #74 have merged, immediately coordinate E06-T03. Authorize the read-only G7 verification and one-time pairing flow. No additional G7 payment or owner wallet mutation is authorized.",
  "scope": "E06-T03 read-only live console verification of the G6 SDK/MCP operation against the lead-run gateway, with one-time pairing codes issued by the lead (gateway CLI `pair`). No payment and no owner CIP-30 mutation.",
  "prerequisites": "G6 accepted with a confirmed and delivered SDK/MCP operation; PRs #73 and #74 merged to develop.",
  "status": "Authorized; not yet executed."
}
```

```json
{
  "id": "G6-ACCEPTANCE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T16:54:53.664069+00:00",
  "scope": "E05-T03 live SDK/MCP purchase on Preprod via the authorized direct ADA fallback (D13). Not x402: P0-07 x402 commerce remains INCOMPLETE. WP-13 and WP-16 keep their in-process and Yaci verification scope; this run is not a live rollback or concurrency test.",
  "authorization": "AUTH-E05-T03-G6-LIVE-MCP-PURCHASE (technical lead's AUTH-G6-LIVE-MCP-PURCHASE)",
  "runtime": {
    "services": "signer and gateway from pinned repo-g5 1ea5aa620c4048169d9c6748f3ed72a4206b48a1, one signer restart (241 s quarantine), fresh gateway database g6.sqlite",
    "runner": "verification/E05/E05-T03.test.mjs from develop 8091cb7682526a97571599eca4027f1c8f8941f5 (PR #76), run as the agent OS user under script(1) with the MCP stdio server and SDK",
    "runnerSha256": "9bf0cc7827cc85491eeaef52797f3bb2bb18f952e6fcb79f4f58fa5629fa37aa"
  },
  "operation": {
    "opId": "92ef7aed-43bd-4b09-b7ac-878e9d3aa86c",
    "intentKey": "3876ec91-3e09-4109-a758-3ecc3d1b3a8b",
    "principal": "e05-agent",
    "mode": "direct",
    "amount": "2000000",
    "phases": "reconciliation_required -> pending -> confirmed, delivered; no resubmission",
    "txId": "b7983b098be67eae61993e767c9738e424908013410251d48e5b09ed18731ec6"
  },
  "chain": {
    "network": "preprod",
    "verifiedBy": "Koios read-only, independent of the gateway",
    "inputs": [
      "fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314#0",
      "fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314#2"
    ],
    "block": 5521200,
    "depthAtCheck": 4,
    "fee": "494061",
    "merchant": "addr_test1vpdxugvjyzy20mlg5tegcv4afj47ht5esyaehuwm4nfaq5q4n47xz",
    "merchantPaid": "2000000",
    "newState": "b7983b098be67eae61993e767c9738e424908013410251d48e5b09ed18731ec6#0",
    "newStateLovelace": "22000000",
    "datum": "seq 5, reserve 5000000, ceiling 10000000, spent 8000000 (was 6000000), cap 3000000, expiry 1797233055336",
    "remainingAuthority": "2000000",
    "collateral": "554d0e6e8473fa586290d0a7ba2d9aab891fbc3150fcca4bcfcafb8c3220ef5e#1 untouched",
    "delegateTransactionsSinceG5": 1
  },
  "mcpProvenance": "Runner transcript: wallet_balance, wallet_permissions, wallet_preview over cap POLICY_DENIED, read-only principal wallet_preview and wallet_pay SCOPE_DENIED, wallet_sign rejected as unknown tool, wallet_preview, one wallet_pay, wallet_status polling across an MCP restart, repeated wallet_pay returning the same opId and txId, wallet_receipt with resource hash a6bd44ced34fc8a2731bb1b348da8288e9d0d5694a09356f251356bd9784d5f8 matching and SDK getReceipt equal. Runner result: 2 pass, 0 fail.",
  "database": "g6.sqlite holds exactly 1 operation (e05-agent, direct, confirmed, delivered, 2000000, the txId above). g5.sqlite and all G5 evidence untouched.",
  "driverNotes": "Three driver defects stopped runs before payment with nothing sent (unexported variable in the allocation check; preview env missing the expected state; then runner TAP format pinned). After payment the driver's final delegate-transaction comparison failed because its Koios helper dropped the txId argument; the lead agent repeated that check correctly (exactly one delegate transaction, this txId). Driver sha256 a50e25427d54d8822fe22f3c6fd1244b2621dab7dd2366f411c29aaeb36aa9d5.",
  "evidence": "Host H1 ~/warppact-ops/g6/logs (not in Git): e05-t03.log 95c6b5b8a547458d285cefb3e6c0cff8309fa7345cb47bc2a5d862601b31723f, g6-driver.log be6fe2af6fd9f74f207bfd8a677eaf612bd285665c00c70553ba502056914b09, g6-koios.log efc3c7715d20e4d03010b9b166104d6d42aa589c30085ddf37e1ac4555575500, gateway.log 5657fc17b0d9585ea9b83a016dc3d8b36ef97ecd971ac934da6769bf21238ded, signer.log 826842bd108122aa3b84ecf76e18478d7520c6fc26ee1d1d355c0d3e4b9ed60b; secret scan clean.",
  "canonicalStatus": "Direct ADA payment confirmed and resource delivered (authorized fallback; not x402). x402 commerce is incomplete (P0-07).",
  "released": "G7 (E06-T03 read-only console) prerequisites: G6 met; PR #73 merged. Signer and gateway left running for the G7 window. No further payment is authorized."
}
```

```json
{
  "id": "G7-ACCEPTANCE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "PASSED",
  "recordedAtUTC": "2026-12-12T17:31:37.228514+00:00",
  "scope": "PASSED only within AUTH-G7-READONLY-CONSOLE: read-only live console verification of the G6 SDK/MCP operation plus one pairing flow. No payment, no owner wallet mutation. This is not acceptance of the full E06-T03 owner lifecycle.",
  "authorization": "AUTH-G7-READONLY-CONSOLE; the technical lead's option A decision for PR #78 and one further pairing code for the rerun (12 Dec).",
  "runs": [
    {
      "run": 1,
      "startedUTC": "2026-12-12T17:00:30Z",
      "result": "FAILED at the receipt view (2 pass, 1 fail)",
      "cause": "off-chain/web/src/main.ts mounts the live console with receipts:null by design (receipts need an agent credential the console never holds), so the receipt route shows 'Receipt unavailable'; the E06-T03 test wrongly expected #wp-receipt-amount. Gateway refused nothing."
    },
    {
      "run": 2,
      "startedUTC": "2026-12-12T17:08:16Z",
      "head": "f6ba752 (PR #78, merged as c1f86a24f9f9cc495cfe450de16328ff7a2e93a9)",
      "result": "PASSED: 3 tests, 3 pass, 0 fail, 0 skipped",
      "pairing": "last authorized code, used once, file deleted, never printed or logged"
    }
  ],
  "runtime": "Console from develop 20bb5d8 (release/frontend.mjs, existing-account mode, no owner service) on 127.0.0.1:8541, proxying to the G6 gateway on 8540 (pinned runtime 1ea5aa620c4048169d9c6748f3ed72a4206b48a1). Console /health 200; its body reports ready:false because the owner upstream was deliberately not started.",
  "verified": {
    "network": "preprod badge, no fixture badge",
    "account": "preprod:34e38b24a09e7665458d89b346f8b6504f2218a0ad6f69747996cc3a.5750",
    "activity": "G6 operation 92ef7aed-43bd-4b09-b7ac-878e9d3aa86c shown Payment Confirmed, Delivery Delivered, tx b7983b098be67eae61993e767c9738e424908013410251d48e5b09ed18731ec6; one card; no unsettled operation shown as success",
    "receiptRoute": "'Receipt unavailable' notice, no receipt fields, no canonical success wording, no x402 claim",
    "leadCheck": "Lead agent re-hashed all evidence files, matched opId and txId to G6-ACCEPTANCE and inspected the 375px receipt-route screenshot."
  },
  "receipt": "NOT_SHOWN_BY_CONSOLE. Receipt evidence is the G6 SDK/MCP receipt recorded at G6-ACCEPTANCE, not this run.",
  "notRun": "Live console revoke and recover (NOT_RUN). Owner lifecycle evidence remains the G2-G5 records in their original environment and scope; not restated as live G7.",
  "requirementStatus": {
    "P0-09": "PARTIAL against the original full owner lifecycle requirement (live revoke/recover and console receipt display not demonstrated in G7)",
    "P0-07": "INCOMPLETE (x402 not implemented; direct ADA fallback only)",
    "WP-13/WP-16": "unchanged: in-process and Yaci scope only"
  },
  "evidence": "Host H1, outside Git, /Users/integral0830/warppact-ops/g7/evidence: e06-t03-activity-desktop.png 335bff0bd1e6c99687188a83818d852fe4a9168ea04524dda7dc5929fe9cb80f, e06-t03-activity-phone.png b093e69e262b6795b668cb0429e09c682827e1f4563827a85be93f2509d49ed5, e06-t03-receipt-route-desktop.png e169401041117c567ec82debbd45a11ebf41ebee6b435750a89f35f66161795f, e06-t03-receipt-route-phone.png 8f31f3cbcd162d8bc89abdbc12237a5c4a0e2667e40fca855ac411de3a1986b0, e06-t03-summary.json 52300a0588b01eece8a30f1b2956ace3d17184584fd8b42c511e35eff00e4aaf; redacted run log b6babe7e1e73dbb346929fa79acd1f8d6db6d66f91e4c611b3cc9f5bb409f1b8.",
  "services": "Console, gateway and signer stopped at 17:09:31Z; no live service running.",
  "canonicalStatus": "Direct ADA payment confirmed and resource delivered (authorized fallback; not x402). x402 commerce is incomplete (P0-07).",
  "released": "E07-T03 released: final mandatory-feature assessment and explicit limitations before G8."
}
```

```json
{
  "id": "FU-CI-YACI-FAUCET",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "OPEN",
  "recordedAtUTC": "2026-12-12T17:31:37.228514+00:00",
  "issue": "CI strict job intermittently fails in the scaffold src/contract.integration.test.ts with Yaci devnet faucet 'Topup failed' or 'timed out waiting for the devnet node and indexer', before team code runs. Seen on PRs #75, #78, #80, #81 (12 Dec); reruns pass.",
  "handling": "Rerun failed jobs only when the log shows this signature; any other strict failure blocks. Assigned to E07 for the G8 CI assessment."
}
```

```json
{
  "id": "FU-E04-PROVIDER-HEALTH-TIMEOUT",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "RESOLVED",
  "recordedAtUTC": "2026-12-13T05:04:53Z",
  "supersedes": "OPEN disposition recorded at 2026-12-12T15:36:29.616292+00:00",
  "candidateReviewed": "15b614c3478c6ee9a43939b6d1fa7a4e444f582d",
  "pr": "https://github.com/Zerovant-Labs/warppact/pull/77",
  "fix": "2092a103b47020cb1c3adc079927ab8a7790aa27",
  "head": "f9a22f84aefef91c5cae5808050876a9d4d5d5bd",
  "merge": "e3bff4d3174b950cee89bb561982af6414efae55",
  "headAndMergeTree": "c5c9d66e89b199e4472cf06cc5131254759d65d6",
  "review": "GitHub records an approval on the exact PR head.",
  "ci": {
    "run": "https://github.com/Zerovant-Labs/warppact/actions/runs/49012560451",
    "classify": "SUCCESS",
    "fast": "SUCCESS",
    "strict": "SUCCESS",
    "ci-required": "SUCCESS"
  },
  "evidence": "PR #77 is ancestral to the reviewed candidate. The gateway and E04 verification paths match the merge. E04-T02 covers the 5.5-second delayed provider response, cache expiry, provider refusal, network mismatch, and signer readiness.",
  "scope": "Gateway readiness allows 12 seconds and can use a last-good provider response up to 60 seconds old during a timeout. The published V1 health response is unchanged. Patched Preprod replay is NOT_RUN. The historical G5 record remains pinned to 1ea5aa620c4048169d9c6748f3ed72a4206b48a1.",
  "tracking": "The ledger follow-up identifies no separate GitHub issue. PR #77 is the public code-resolution reference.",
  "leadDecision": "Technical lead approved closure on 2026-12-13 based on merged PR #77."
}
```

```json
{
  "id": "DEC-G8-E01-SUPPLEMENT-DEFER",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "DEFERRED",
  "recordedAtUTC": "2026-12-13T05:04:53Z",
  "candidateReviewed": "15b614c3478c6ee9a43939b6d1fa7a4e444f582d",
  "branch": "feat/e01-smart-accounts",
  "commits": [
    "7de6c11e6e3c13da17d08d54f6021a5d0d149360",
    "2c9601f7651f1d207e36d4b4cf000c46e8c5334e",
    "95fcf8c201ab8dc6921763c9a965fc4f55405936"
  ],
  "paths": [
    "planning/progress/E01.md",
    "verification/E01/G1-VALIDATOR-EVIDENCE.md"
  ],
  "reason": "The reviewed candidate includes G1 via PR #39 at 39c71a0e03a38d669cfbbccabef911621b7ac6dd. The validator, blueprint, executable E01 evidence, and E07-T03/E07-R suites already supply the release evidence.",
  "decision": "Retain the branch history and defer the supplementary Markdown from V0.1. Any later documentation PR can clarify the first Set versus subsequent ceiling bounds, record the exact Set redeemer check added in d24c6daff51ad818ed1cf2be5c0cb3a5ab333a99, and distinguish inclusive and exclusive Pay expiry bounds.",
  "leadDecision": "Technical lead approved deferral on 2026-12-13.",
  "scope": "The supplementary docs remain deferred. G8 verification and exact-head merge authorization are still pending."
}
```

```json
{
  "id": "DEC-G8-CONDITIONAL-PARTIAL-RELEASE",
  "revision": "WP-PLAN-R2",
  "owner": "lead",
  "state": "RECORDED",
  "decisionDateUTC": "2026-12-13",
  "candidateReviewed": "15b614c3478c6ee9a43939b6d1fa7a4e444f582d",
  "candidateTree": "6c026e00bb976a16e1ec257477c9bc869a57760d",
  "leadDecision": "CONDITIONAL_PARTIAL_RELEASE_DIRECTION_APPROVED",
  "G8": "BLOCKED",
  "G9": "NOT_READY",
  "mergeAuthorization": "PENDING_EXACT_RELEASE_HEAD",
  "externalCI": {
    "source": "GitHub Actions API verified directly by the release coordinator on 2026-12-13",
    "url": "https://github.com/Zerovant-Labs/warppact/actions/runs/49017663358/attempts/2",
    "strictDetail": "Consecutive strict build and devnet acceptance step executed and succeeded.",
    "run": 49017663358,
    "attempt": 2,
    "classify": "SUCCESS",
    "fast": "SUCCESS",
    "strict": "SUCCESS",
    "ci-required": "SUCCESS"
  },
  "acceptanceScope": {
    "P0-07": "INCOMPLETE. Direct ADA fallback demonstrated. No x402 compliance claim.",
    "P0-09": "PARTIAL. Live read-only console and pairing demonstrated. Full owner lifecycle remains unqualified.",
    "environmentLimits": "Retain all original acceptance criteria, environment-specific limitations and existing NOT_RUN results."
  },
  "outstanding": "Independent public fresh-clone verification, local Yaci strict and E07 evidence, full and production dependency advisory reviews with runtime disposition, checked Preprod deployment and read-only startup, and final lead approval against the qualified release head. Apply D11 if the candidate changes. Final main clean-clone verification is a separate G9 gate."
}
```

## Handoff conditions

The final candidate is identified by its pushed foundation branch head and PR. Final test logs/digests for that exact commit must be attached to the PR after clean-checkout verification. No commit embeds its own SHA. Artifact manifest shared/v1/manifest-v1.json covers V1 sources, fixtures and both dependency locks. Independently verify manifest contents and file-byte hashes before accepting. The blueprint/warppact-v1.json applied-script/descriptor handoff belongs to E01 at G1 and does not exist at F0.

After approved merge, lead uses SETUP §4 to verify the actual merge OID and tree, then publishes a reviewed ledger increment with PR/head/base/F0_SHA, lock/manifest digests, tests, timestamp and named consumers. Only then SETUP §3 creates the seven refs, verifies every first tip equals F0_SHA, records the receipts and separately authorizes writers. No automatic merge or feature launch is performed by foundation tooling.

Dependency audit inventory remains nonzero. Read planning/decisions/F0-dependencies.md for dated, independently reviewed reachability and the E03/E05/release recheck requirements. Preprod deployment, signing and payments require separate operator approval; F0 performs only throwaway local-chain transactions.
