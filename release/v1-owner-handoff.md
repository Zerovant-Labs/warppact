# V1 verification handoff

Base develop 2d7cf99. This is a separate candidate. The operator on the receiving host owns verification. No results are asserted here. Preserve historical G7 and D13 evidence.

## Local batch

Use a fresh clone, the toolchain from release/submission-checklist.md and Playwright Chromium. With no live WP_E06_T03 variables, from repository root run

```sh
npm ci
npm run build --workspace @warppact/v1
npm run build:packages
node --test --test-concurrency=1 --test-name-pattern='owner activity|rollback_receipt|activity_receipt|rollback_timeout|stale_and_pending|gateway_pairing|owner_journey|actions_paused_when_unconfirmed|revoke_pending_not_effective|t03_fails_closed' verification/E04/E04-T01.test.mjs verification/E06/E06-T01.test.mjs verification/E06/E06-T02.test.mjs verification/E06/E06-T02-gateway.test.mjs verification/E06/E06-T03.test.mjs
node --test verification/E07/E07-T03.test.mjs
```

Check paired owner access to only its account, exact transaction and amount, absence of agent credentials, pending and stale actions paused, disputed history distinguished from confirmation, and agent receipt parity. Record exact commit, environment and redacted output for each required case. Skips are not passes.

## Live evidence still required

Under fresh approval use E06-T03's documented environment with the existing G6 operation, paired gateway database and an empty external evidence directory. Run node --test verification/E06/E06-T03.test.mjs. This read-only walkthrough requires the original operation and resource. Do not pay again to recreate missing records.

Keep live owner create, fund, grant, update, revoke, expiry, withdraw and gateway-off recovery separate. Each public action needs explicit approval and test funds. Record chain points, confirmed counter preservation, owner payout, fees and collateral separately. No keys or pairing codes in evidence.

D13 remains binding. Hosted x402 verification failed historically. Direct ADA delivery cannot close P0-07. Reopening the commerce gate requires lead review and proof of a compatible ledger-validating facilitator. For the release candidate follow the existing G8/G9 checklist including independent fresh-clone, advisory disposition, exact-head review and human submission. Do not merge this branch into V2 or the release without review.
