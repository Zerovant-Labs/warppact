# WarpPact

Agent-native programmable smart-account wallet and delegated spending authorization protocol on Cardano (`Zerovant Labs`). Built on Aiken Plutus V3 validators composing IOG's [`contracts-library`](https://github.com/input-output-hk/contracts-library) (`v0.2.0`), with a TypeScript off-chain wallet engine, scoped HTTP gateway, isolated delegate signer, SDK + stdio/remote MCP server, and CIP-30 multiwallet owner console.

**Hackathon team** Zerovant (Zerovant Labs)

> ### Judges: start here
>
> | What | Where |
> | --- | --- |
> | **Pitch deck (8 slides, PDF)** | [`release/v2/pitch/WarpPact-Pitch-Overhaul.pdf`](release/v2/pitch/WarpPact-Pitch-Overhaul.pdf) |
> | **Console & site screenshots** | [V2 Pitch Deck & Console Screenshots](#v2-pitch-deck--console-screenshots) · files in [`verification/v2/deployment/screenshots/`](verification/v2/deployment/screenshots/) |
> | **Confirmed Preprod transactions** | [`release/v2/preprod-evidence-v2.json`](release/v2/preprod-evidence-v2.json) · [`release/v2/preprod-manifest-v2.json`](release/v2/preprod-manifest-v2.json) |
> | **Requirement-by-requirement status** | [`release/v2/requirements-matrix.md`](release/v2/requirements-matrix.md) · [`release/v2/release-status.md`](release/v2/release-status.md) |
> | **Honest gaps (`NOT_RUN` / partial)** | [`release/v2/known-limitations.md`](release/v2/known-limitations.md) |
> | **Reproduce the build** | [V2 Clean Checkout Build & Run Prerequisites](#v2-clean-checkout-build--run-prerequisites) |
> | **Live site** | <https://warp-pact.zerovant-labs.tech/> |

## WarpPact V2 Overview & Honest Status

WarpPact V2 extends the frozen V0.1 single-account prototype (`account.ak`, marker `5750`) into a multi-vault, multi-tenant smart-account platform under `blueprint/v2/registry.json`, `shared/v2/`, `off-chain/**/src/v2/`, `site/v2/`, and `deploy/v2/`:

- **Five compiled Plutus V3 validators (`Aiken v1.1.24`, marker `575032`):**
  - `v2/core` (`484b2642be35fbe05206b2e2ac5ffd394cdc697eca8f734fc23bce8a`, `15383` B)
  - `v2/guard` (`4b5269970ac874320bbb889182bb37992995b13b9fb8ece5a66e8003`, `7251` B, external script guard for `Create` and `Configure`)
  - `v2/governance` (`358d4dea566004408e207e939aa173db754908c151a49fad5f5bbaf3`, `15864` B)
  - `v2/payroll` (`617c419725caeb8b399bde6d0f86951a8d7b5a186702a1b85cd07ed3`, `6568` B)
  - `v2/rewards` (`c764c3354b7ebbdb2226887bcba4151fc4d2bed41521c2541273223f8`, `6908` B)
- **Local vs Live Preprod V2 Status:**
  - **Validators & Unit/Integration Suites:** All five unapplied validators compile under the 16,384 B Preprod tx limit and pass Aiken unit tests locally (`1,080` checks); parameterized `v2/core` publication signed on Preprod measured `15,750` B (`30b761e7...`), while parameterized `v2/governance` Preprod tx size has not yet been measured on chain. `npm run build:v2` compiles all 5 service entrypoints (`observer`, `api`, `gateway`, `merchant`, `web`).
  - **Live Preprod V2 Drills (`VERIFIED_PREPROD` for Core/Gateway/Payroll):** `v2/guard` publish (`5b354a3a...`, partner `68b85635...`) and stake registration (`fadbed5d...` on `ops/v2-l3-host`), `v2/core` publish (`46300b3a...`, partner `30b761e7...`), `Create` (`f0eb978a...`), `Fund` 100 tADA (`dadb9fed...`), `Configure` (`0eeeee4b...`), live HTTP Gateway `Pay` 2 tADA + 422 over-cap refusal + replay (`af465f2b...`), `Revoke` (`37af3669...`), Gateway-OFF `Withdraw` (`7ea8276c...`), Gateway-OFF `Close` (`a7cebed7...`), and `v2/payroll` `CreateLock` (`f99e8158...`) + `Claim` (`678dcf71...`) are confirmed on Cardano Preprod (`depth >= 3`; see [`release/v2/preprod-evidence-v2.json`](release/v2/preprod-evidence-v2.json) and [`release/v2/preprod-manifest-v2.json`](release/v2/preprod-manifest-v2.json)).
  - **Remaining Open V2 Gaps (`NOT_RUN` / `INCOMPLETE`):** Live Preprod USDM payment (`NOT_RUN`), `v2/rewards` & `v2/governance` live Preprod transactions (`NOT_RUN`, local suites pass), hosted `x402` facilitator settlement (`INCOMPLETE` / `x402Available: false` without `WARPPACT_FACILITATOR_URL`), external `OP-01..OP-05` interviews (`NOT_RUN`, `No Current Traction Claimed`), 7-container Docker Compose boot, and archived `S1`/`S2` + `L4` clean-clone seal (`verification/v2/final/`). See [`release/v2/release-status.md`](release/v2/release-status.md) and [`release/v2/known-limitations.md`](release/v2/known-limitations.md).
  - **Persistence Runtime:** Live `api-main.ts` and `gateway` use SQLite (`WAL`); `postgres` in `deploy/v2/compose.yaml` is reserved for future PostgreSQL deployment (`001_init.sql`..`003_guards.sql`) and has no `pg` driver wired yet.
  - **Audit & Mainnet Disclaimers:** Contracts are unaudited (`P2` future work) and mainnet usage is unsupported.

### V2 Pitch Deck & Console Screenshots

- **Pitch deck (8 slides):** [`release/v2/pitch/WarpPact-Pitch-Overhaul.pdf`](release/v2/pitch/WarpPact-Pitch-Overhaul.pdf) covers the problem, integrated architecture, conceptual 10,000 tADA treasury workflow, Preprod verification matrix, business model, the bounded `$5,000` six-week delivery plan, and the grant ask.
- **Screenshots** (captured from the V2 console and site render; the console views show an empty, unobserved workspace, with no live ledger session, vault or traction claimed; the site Plans page prices are hypotheses). Files live in [`verification/v2/deployment/screenshots/`](verification/v2/deployment/screenshots/).

| Console overview | Console vaults |
| --- | --- |
| ![V2 console overview](verification/v2/deployment/screenshots/console-overview.png) | ![V2 console vaults and multi-vault wizard](verification/v2/deployment/screenshots/console-vaults.png) |

| Console payroll | Console recovery |
| --- | --- |
| ![V2 console payroll and vesting locks](verification/v2/deployment/screenshots/console-payroll.png) | ![V2 console gateway-independent owner recovery](verification/v2/deployment/screenshots/console-recovery.png) |

| Site landing | Site plans (pricing hypotheses) |
| --- | --- |
| ![V2 site landing page](verification/v2/deployment/screenshots/site-landing.png) | ![V2 site plans and tier comparison](verification/v2/deployment/screenshots/site-plans.png) |

### V2 Clean Checkout Build & Run Prerequisites

```bash
npm ci --ignore-scripts
(cd on-chain && aiken build)   # generates gitignored on-chain/plutus.json needed by v2/core and v2/guard
npm run build && npm run build:v2
node off-chain/sdk/src/v2/cli.ts help
```

Note: `node off-chain/sdk/src/v2/cli.ts` runs TypeScript directly under Node `v22.22.0` (there is no global `warppact-v2` bin in `package.json`). For Preprod `server-main.ts` / `deploy/v2`, publish and register `v2/guard` once on Preprod and set `WARPPACT_GUARD_REF=<txHash>#0`, and see [`deploy/v2/README.md`](deploy/v2/README.md) and [`site/v2/quickstart.html`](site/v2/quickstart.html).

> **Honest V0.1 Status Disclosures**
> - **Commerce (`P0-07` / `G4`):** Direct ADA payment confirmed and resource delivered (authorized fallback; not x402). x402 commerce is incomplete (`P0-07`). The hosted Preprod facilitator (`https://x402.preprod.cardanofoundation.org/verify`) rejected our script-funded payment payload (`invalid_exact_cardano_payload_phase1_invalid`). WarpPact claims no x402 compliance or settlement.
> - **Web Wallet (`P0-09` / `G7`):** `PARTIAL` on Preprod (live G7 console verification covered read-only activity and pairing with `receipts: null`; live Preprod CIP-30 write lifecycle actions, revoke, and recovery were `NOT_RUN` on Preprod and are verified locally in Aiken-backed browser tests).
> - **Provider Shutdown (`DEC-PROVIDER-FINAL`):** Live Preprod targets `https://cardano-preprod.blockfrost.io/api/v0` exclusively via external `BLOCKFROST_PROJECT_ID`. Blockfrost announced Preprod shutdown on `30 December 2026`.

---

## 1. What WarpPact Is and Why It Exists

Autonomous AI agents need to pay for APIs, compute, and data resources on their own, without humans clicking "Sign" on every micro-purchase. Conventional crypto wallets create an unacceptable dilemma:

1. **Give the agent the private key:** A prompt injection, runtime bug, or compromised tool can drain the entire wallet or execute arbitrary transactions.
2. **Rely solely on off-chain API budgets:** If the gateway, database, or delegate runtime is misconfigured or bypassed, nothing prevents unauthorized transfers on chain.

**WarpPact solves both halves of the problem:**

- **On-chain enforcement:** The human owner locks ADA into a dedicated Plutus V3 smart-account vault parameterized per account (`ownerKeyHash`, `seedRef`) and grants a bounded **mandate** stored in an inline datum: fixed lifetime spending ceiling, per-payment cap, single approved merchant enterprise address, fixed asset (`ADA` / lovelace), and expiration timestamp.
- **Zero owner key exposure:** The AI agent connects through `@warppact/sdk` or a local stdio MCP server using a narrow HTTP bearer token. The agent never receives owner keys, delegate signing keys, provider credentials, or arbitrary transaction-signing endpoints.
- **No accidental budget reset:** Re-funding principal, updating policy bounds, or revoking and re-granting a mandate preserves historical `spent` and never allows raising the lifetime ceiling above the original grant.
- **Gateway-independent owner recovery:** Even if the agent, delegate key, gateway database, or hosted services vanish or stall, the human owner can withdraw principal or `Close` the vault directly against Cardano (`just recover-owner` + CIP-30 wallet or owner CLI) to recover `principal + reserve`.

---

## 2. How It Works

### Actors and Custody Model

| Actor / Component | Responsibility | Trust & Custody Boundary |
|---|---|---|
| **Human Owner (`CIP-30` / CLI)** | Creates/funds smart-account vaults, grants/changes/revokes mandates, withdraws principal, closes vaults | Private keys remain inside the owner's CIP-30 wallet (or external mode-`0600` key envelope in operator deploy); never sent to gateway or console server |
| **AI Agent (`SDK` / `MCP`)** | Checks balance/permissions, previews payments, requests direct ADA payments, fetches delivered receipts | Scoped loopback bearer token (`read`, `preview`, `pay`) bound to one account; zero admin or signing capability (`wallet_sign` does not exist) |
| **Agent Gateway (`@warppact/gateway`)** | Authenticates callers, enforces single-in-flight account locking (`BUSY`), persists durable operations in SQLite WAL, reconciles chain inclusion/rollbacks, pairs read-only console activity | Cannot alter on-chain policy, sign without the isolated signer, or fabricate ledger balances |
| **Isolated Delegate Signer (`E02` + `E04`)** | Enforces 241 s monotonic startup quarantine; decodes and re-verifies unsigned transaction body CBOR, fees (`<= 2 ADA`), collateral (`<= 5 ADA`), validity window, inputs, outputs, and redeemer before Ed25519 signing | Separate OS user communicating over a private Unix socket (`0o660` + HMAC challenge); only holds bounded delegate fee/collateral inputs (`<= 10 ADA`) |
| **Cardano Ledger (Plutus V3)** | Authoritative state (`AccountDatum`), singleton marker token enforcement, strict value conservation, signature/deadline checks | Final arbiter of every state transition (`on-chain/validators/account.ak`) |
| **Owner Web Console (`@warppact/web`)** | Browser dashboard for multiwallet CIP-30 owner signing, vault balances, policy management, permitted-payment previews, paired activity monitoring, and agent setup | Fails closed when upstreams are unreachable; `src/main.ts` holds `receipts: null`, no provider key, and strict `default-src 'self'; style-src 'self'` CSP |

### System Data Flow

```text
Human Owner Browser (CIP-30 Multiwallet: Eternl, Lace, etc.)
   | same-origin loopback HTTPS/HTTP proxy (no secrets in browser)
   +--> @warppact/web console server (127.0.0.1:$WP_WEB_PORT)
          |-- /owner/v1/*         --> @warppact/engine Owner Service ($WP_OWNER_PORT)
          |                             `-- Reads Cardano state & builds unsigned tx drafts
          `-- /gateway/owner/v1/* --> @warppact/gateway Read-Only Activity ($WP_GATEWAY_PORT)

AI Agent Runtime
   | stdio JSON-RPC (never HTTP-exposed)
   +--> @warppact/sdk stdio-server (WP_AGENT_TOKEN_FILE, 0600)
          | loopback HTTP Bearer token
          `--> @warppact/gateway (SQLite WAL + reconciler)
                 |-- Checks policy/intent idempotency -> constructs tx via @warppact/engine
                 |-- Requests witness via Unix socket -> Isolated Delegate Signer (quarantined)
                 |-- Submits to Cardano (Blockfrost / Yaci DevKit) & tracks depth >= 2
                 `-- Coordinates direct delivery & SHA-256 verification via @warppact/commerce
```

### On-Chain Protocol State Machine (`on-chain/validators/account.ak`)

Each smart-account vault is a compiled Plutus V3 validator parameterized in exact order `(owner: VerificationKeyHash, seed: OutputReference)` using pinned **Aiken `v1.1.24`** (`aiken blueprint apply` against [`blueprint/warppact-v1.json`](blueprint/warppact-v1.json)). The resulting 28-byte script hash `H` serves both as the enterprise script payment credential and the singleton marker policy ID (asset name hex `5750` = `"WP"`).

1. **ContractsLibrary Composition (`v0.2.0`):**
   - `Create` mint action composes `event_triggered/vault_nft.validate` (`authority = owner`) alongside strict `seed` UTxO consumption, singleton `+1` marker mint, zero extra mints, and initial datum rules (`seq=0`, `enabled=0`, `spent=0`, `ceiling=None`).
   - `Destroy` mint action composes `smart_wallet/mint.validate_burn`, requiring `Close` spend cooperation, `-1` marker burn, owner signature, and full payout to `enterpriseAddress(owner)`.
2. **Inline `AccountDatum` (Constructor 0, integer units in lovelace and UTC ms):**
   `[version=1, seq, reserve, ceiling (None|Some), spent, enabled (0|1), delegate (None|Some), cap, merchant (None|Some), expiryMs]`
   - Available account lovelace `V = principal P + reserve R` (`R > 0`, `P >= 0`).
3. **Spend Transitions (all continuing transitions preserve marker `5750`, increment `seq` by 1, and forbid other script inputs):**
   - `Fund(deltaPrincipal, deltaReserve)` (`0`): owner signs; increases `V` and optionally `R`; keeps `ceiling` and `spent` untouched.
   - `Set(limit, delegate, cap, merchant, expiryMs)` (`1`): owner signs; sets initial `ceiling = limit`, or lowers `ceiling <= prevCeiling` while enforcing `ceiling >= spent`, `0 < cap <= limit`, distinct `owner != delegate != merchant`, and future `expiryMs`.
   - `Pay(amount)` (`2`): active `delegate` signs; requires `enabled == 1`, `0 < amount <= cap`, `spent + amount <= ceiling`, `amount <= P`, valid finite slot interval strictly before `expiryMs`; outputs exact `amount` to `merchant` and returns `V' = V - amount`, `spent' = spent + amount`, `R' = R`. Fees and collateral come from the separate external delegate fee pool (`<= 10 ADA`), never from vault principal.
   - `Revoke` (`3`): owner signs; sets `enabled = 0`, clears active delegate/merchant/cap/expiry while preserving historical `ceiling` and `spent`.
   - `Withdraw(amount)` (`4`): owner signs; reduces principal by `0 < amount <= P` to `enterpriseAddress(owner)`, keeping `reserve`, `ceiling`, and `spent`.
   - `Close` (`5`): owner signs at any time (even expired, revoked, or low principal); burns `-1` marker via `Destroy` and pays full `V = P + R` to `enterpriseAddress(owner)`.

### Security and Accounting Invariants (`WP-01..WP-16`)

| ID | Property | Enforcement Layer | Primary Verification |
|---|---|---|---|
| `WP-01` | Only intended owner can administer and recover | Validator (`required_signer`, payout address, `seed`) | `verification/E01/E01-T02.test.mjs` |
| `WP-02` | Delegate restricted strictly to `Pay` within active mandate | Validator + isolated signer | `verification/E01/E01-T02.test.mjs`, `G5`, `G6` |
| `WP-03` | Cumulative delegate spend never exceeds fixed lifetime ceiling | Validator (`spent + a <= ceiling`) | `verification/E01/E01-T02.test.mjs`, `G6` |
| `WP-04` | Single purchase bounded by per-payment `cap` | Validator + gateway preview | `verification/E01/E01-T02.test.mjs`, `G6` |
| `WP-05` | Exact permitted asset (`lovelace`) and merchant output address | Validator + Commerce + `E07-Q` fake-output checks | `verification/E01/E01-T02.test.mjs`, `E07-Q.test.mjs` |
| `WP-06` | Delegate cannot grant, raise, or reset its own authority | Validator (`Set` requires `owner`, `ceiling` non-increasing) | `verification/E01/E01-T02.test.mjs` |
| `WP-07` | Expiration and confirmed revocation block payments | Validator finite validity interval + `enabled == 1` | `verification/E01/E01-T02.test.mjs`, `E02-T03.test.mjs` |
| `WP-08` | Owner recovery succeeds without delegate or gateway | Standalone `startRecovery` + Aiken `Close`/`Destroy` | `E02-T03.test.mjs`, `E06-T02-gateway.test.mjs`, `E07-Q.test.mjs` |
| `WP-09` | Independent accounts have isolated identities (`seed` -> script hash `H`) | Parameterized validator + distinct `5750` policy | `E01-T01/T02`, `E02-T03`, `E06-T02-gateway.test.mjs` |
| `WP-10` | Exact ADA conservation across every transition | Validator input/output value accounting | `E01-T02.test.mjs`, `E02-T03.test.mjs` |
| `WP-11` | Fee, collateral, and reserve strictly separated from purchase cap | Validator (`R` floor) + signer fee/collateral bounds | `E02-T03.test.mjs`, `E07-Q.test.mjs`, `G5` |
| `WP-12` | Duplicate keys & ambiguous submit outcomes never double-pay | Gateway SQLite idempotency + `reconciliation_required` fence | `E04-T01/T02.test.mjs`, `G5`, `G6` |
| `WP-13` | Concurrent spend requests cannot exceed ledger authority | Gateway single-in-flight lock (`BUSY`) + UTxO input uniqueness | `E04-T02/T03.test.mjs`, `E07-Q.test.mjs` |
| `WP-14` | Off-chain policy complements but never replaces ledger enforcement | Direct validator rejection of tampered drafts (`SIGN_DENIED` / script fail) | `E01-T03.test.mjs`, `E02-T02.test.mjs`, `E07-Q.test.mjs` |
| `WP-15` | Secrets isolated from agents, web bundles, telemetry, and git | POSIX OS boundaries (`0600`/`0700`), `env -i`, `gitleaks`, redacted logs | `E05-T02.test.mjs`, `E07-Q.test.mjs`, `E07-T03.test.mjs` |
| `WP-16` | Payment confirmation and service delivery tracked independently | Gateway/Commerce decoupled FSM (`disputed` rollback preservation) | `E04-T02/T03.test.mjs`, `E07-T02.test.mjs` |

---

## 3. Repository Architecture & Modules

```text
warppact/
├── on-chain/                   # Aiken v1.1.24 Plutus V3 validators (V1 account + V2 core/guard/governance/payroll/rewards)
├── blueprint/                  # V1 blueprint (warppact-v1.json) + V2 registry (blueprint/v2/registry.json)
├── shared/                     # @warppact/v1 and @warppact/contracts-v2 schemas, integer codecs, ports & fixtures
├── off-chain/
│   ├── engine/                 # @warppact/engine V1 + V2 builders, Blockfrost/Koios/Kupo failover, delegate signer & recovery
│   ├── commerce/               # @warppact/commerce x402 profiles, direct-ADA fallback & reference merchant CLI
│   ├── gateway/                # @warppact/gateway SQLite WAL outbox, 4-vault FIFO router, reconciler & CLI
│   ├── org/                    # @warppact/org SQLite/RLS org RBAC API service & Postgres schema definitions
│   ├── sdk/                    # @warppact/sdk (plus @warppact/sdk/v2) client, CLI & stdio/remote MCP server
│   └── web/                    # @warppact/web V1 + 16-route V2 owner console (CIP-30 multiwallet, strict CSP)
├── site/v2/                    # Static V2 product landing, pricing, replay demo (connect-src 'none') & quickstart
├── deploy/v2/                  # Digest-pinned 7-service Docker Compose stack, .env.example & default merchant catalog
├── devnet/                     # Local Yaci DevKit 0.12.0 ephemeral/dev runner
├── release/                    # V1 operator CLI (frontend.mjs), manifest-v1.json, acceptance record & V2 release templates
├── tools/                      # V1 ownership checks + V2 gate runner & blueprint/schema verification (tools/v2/check.mjs)
├── planning/                   # WP-PLAN-R2 (V1) and planning/v2/ (V2 specs, execution & L3 host evidence)
└── verification/               # E01..E07 (V1) and verification/v2/ test artifacts
```

Detailed per-component docs:
- Protocol & Invariants: [`planning/04-FINANCIAL-PROTOCOL.md`](planning/04-FINANCIAL-PROTOCOL.md), [`planning/05-INTERFACES.md`](planning/05-INTERFACES.md), [`planning/06-SECURITY-AND-INVARIANTS.md`](planning/06-SECURITY-AND-INVARIANTS.md)
- Packages: [`shared/v1/README.md`](shared/v1/README.md), [`off-chain/engine/README.md`](off-chain/engine/README.md), [`off-chain/commerce/README.md`](off-chain/commerce/README.md), [`off-chain/gateway/README.md`](off-chain/gateway/README.md), [`off-chain/sdk/README.md`](off-chain/sdk/README.md), [`off-chain/web/README.md`](off-chain/web/README.md)
- Devnet & System Harness: [`devnet/README.md`](devnet/README.md), [`verification/system/README.md`](verification/system/README.md)

---

## 4. Quick Start, Verification and CI0

### Pinned Toolchain Prerequisites

- `Node.js` `v22.22.0` (`npm` `10.9.4`)
- `Aiken` **`v1.1.24`** (`aiken v1.1.24+bacbeb3`) on `PATH` - required for validator builds/tests and for `@warppact/engine` script reconstruction (`just deploy-preprod`, `just recover-owner`); do **not** substitute Mesh `applyParamsToScript`, which diverges from G1 blueprint hashes.
- `just` `1.46.0`
- `Yaci DevKit` `0.12.0` (for strict local devnet tests on Linux x64 / macOS arm64; keep ports `8080` and `10000` free and avoid two simultaneous devnet instances)
- `gitleaks` `8.24.3`

### Build and Verify (Reproducible Local & Clean-Clone Commands)

```bash
npm ci --ignore-scripts                   # Install pinned workspace deps without lifecycle scripts
just build                                # Build Aiken blueprint, V1 foundation and all off-chain packages
just test-on-chain                        # Run 193 Aiken unit + property validator tests
just test-foundation                      # Run V1 contract conformance, ownership, import boundaries, artifact hashes
just test-off-chain                       # Run Vitest + workspace node:test suites
just verify-fast                          # Full fast tier across all E01..E07 suites
just verify-strict                        # Consecutive `just build` + `CARDANO_INIT_REQUIRE_DEVNET=1 just test` (Yaci DevKit)
sh release/fresh-clone-verify.sh          # Replay the current checkout's HEAD in a fresh clone
```

Set `WP_TARGET_SHA` to the full commit SHA to verify a specific release candidate.

```bash
sh release/fresh-clone-verify.sh https://github.com/Zerovant-Labs/warppact.git "${WP_TARGET_SHA:?Set the full candidate SHA}"
```

Targeted verification suites:
- Multiwallet UI, multi-vault ownership & demo SDK agent E2E (`POSIX` for gateway SQLite, plus Playwright Chromium):
  `node --test verification/E06/E06-T01.test.mjs verification/E06/E06-T02.test.mjs verification/E06/E06-T02-gateway.test.mjs verification/E06/E06-T03.test.mjs`
- System verification, deployment preflight & release checks:
  `node --test verification/E07/E07-Q.test.mjs verification/E07/E07-T01.test.mjs verification/E07/E07-T02.test.mjs verification/E07/E07-D.test.mjs verification/E07/E07-T03.test.mjs verification/E07/E07-R.test.mjs`

After syncing `origin/develop` when `package-lock.json` or `package.json` changes, run `npm ci` (or `npm ci --ignore-scripts`) at the repository root before component recipes. GitHub branch protection on `develop` and `main` requires the single aggregate CI check `ci-required`. CI runs via [`.github/workflows/verify.yml`](.github/workflows/verify.yml) under the D11 tiered verification policy in [`planning/10-TEST-AND-ACCEPTANCE.md`](planning/10-TEST-AND-ACCEPTANCE.md).

> **V2 Integration Note:** While V2 work stabilizes on `v2/integration`, `just test-foundation`, `tools/ownership/check.mjs`, and `.github/workflows/verify.yml` remain scoped to the frozen V1 inventory until the final `M14B` V2 inventory/CI alignment before merging `v2/integration -> develop -> main`. Run `npm run build:v2` and `node tools/v2/check.mjs <gate>` to verify V2 tracks directly.

### Live Operator & Preprod Startup

```bash
just frontend                             # Fail-closed console launcher (requires running owner/gateway service, or pass --with-owner + WP_PAIRING_FILE)
just recover-owner                        # Standalone loopback owner service: fresh CIP-30 Create (WP_OWNER_KEY_HASH) or recovery (WP_OWNER_DESCRIPTOR)
just deploy-preprod                       # Fail-closed Preprod reference & account deploy (requires WP_SMOKE_MODE=authorized, Aiken v1.1.24, BLOCKFROST_PROJECT_ID)
node release/frontend.mjs --deploy-preflight --json
```

All live operator commands fail closed when external credentials, mode-`0600` key files outside git, or `WP_SMOKE_MODE=authorized` are absent. Copy `.env.example` into a private mode-`0600` file outside git (`WP_OPERATOR_ENV`) and follow [`release/submission-checklist.md`](release/submission-checklist.md).

---

## 5. WarpPact V0.1 Release Status, Preprod Identities and Evidence

Full gate snapshots, `P0-01..P0-12` and `WP-01..WP-16` evaluations, clean-clone replay logs, and limitations live in [`release/README.md`](release/README.md), [`release/acceptance-record.md`](release/acceptance-record.md), and [`release/submission-checklist.md`](release/submission-checklist.md).

### Published Preprod Artifacts (`release/preprod/manifest-v1.json`)

- **Account ID:** `preprod:0a58a5167aa073ddc95e619a546a18ea98754eeeb115de63cb6ea8c3.5750`
- **Plutus V3 Script Address:** `addr_test1wq993fgk02s88hwftese54r2rr4fsa2wa6c3thnredh23sc68vqc3`
- **Marker Policy ID / Asset Name:** `0a58a5167aa073ddc95e619a546a18ea98754eeeb115de63cb6ea8c3` / `5750`
- **Reference Output (`PlutusV3`):** `a1b7dc91f159a82a0f181e454b9317ed2e4f51ed1a73e99b4ffd1642678e2580#0`
- **Creation Transaction (`depth >= 2`):** `cdc2593f8fc5ed8c9dc71cc0ad1db09b8c96ac32ad4c5f91d1fdabc163e40245` (slot `141343747`)

### Verified Live Preprod Transactions (Direct ADA Fallback)

- **`G4` (`E03-P` / `PR #67`):** Direct ADA payment confirmed and resource delivered (authorized fallback; not x402). x402 commerce is incomplete (`P0-07`). Tx `fab232421f6713d7a461dfa2831dd7798cc49c69800d90e1406915978ba86739` (`2000000` lovelace -> `addr_test1vpdxugvjyzy20mlg5tegcv4afj47ht5esyaehuwm4nfaq5q4n47xz`; `deliverDirect` `delivered=true`, depth `173`, `resourceHash` `b23db44991c8e29a4972bb5fa2565de57ac144df4d8334e08a5ed783bdab6c59`). Hosted x402 `/verify` rejected candidate `c45adba3e965ae5e4db6923118744d175b6d770c41b9e99efdd00c8c8998c747` (`invalid_exact_cardano_payload_phase1_invalid`).
- **`G5` (`E04-T03`, ledger `G5-ACCEPTANCE`):** Gateway-routed direct ADA Pay (`2000000` lovelace), tx `fc7c75478d0d282c1c12bc3692a7d0c83e659bc39f3c901cd2085ea6fca27314` (block `5521080`, Koios depth `7`, fee `494061` from separate delegate fee input; ambiguous outcome resolved without resubmit; gateway restart + idempotent replay kept single tx).
- **`G6` (`E05-T03`, ledger `G6-ACCEPTANCE`):** Real stdio MCP + SDK Pay (`2000000` lovelace), tx `b7983b098be67eae61993e767c9738e424908013410251d48e5b09ed18731ec6` (block `5521200`, Koios depth `4`, matching receipt resource hash; remaining authority `2000000` of `10000000` ceiling).
- **`G7` (`E06-T03`, ledger `G7-ACCEPTANCE`):** Read-only live Preprod console verification passed (pairing + activity `Confirmed`/`Delivered` card for `G6`); live receipt display, revoke and recovery `NOT_RUN` (`P0-09` `PARTIAL`). `WP-13` and `WP-16` retain in-process and Yaci devnet scope only.

---

## 6. Upstream Components and Licenses

The repository root provides [`LICENSE`](LICENSE) (`Apache-2.0`) and all workspace `package.json` manifests (root, `shared/v1`, `shared/v2`, `off-chain`, and all `off-chain/*` packages), along with `on-chain/aiken.toml`, declare `Apache-2.0`. The entries below describe the pinned upstream components.

- Scaffold origin: [`cardano-init`](https://github.com/input-output-hk/cardano-init) `0.6.1` (`d2f47310b528a7e3818a5527cd1198009b8ad359`, initial `G0` commit `17559462a85b7fcbdba5f9c8489b6e06626edd64`, `Apache-2.0`).
- On-chain (`on-chain/aiken.toml` / `on-chain/aiken.lock`): `warppact/on-chain` (`Apache-2.0`), `input-output-hk/contracts-library-aiken` `0.2.0` (`Apache-2.0`), `aiken-lang/stdlib` `v4.0.0` (`Apache-2.0`). See [on-chain third-party notices](on-chain/THIRD-PARTY-NOTICES.md).
- Off-chain (`package-lock.json`): `@contracts-library/meshjs` `0.2.0` (`Apache-2.0`), `@meshsdk/*` `2.0.1` (`Apache-2.0`), `@x402/core` & `@x402/cardano` `2.26.0` (`Apache-2.0`), `@harmoniclabs/cbor` `1.6.0` (`Apache-2.0`), `@modelcontextprotocol/sdk` `1.26.0` (`MIT`), `blakejs` `1.2.1` (`MIT`), `dotenv` `16.6.1` (`BSD-2-Clause`), `typescript` `5.9.3` (`Apache-2.0`), `esbuild` `0.27.3` (`MIT`), `playwright` `1.58.2` (`Apache-2.0`), `vitest` `2.1.9` (`MIT`).
