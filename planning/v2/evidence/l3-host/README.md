# L3 Mac host operator handoff

Status: PARTIAL. Full financial acceptance remains BLOCKED.

Current follow-up: [LATEST.md](LATEST.md) records accepted M13B at `b7cf6cd`,
five further passing native tests, and direct service startup diagnostics.
The original source attribution below remains attached to the initial run.

Source checkout: `79df6335c6f5b3ff84145a2b828508a0717cd1b2` on an isolated
`ops/v2-l3-host` worktree of `Zerovant-Labs/warppact`.
The human requested native Mac execution instead of containers. No application
source or deployment configuration was changed. This packet is for Lead and
W10 review before inclusion in `release/v2`.

## Verified preparation

- Node `22.22.0`, npm `10.9.4`, Aiken `1.1.24+bacbeb3`, and gitleaks `8.24.3` are installed.
- `npm ci --ignore-scripts --no-audit --no-fund` installed 338 pinned packages.
- `npm run build:v2` passed its foundation checks and verified five entrypoints.
- Provider and static-site preparation: 18 tests passed with the Compose-specific
  case excluded. The original unfiltered run passed 18 and failed one when its
  embedded `docker compose config` command found no Compose subcommand. No
  containers started. This is not a Compose pass.
- Existing web preparation: seven tests passed, including native HTTP startup,
  gateway-off local test coverage, and isolated Chromium. These tests use local
  test fixtures and do not establish live Preprod correctness.
- `ui-preparation.json` and 25 screenshots capture seven static-site locations
  and 18 console paths using temporary native servers. These screenshots use
  no financial fixtures and no connected wallet. They are preparation evidence,
  not proof of real balances, payments, receipts, or recovery.
- Four separate V2 key-wallet identities were generated. Local private files
  are under `~/.config/warppact/v2-l3`, mode `0600`, in a mode `0700` directory.
  Only public addresses, payment key hashes, transaction IDs and UTxOs are in
  this packet. No V1 account keys or UTxOs were used.
- The human funded the new owner wallet from the official Preprod faucet.
  `faucet-confirmation.json` records independent Koios observation at depth 14.
  `funding-preview.json` and `funding-journal.json` describe the bounded
  key-wallet provisioning transaction. Koios observed depth four and all 11
  resulting UTxOs. `funding-verification.json` checks every expected output and
  exact conservation of the 10,000,000,000-lovelace input, including the
  180,769-lovelace network fee. See `provisioning-confirmation.json` and
  `account-observation.json` for the raw public readback.
- Secret scanning passed with 12 exact public-hash locations reviewed as false
  positives. Each hash was rederived from its public address. The narrow packet
  ignore list and `secret-scan-review.json` preserve that review; no scanner
  rule or root configuration was disabled or changed.

## Blocking findings

| ID | Observation | Required owner action |
| --- | --- | --- |
| L3-01 | Initially no M13B acceptance was found. RESOLVED by the later `b7cf6cd` handoff. | See LATEST.md for the accepted SHA and native follow-up. |
| L3-02 | Core registry size is 27,360 bytes; governance is 21,800 bytes. Both exceed a 16,384-byte transaction before overhead. | Lead supplies deployable artifacts and publication proof. |
| L3-03 | `node off-chain/gateway/src/v2/main.ts` exits 1 with `INVALID`. Its direct entrypoint unconditionally throws after parsing. | Gateway owner supplies complete live process wiring. |
| L3-04 | Koios identity verified, but the requested Demeter dual-observer probe returned `ok: false`, `genesisMatch: false`, no tip agreement and null readiness. No provider credential was found in the inspected local operator locations. | Operator supplies working local credential; provider owner verifies both observers and write guard. |
| L3-05 | `/v2/rewards` and `/v2/recovery` return 404. The actual catalog uses `campaigns` and `security` for these experiences. | W09 reconciles the prompt and final route evidence. |
| L3-06 | Empty overview displays a green confirmed label and slot 0/all-zero block with no vault or provider data. | W09 ensures unavailable data cannot appear ledger-confirmed. |
| L3-07 | No native PostgreSQL or nginx executable was found. The current API directly defaults to `createSqlitePgDriver`, not a live PostgreSQL driver, and defaults to an in-memory database. | Lead resolves durable database deployment and verifies the intended native topology. Installing an unused database does not close this gap. |
| L3-08 | Human reports no OP-01 through OP-05 notes. | Collect real interviews; retain NOT_RUN until supplied. |
| L3-09 | No verified Preprod USDM policy/name, inventory or faucet was supplied or found in the inspected operator configuration. | Record an exact available native asset and source before testing it; no stablecoin claim. |

No M02 live write/failover, M06 script settlement, M07 live profiles, M10 live
payroll, or M13 owner recovery drill has passed on this host. Their status is
NOT_RUN, blocked by the above prerequisites. Funding key-controlled test
wallets does not close a smart-account or commerce requirement.

## Native host operation

Use the explicit pinned runtime, including from outside the original checkout:

```sh
export PATH="$HOME/.nvm/versions/node/v22.22.0/bin:$PATH"
node -v
npm -v
npm ci --ignore-scripts --no-audit --no-fund
npm run build:v2
node --test --test-skip-pattern='deploy/v2 compose stack' \
  off-chain/engine/src/v2/provider/checks/M02A.test.mjs \
  off-chain/engine/src/v2/provider/checks/M02B.test.mjs \
  site/v2/checks/M13-site-prep.test.mjs
node --test off-chain/web/src/v2/checks/M13-web-prep.test.mjs
```

Native screenshot preparation starts temporary loopback servers, blocks browser
requests outside loopback, captures the actual empty console and static site,
and shuts the servers down. It never starts the financial stack:

```sh
node planning/v2/evidence/l3-host/operator/capture-preparation.mjs
```

After the remaining deployment blockers are resolved, run the existing service
entrypoints directly as separate native processes. Map Compose service names
to `127.0.0.1`, use distinct persistent runtime directories and file paths for
secrets, and preserve the service health and readiness distinctions:

| Service | Existing native command | Gate status |
| --- | --- | --- |
| Observer | `node off-chain/engine/src/v2/observer-main.ts` | Full live readiness NOT_RUN. A 200 health response alone is insufficient. |
| API | `node off-chain/org/src/base/api-main.ts` | Full persistent deployment NOT_RUN; database wiring unresolved. |
| Gateway | `node off-chain/gateway/src/v2/main.ts` | Startup diagnostic FAILED; do not use this command as a working deployment instruction yet. |
| Merchant | `node off-chain/commerce/src/v2/merchant-main.ts` | Live catalog, observer and facilitator inputs unresolved. |
| Web | `node off-chain/web/src/v2/server-main.ts` | Temporary host startup verified by existing tests; no live backend acceptance. |
| Site | Static files served by the temporary native screenshot server | Page preparation verified; nginx deployment parity NOT_RUN. |
| PostgreSQL | No native command is currently installed or integrated | NOT_RUN. |

The full native stack has not been started or represented as ready. No native
launcher can replace missing gateway, provider, database or validator wiring.
Do not replace them with successful mock services to close a gate.

For public readback, the operator helpers query Koios and retain integer units:

```sh
node planning/v2/evidence/l3-host/operator/observe-accounts.mjs
node planning/v2/evidence/l3-host/operator/confirm-transaction.mjs TX_HASH SAFE_LABEL
```

`fund-accounts.mjs` is limited to the one recorded faucet input and four new
wallets. It saves a private draft, verifies a preview digest and transaction
identity before signing, caps fees at 500,000 lovelace, and journals before
submission. It refuses a second attempt after a signed transaction or journal
exists. Reconcile the existing hash after any ambiguous outcome. Do not rerun
it to manufacture more test payments.

See [business validation](business-validation.json), [submission checklist](SUBMISSION.md),
and the SHA256 inventory for the remaining evidence and handoff state.
