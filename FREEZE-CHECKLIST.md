Execution note: the technical lead approved WP-PLAN-R2/V1 freeze in the F0 execution session. See [foundation progress](planning/progress/LEAD-FOUNDATION.md) for bundle identity and authorization; the checklist below retains the original planning baseline.

# WarpPact • technical lead freeze checklist

**WP-PLAN-R2 · READY_WITH_CONDITIONAL_GATES · human freeze pending.** The corrected original operator contract has been reconciled. The review verifies the plan, file ownership and launch procedure. No competition repository, F0_SHA, deployed validator or passed execution gate is asserted. [Reconciliation record](planning/15-PLAN-VALIDATION.md) · [original SETUP](planning/sources/SETUP-original.md)

## Decisions that need a human

- [ ] **Before freeze, technical lead:** approve WP-PLAN-R2, P0 scope, V1 financial/ABI decisions, artifact and file owners, host capacity and human review coverage. Accept the bounded script-funded x402 probe and its documented incomplete-P0 fallback. Record approver, timestamp, revision and bundle identifier. [Decisions](planning/14-DECISION-REGISTER.md) · [probe owners and cutoffs](planning/11-BLOCKERS-AND-FALLBACKS.md)
- [ ] **Before G0, entrants and lead:** confirm age 18+, applicable sanctions and wallet-history restrictions, Singapore residence/citizenship exclusion, sponsor/operator affiliation and household exclusions, privileged event roles, previous Cardano hackathon prize exclusions and one-entry limit. Resolve permitted use of AI and pre-event planning materials with the organizer if unclear. Register each eligible human during the event. Confirm repo slug, organization access, public creation and scaffold-first origin. [Official rules §§2–5](https://alwaystrue.io/terms-hackathon)
- [ ] **Before F0/feature launch, lead:** name the H1 foundation writer, authorize assigned-branch pushes, designate one merge authority, confirm feasible independent reviews and isolation on H1/H2/H3. Verify F0 acceptance and record all seven initial remote tips.
- [ ] **Before public smoke/deployment, operator:** approve Preprod network, provider quota, funded owner/merchant/fee accounts, collateral and spending limits, signer isolation and E07 deployment authority. Keep secrets out of the ledger.
- [ ] **At release, lead:** approve the tested release candidate, exact final SHA and submission. Record any incomplete scope explicitly. Capture the form receipt privately. A later pitch submission or interview is a separate human action.

## Launch order

1. **G0, H1 lead.** Open after Dec 10 12:00 UTC (17:30 IST). Run SETUP §1 for `cardano-init`, root SHA verification, public creation and baseline checks. Submit kickoff by Dec 10 23:59 UTC (Dec 11 05:29 IST).
2. **F0, H1 only.** Launch [planning/execution/F0-FOUNDATION.md](planning/execution/F0-FOUNDATION.md) in `$HOME/warppact-work/repo` on `foundation/f0`. Run `npm ci`, `node --test shared/v1/tests/contract.test.mjs`, `just build` and `CARDANO_INIT_REQUIRE_DEVNET=1 just test`. Review and merge into develop. Resolve F0_SHA from that accepted PR and validate its artifact digests. [Foundation and PR commands](SETUP.md#2-f0--serialized-foundation)
3. **Branch handoff.** Lead runs SETUP §3 to create only missing refs from F0_SHA and verify all seven initial remote tips **equal** F0_SHA. Record those values before releasing writers. Each host uses the §3 clone/worktree command block with its WP_EXECUTOR, then pastes its assignment's launch prompt. A later ancestor check alone cannot establish a branch's initial tip. [Branch and runtime commands](SETUP.md#3-lead-creates-the-seven-refs-then-hosts-launch-isolated-writers)

|Host|Parallel assignments after F0|Branch → first increment|
|---|---|---|
|H1|[E01 Smart accounts](planning/execution/E01-SMART-ACCOUNTS.md) · [E02 Wallet engine](planning/execution/E02-WALLET-ENGINE.md)|`feat/e01-smart-accounts` → E01-T01 · `feat/e02-wallet-engine` → E02-T01|
|H2|[E03 Commerce](planning/execution/E03-X402-COMMERCE.md) · [E04 Gateway](planning/execution/E04-AGENT-GATEWAY.md) · [E05 SDK/MCP](planning/execution/E05-SDK-AND-MCP.md)|`feat/e03-x402-commerce` → E03-T01 then independent T02 merchant · `feat/e04-agent-gateway` → E04-T01 · `feat/e05-sdk-mcp` → E05-T01|
|H3|[E06 Web wallet](planning/execution/E06-WEB-WALLET.md) · [E07 Verification](planning/execution/E07-VERIFICATION-AND-RELEASE.md)|`feat/e06-web-wallet` → E06-T01 · `feat/e07-verification-release` → E07-T01/CI0|

4. **Live integration.** G1 publishes contracts. E07-D also requires the owner builder and deployment preflight. E02-P releases the script-payer seam for E03-P. G2 qualifies real wallet/recovery. G3 independently qualifies the gateway against fixtures. G4 requires script-funded Preprod payment **and delivery**. E04-T02 + G4 precede G5 real gateway reconciliation. G5 releases parallel G6 live SDK/MCP and G7 live web work. The 26 exact prerequisite sets and per-task commands govern each PR. [Increment graph](planning/07-DEPENDENCIES-AND-OWNERSHIP.md) · [UTC/IST milestones](planning/13-IMPLEMENTATION-SCHEDULE.md)
5. **Release.** E07 verifies all P0 cases and the G8 candidate by H66. Freeze features for the final 12 hours. Run SETUP §5 from a fresh clone of the final main merge SHA. G9 means ready to submit by H76 (Dec 13 16:00 UTC / 21:30 IST). Lead submits before H78 (18:00 UTC / 23:30 IST). [Release commands](SETUP.md#5-release-from-the-verified-sha)

For every independently completed feature, bug fix, test or meaningful increment, run the scoped checks, stage owned paths, scan secrets, commit with its task ID and immediately push to its assigned branch. Preserve merge ancestry. Release a consumer only on the integrated SHA, matching artifact/version, actual evidence and lead ledger entry. [Commit and merge commands](SETUP.md#4-commit-merge-and-hand-off-each-increment)
