# WarpPact V2 Operator Validation & Cost Report (OP-01..OP-05)

**Report State:** `EXTERNAL_INTERVIEWS_NOT_RUN` (`0` external operator interviews conducted, `0` paid pilot commitments, `No Current Traction Claimed`)  
**Canonical Criteria:** [`planning/v2/18-BUSINESS-MODEL.md`](../../planning/v2/18-BUSINESS-MODEL.md), [`site/v2/plans.html`](../../site/v2/plans.html), [`site/v2/costs-and-demand.html`](../../site/v2/costs-and-demand.html)

---

## 1. Honest Validation Verdict

External customer discovery (`OP-01..OP-05`) is **NOT_RUN**. Per `planning/v2/18-BUSINESS-MODEL.md`, commercial pricing remains an **unvalidated hypothesis** until all three conditions are met:

1. Five external operator interviews completed with recorded willingness-to-pay and objections (`0 / 5` completed).
2. At least two paid pilot commitments secured (`0 / 2` secured).
3. Positive measured gross margin demonstrated against real metered infrastructure costs (`MODEL_ONLY`, unmeasured in live production).

No external operator quotes, customer commitments, or revenue traction are claimed for WarpPact V2.

---

## 2. Five-Slot Operator Discovery Protocol (`OP-01..OP-05`)

The discovery protocol defined in `site/v2/costs-and-demand.html` and `site/v2/assets/cost-demand-template.json` tracks five target operator slots across custody, treasury, and commerce teams:

| Operator ID | Target Profile (Protocol Slot) | Status | Willingness Tier | Objections Recorded | Paid Pilot Commitment |
|---|---|---|---|---|---|
| `OP-01` | Solo AI agent developer running self-hosted MCP/SDK | `NOT_RUN` | Unrecorded | Not run | `No` |
| `OP-02` | Small Cardano builder team managing shared Preprod API budgets | `NOT_RUN` | Unrecorded | Not run | `No` |
| `OP-03` | DAO or multi-owner treasury operator needing RBAC + CSV/JSON exports | `NOT_RUN` | Unrecorded | Not run | `No` |
| `OP-04` | Multi-department organization using payroll locks and child allocations | `NOT_RUN` | Unrecorded | Not run | `No` |
| `OP-05` | High-volume x402 / merchant settlement operator needing isolated signers | `NOT_RUN` | Unrecorded | Not run | `No` |

Planned interview rubric per slot:
1. Custody tolerance: whether CIP-30 owner signing + gateway-off `Close` recovery resolves smart-account adoption concerns.
2. Capital lockup reaction: reaction to `8 ADA` vault reserve (`3 ADA` payroll reserve) and one-time script reference UTxO min-ADA deposits.
3. Self-hosted parity vs managed operations: whether `Self-Hosted Free` (`$0/mo`) vs managed hosting tiers (`$29`, `$79`, `$299`) aligns with internal ops capacity.
4. Fee model preference: flat monthly hosting fee vs opt-in on-chain `Settings.fee` basis points (`0..100` bps, default `0`).
5. Provider resilience: reaction to Blockfrost Preprod `30 December 2026` sunset and Koios / Ogmios+Kupo failover requirements.

---

## 3. Pricing Hypothesis & Cost Formula Breakdown

Monthly USD tier prices are **initial hypotheses only** (`No Current Traction Claimed`). Every safety invariant (`INV-01..INV-17`), CIP-30 owner flow, and gateway-off recovery path (`WP-08`) is included in `Self-Hosted Free` without paywalling security.

| Tier | Monthly Hypothesis | Target Scope | Primary Differentiator | Safety & Recovery Parity |
|---|---|---|---|---|
| `Self-Hosted Free` | `$0/mo` | Single operator / open source | Local Docker Compose, SQLite WAL, stdio MCP, SDK, 16 console routes | Full (`INV-01..17` + `WP-08`) |
| `Team` | `$29/mo` | Single team | Managed API/observer, Preprod readiness monitoring, remote OAuth PKCE `/v2/mcp` | Full (`INV-01..17` + `WP-08`) |
| `Organization` | `$79/mo` | Shared treasury & finance | Shared multisig approvals, 7-role RBAC, CSV/JSON audit exports, merchant rules | Full (`INV-01..17` + `WP-08`) |
| `Multi-Dept` | `$299/mo` | Multi-department orgs | Child vault allocations, payroll vesting locks, campaign pools, isolated queues | Full (`INV-01..17` + `WP-08`) |
| `Dedicated` | `Custom` | Single-tenant / regulated | Isolated signer infrastructure, custom retention & SLA | Full (`INV-01..17` + `WP-08`) |

- **Opt-in settlement fee (`Settings.fee`):** `0` to `100` bps (default `0`), activated only via explicit owner consent on chain (`f = floor(q * bps / 10000)`). Separate from monthly hosting hypotheses.
- **Per-tenant USD infrastructure cost formula:**  
  `Per tenant cost = (metered provider requests * unit rate) + indexed storage + (signer hours * rate) + compute + (support minutes * rate) + allocated fixed infrastructure`
- **Strict unit separation rule:** All Cardano ledger amounts (principal, reserves, L1 fees, collateral) are recorded in integer `lovelace` / `ADA` without implied USD FX conversion.

---

## 4. Real Preprod Ledger Cost Parameters Observed (`VERIFIED_PREPROD`)

Unlike the synthetic placeholders in `site/v2/assets/cost-demand-template.json`, the following integer ledger costs were directly observed during live Cardano Preprod execution (`release/v2/preprod-evidence-v2.json`, gateway settlement preview at commit `914b275`, and `origin/ops/v2-l3-host` commit `bcd9158`):

| Operation / Parameter | Ledger Value (Lovelace) | ADA Equivalent | Source & Scope |
|---|---|---|---|
| Smart-account vault (`v2/core`) exact reserve | `8,000,000` lovelace | `8.000000 ADA` | Lead Preprod run (`914b275`); refundable to owner on `Close` |
| Payroll vesting lock (`v2/payroll`) exact reserve | `3,000,000` lovelace | `3.000000 ADA` | Lead Preprod run (`914b275`, `f99e8158...`); refundable on final burn/close |
| Live gateway `Pay` (`2 tADA`) L1 network fee | `557,552` lovelace | `0.557552 ADA` | Lead Preprod gateway preview & settlement (`af465f2b...`); paid by isolated delegate pool |
| Live gateway `Pay` (`2 tADA`) collateral input | `836,328` lovelace | `0.836328 ADA` | `150%` of `557,552` lovelace fee; supplied by isolated delegate pool |
| `v2/guard` reference publication min-ADA deposit | `32,156,910` lovelace | `32.156910 ADA` | Partner Preprod run (`bcd9158`, `68b85635...#0`), depth `3` |
| `v2/guard` reference publication L1 network fee | `485,293` lovelace | `0.485293 ADA` | Partner Preprod run (`bcd9158`, `68b85635...`) |
| `v2/guard` stake registration deposit | `2,000,000` lovelace | `2.000000 ADA` | Partner Preprod run (`bcd9158`, `fadbed5d...`), depth `3` (one-time per network) |
| `v2/guard` stake registration L1 network fee | `165,765` lovelace | `0.165765 ADA` | Partner Preprod run (`bcd9158`, `fadbed5d...`) |
| Parameterized `v2/core` publication min-ADA deposit | `67,723,030` lovelace | `67.723030 ADA` | Partner Preprod run (`bcd9158`, `30b761e7...#0`, `15,750` B signed tx), depth `4` |
| Parameterized `v2/core` publication L1 network fee | `848,381` lovelace | `0.848381 ADA` | Partner Preprod run (`bcd9158`, `30b761e7...`) |

---

## 5. Internal Engineering Walkthrough Notes (`INTERNAL_TEAM_WALKTHROUGH`)

The notes below reflect **internal engineering observations** gathered while running the V2 Preprod deployment and gateway lifecycle (`INTERNAL_TEAM_WALKTHROUGH_ONLY`; never treat as external user validation):

1. **One-time network guard bootstrap:** First-time Preprod operators must publish `v2/guard` once, register its stake credential once (`fadbed5d...`), and handle `StakeKeyRegisteredDELEG` idempotently when reusing a shared network guard (`5b354a3a...`).
2. **Capital lockup visibility:** Reference script min-ADA deposits (`~32.16 ADA` for `v2/guard` and `~67.72 ADA` for parameterized `v2/core`) plus per-vault reserves (`8 ADA` vault, `3 ADA` payroll) materially affect operator onboarding liquidity even though those outputs remain recoverable or reusable across transitions.
3. **Provider quirks under real Preprod load:** Real Preprod testing surfaced Blockfrost Conway withdrawal `EvaluationResult` key formatting issues, Koios `tx_info`/`utxo_info` hydration differences, dotted vs compact native asset keys, and wall-clock drift vs latest block tip slot (`OutsideValidityIntervalUTxO`), all addressed in `914b275`.
4. **Delegate pool contention & dry-run hygiene:** Previews and failed pre-submit builds must immediately release reserved delegate UTxOs (`delegatePool.release` added in `914b275`) to prevent pool exhaustion during rapid agent retries.
5. **External x402 & USDM blockers:** Because `merchant-main.ts` reports `x402Available: false` without a configured facilitator URL and no verified Preprod USDM faucet exists in the workspace, commercial readiness for hosted x402 and stablecoin settlements remains unvalidated on live Preprod.
