Execution context: the approved WP-PLAN-R2 assignment governs implementation. Preserve the generated interface contract in [scaffold instructions](planning/sources/AGENTS-scaffold.md). LEAD-FOUNDATION runs only on foundation/f0; feature writers remain held until the lead accepts F0.

# AGENTS.md — WarpPact Master Planning Directive

**Document purpose:** Instructions for the principal planning agent, not an implementation assignment.
**Project:** Agent-native programmable Cardano wallet and financial authorization protocol.
**Organization:** Zerovant Labs.
**Final product name:** WarpPact, confirmed by the technical lead. Use WarpPact consistently for the wallet, protocol, documentation, UI, submission and developer-facing product identity. Use `warppact` for lowercase repository/package naming where appropriate; verify namespace availability before publishing. Do not reopen the naming decision or claim trademark, package or domain availability without verification.
**Release:** V0.1, Cardano DevX Hackathon, December 2026.
**Execution environment:** One public GitHub monorepo, three physical host machines, nominally seven specialized execution agents, one human technical lead.
**Plan directive revision:** WP-PLAN-R2 — parallel execution and Git integration control.
**Companion runbook:** Root `SETUP.md` (provided baseline; finalize during this planning engagement).
**Planning objective:** Produce a complete, coherent, dependency-aware implementation plan in one planning engagement, with separately executable Markdown assignments and a definitive host/branch schedule.

## 0. Read this first: your role and non-negotiable outcome

You are the principal architect and planning agent. You are responsible for the entire planning pass: source research, architecture, product scope, financial semantics, interfaces, compatibility decisions, testing, delivery, integration and task decomposition. Do not merely write a high-level roadmap or ask downstream agents to invent their own architectures.

The human technical lead must be able to approve your completed planning bundle, establish the shared foundation once, distribute the specified execution documents across three machines and start implementation without requesting another comprehensive planning session. Make the bundle internally consistent, explicit and runnable. A planning document is not proof of implemented or tested behavior.

Read the supplied `SETUP.md` in full before planning. It is a baseline operational runbook, not a second competing architecture. Produce a finalized root `SETUP.md` alongside the rest of the planning bundle in this same session. The root runbook must tell the lead exactly which repository action to take next, which host and Markdown to launch, which tasks can start, what must be merged first, what must wait, and the exact tests and handoff evidence that unblock downstream tasks. All commands must match the inspected scaffold and chosen tools. If changing the baseline host mapping, branch names, gate names or workflow, update every referenced document atomically and explain why. Do not assume the starter runbook's proposed paths, timings or runtime configuration have been empirically validated.

- Inspect the actual repository, scaffold, available tools, repository status and local clock first. If there is no repository, record that fact and design against the verified official scaffold. Do not invent existing files, APIs, versions, commits or test results.
- Produce all required planning artifacts during this engagement. Research and reason before writing; perform a final cross-document consistency pass before returning.
- Do not write production application code, deploy validators, create credentials or perform financial transactions in planning mode. You may inspect sources, run harmless read-only checks and inspect an existing scaffold. Any experimental build or transaction probe belongs to the authorized execution phase, unless the lead separately authorizes it and the event rules permit it.
- Do not create a repository or push changes without the technical lead's authorization. Do not make the first commit this planning document: the official scaffold must be the first commit of the competition repository. Keep this directive outside the repository until that condition is satisfied.
- Use official primary sources, checked against the actual chosen release or commit. Record the source URL, date checked, version/commit, claim supported and remaining uncertainty. Do not rely on AI-generated descriptions of package APIs.
- Make necessary decisions rather than leaving routine choices to execution agents. For facts requiring empirical validation, define an early, bounded go/no-go test with an owner, exact success condition, deadline and preapproved fallback. Mark these as conditional, never as solved.
- Do not guarantee zero errors. Reduce errors through explicit invariants, cross-document review, acceptance gates, and independent verification.
- The technical lead is the final authority for scope, architecture changes, root configuration and merge/release decisions. The planning agent is not a judge-facing reviewer or an autonomous offensive security agent.

## 1. Competition constraints and time budget

Use the current official rules as the authoritative source; the event landing page is secondary. Recheck them at planning time and record any changed requirements. As verified on 10 December 2026, the coding period is 10 Dec 12:00 UTC through 13 Dec 18:00 UTC (78 hours). In IST this is 10 Dec 17:30 through 13 Dec 23:30. The kickoff form closes 10 Dec 23:59 UTC (11 Dec 05:29 IST). Registration and kickoff form submission are distinct requirements; do not assume one replaces the other.

The official requirements include a new project and public repository created during the event, a cardano-init initial commit, substantive ContractsLibrary usage, successful `just build` and `just test` including local devnet end-to-end tests and team-authored validator tests, deployed Preprod validators, documented addresses/policy IDs, reproducible Preprod frontend startup, an example environment file and external provider-key configuration. The lead registers eligible human team members, submits the kickoff form and submits the exact final commit SHA before the deadline. The business phase follows coding; non-shortlisted teams upload a pitch PDF by 15 Dec 18:00 UTC under the stated exception for that upload. Confirm the latest organizer instructions for any presentation and AI-assisted development conditions. The public rules reviewed do not settle all AI-agent usage questions; do not claim permission without evidence.

Do not reuse pre-event project code, fabricate history or backdate commits. Disclose legitimate upstream/open-source components and their licenses. No attempts to influence reviewers through repository instructions; no attacks on external infrastructure. Only new project functionality is to be represented as our work.

Calculate remaining time from the actual clock at the end of planning. The hour targets below are elapsed event hours, not hours starting when a late planning session ends. If elapsed time has consumed a gate, compress or drop optional work, never shift the official deadline. Reserve the last 12 event hours for stabilization and submission. Plan for human availability, sleep, provider quotas and testnet confirmation delays; three hosts do not guarantee three times the throughput.

## 2. Exact product definition

Build WarpPact Wallet: a Cardano-native wallet product specifically for autonomous AI agents, with a human web wallet/control console and a headless financial engine accessible through a TypeScript SDK and MCP server. It is a programmable financial account protocol, not just an AI chatbot, wallet connector, generic treasury dashboard, x402 demo or traditional wallet with an LLM attached.

The distinction from a conventional wallet is that the owner funds an agent-specific script-controlled account and delegates narrow financial authority. The agent can independently pay for permitted services while the ledger enforces the restrictions. Human owners retain administrative and recovery authority. The off-chain gateway is a usability and orchestration layer, not the ultimate source of financial authorization.

A CIP-30 compatible existing Cardano wallet may be used for the owner's initial authorization, funding, policy actions and recovery. That does not make WarpPact a wrapper around another wallet: agent funds and delegated authority belong to our smart-account protocol. The hackathon does not require implementing a mnemonic-based human wallet or browser extension. Do not misrepresent the owner wallet dependency or custody model.

### 2.1 Actors and responsibilities

| Actor | Role |
|---|---|
| Owner | Creates and funds a smart account, grants/revokes restricted authority, manages policy and recovers assets |
| Agent | Requests permitted financial operations through SDK/MCP, without unrestricted owner signing authority |
| Wallet engine | Reads ledger state and constructs, validates and submits supported operations |
| Agent gateway | Authenticates callers, scopes requests, records operations and coordinates permitted signing |
| Merchant | Supplies an x402-priced resource and provides service according to payment verification |
| Facilitator | Performs compatible x402 verification/settlement functions; not an owner or financial authority |
| Cardano ledger | Authoritative account ownership, policy state and settled funds |
| Database/indexer | Operational records, receipts, pending status, cache and reconciliation; not authoritative balances |

Clearly distinguish an AI model, its runtime identity, a scoped gateway credential, a delegate's signing capability, the owner key and the script-controlled account. An API credential by itself is not an on-chain authority.

### 2.2 Demonstration that defines success

A human connects an owner wallet on Preprod, creates and funds an account, grants a fixed total spending budget, specifies a per-payment cap, an approved merchant, the allowed asset and expiration. An independently running agent uses our MCP/SDK interface to request a priced HTTP resource. The wallet completes the permitted payment from the script-controlled account, the merchant verifies it and serves the resource, and the console displays the settled transaction, receipt and remaining authority. A disallowed request is rejected; the on-chain policy is independently tested rather than merely relying on UI or gateway rejection. The owner revokes delegated authority, observes confirmed status, and recovers the remaining funds through an owner-controlled path independent of the hosted gateway. Record real testnet evidence and clearly label all simulated or local-only steps.

Example values for planning: 100 ADA funded principal, 25 ADA lifetime delegated purchase authority, 5 ADA per-payment cap, separate operating funds. These are illustrative test inputs, not prescribed production values. All implementation amounts must use exact integer ledger units.

## 3. Scope contract: no feature creep

### P0 — mandatory release

| ID | Capability | Minimum outcome |
|---|---|---|
| P0-01 | Scaffold and library | Correct event repository origin and meaningful, version-pinned ContractsLibrary composition |
| P0-02 | Owner-controlled smart accounts | Create, fund, inspect, withdraw/recover; independently instantiated accounts |
| P0-03 | Restricted delegate | Explicit owner-granted authority, fixed total spending cap, per-payment cap, approved destination, asset, expiry |
| P0-04 | Policy lifecycle | Owner-controlled grant/change/revoke; confirmed revocation and expiry handling; no accidental reset of budget |
| P0-05 | Wallet engine | Exact values, transaction preview, valid construction, supported signing/submission, status and errors |
| P0-06 | Agent gateway | Scoped caller identity, authorization routing, idempotency, protected delegate signing and persistence |
| P0-07 | Commerce | Real Cardano Preprod x402 purchase from the smart account, subject to compatibility gate; documented merchant reference app |
| P0-08 | Developer integration | TypeScript SDK and minimal real MCP integration, no unrestricted signing or secret exposure |
| P0-09 | Web wallet | Human owner flows, agent account/policy controls, balances, activity, receipts, errors and recovery |
| P0-10 | Accounting | Ledger-confirmed balances and expenditure, pending/reconciled payment states, exact receipt attribution |
| P0-11 | Verification | Validator, unit, integration, devnet E2E, Preprod smoke and UI tests; reproducible setup |
| P0-12 | Delivery | Documented deployment, configuration, licenses, limitations, evidence, final SHA and event compliance |

ADA is the baseline payment asset candidate; verify actual x402 scheme and facilitator support before freezing the demo asset. If a supported native test asset is necessary, select it at the compatibility gate and explicitly account for ADA fees, collateral and minimum-output value. Do not promise a live USDM testnet integration without verified availability. Asset identity must be exact, not ticker-based. The system must support separately instantiated accounts; a polished multi-agent dashboard is optional, not a requirement for the first valid account.

### P1 — isolated stretch packages, only after P0 gates pass

- Multi-wallet management UX and a second independent funded account demonstration.
- Verified native-asset/stablecoin payment support beyond the baseline asset.
- One-level funded subagent delegation, only if conservation and non-expansion of authority are fully specified and verified; otherwise defer.
- A second merchant example, transaction cost measurements, developer CLI or Python SDK (choose only if capacity remains).
- Additional visual polish and optional landing-page animation, never at the expense of wallet correctness.

Keep P1 task plans separate from P0. Do not put optional features on the critical path. Each optional package must have an activation gate, owner, no-go condition and removal strategy; a stub must not appear as working functionality.

### P2 — explicitly out of implementation scope

Chrome extension, mobile wallet, full standalone human key-management wallet, recurring budgets, general arbitrary signing, swaps, lending, yield, unsecured credit, Hydra, payment channels, metered commercial sessions, Masumi escrow, AP2 certification, cross-chain transfers, hierarchical multi-level authority, production custody service, external audit and mainnet launch. Document them briefly in a future roadmap only. No mainnet transactions, audited/security-guarantee claims or fictitious integrations. Do not add unrelated AI features.

## 4. Architecture to plan and reconcile with verified tooling

Use the actual cardano-init structure as the starting point. Keep its generated build/test/devnet workflow working. Do not replace it with a new unrelated scaffold. Prefer a TypeScript monorepo for off-chain components and Aiken for validators, with the scaffold-supported MeshJS and ContractsLibrary packages. Verify version compatibility; never blindly select latest versions. Choose a single runtime/package manager, lockfile strategy, shared schema source, provider adapter, persistence implementation and minimal supported MCP transport. For P0, favor a local/self-hostable gateway and local MCP transport if that removes remote-service complexity. If remote MCP is chosen, specify the applicable authorization requirements and test them. Use a supported Preprod provider and per-host local devnet configurations. Use a lightweight database (PostgreSQL if justified by concurrent reconciliation; an embedded database if sufficient for the chosen single-instance topology) and document the tradeoff. Do not introduce distributed infrastructure for its own sake.

Conceptual boundaries:

```text
Human owner -> Web console / owner wallet connector
AI agent    -> MCP server / TypeScript SDK
                    |
             Scoped agent gateway
                    |
             Wallet engine + policy state queries
                    |
             Smart-account protocol (Aiken + ContractsLibrary)
                    |
                  Cardano

Wallet engine <-> x402 client / facilitator / merchant
Gateway       <-> payment operation store / reconciliation
Web console   <-> SDK / gateway / ledger-derived read models
```

The diagram expresses logical responsibilities, not a mandate for separate network services. Prefer libraries in one process where practical. The planner must produce an exact deployment diagram, dependency direction, ownership map, request lifecycle and integration contracts. Resolve whether owner operations use the browser wallet directly, through a transaction builder, or another verified path; never route owner secrets to the gateway. Define the backend-independent recovery workflow and its prerequisites. No unrestricted transaction signing interface is exposed to agent callers.

### 4.1 On-chain financial specification

Produce a precise state machine for account creation, top-up, delegate grant, authorized expenditure, policy change, revoke/expiry, owner withdrawal and closure/recovery. Specify exact state fields, account identity and authenticity, datum and action schema, state transition ownership, authorization conditions, value conservation, continuation/termination rules, allowed assets/destinations, budget epochs if any, and ledger time semantics. Reference the official Aiken/ledger and ContractsLibrary versions. Keep state bounded. Specify handling of UTxO contention, indexing delays, protocol fees, minimum ADA and collateral without confusing these with available purchase authority. No global mutable account UTxO or global mutable treasury is required for unrelated agents.

Use fixed lifetime purchase budgets for P0. The planner must choose and document a single accounting model: funded assets, administrative changes, settled purchase amounts, remaining delegated authority, pending reservations (off-chain only unless explicitly designed otherwise), transaction costs, collateral exposure and recoverable minimum-output values. Pending operations do not fabricate a ledger balance. Re-funding does not silently reset a lifetime budget. Changes to policy must not accidentally restore spent authority. If an explicitly owner-authorized replacement mandate is supported, define its relationship to the old mandate and confirmation semantics. Use integer arithmetic and exact units; no floating-point financial state. Specify whether fees are within the commercial budget or separately bounded; prevent an unbounded operational cost exposure. Distinguish owner recovery from an agent payment.

### 4.2 Required defensive properties

Produce a requirement-to-test matrix for at least the following. Use only authorized local devnet/testnet accounts, not third-party systems. The objective is defensive validation of our own protocol, not offensive exploitation or external testing.

| ID | Property |
|---|---|
| WP-01 | Only the intended owner can administer and recover the account |
| WP-02 | Delegate financial authority cannot exceed its grant |
| WP-03 | Total settled delegated expenditure remains within its fixed authorized budget |
| WP-04 | Individual purchase amount remains within the per-payment cap |
| WP-05 | Exact permitted asset and destination are enforced |
| WP-06 | Delegate cannot enlarge or replace its own authority |
| WP-07 | Expiration and confirmed revocation are respected |
| WP-08 | Owner recovery does not require cooperation from the delegate or hosted gateway |
| WP-09 | Independent accounts do not share accidental spending authority |
| WP-10 | State transitions preserve correct financial accounting |
| WP-11 | Fee, collateral and reserve exposure is explicitly bounded and accounted for |
| WP-12 | Duplicate requests and ambiguous submission outcomes do not cause duplicate commercial payments |
| WP-13 | Concurrent requests cannot exceed ledger-granted authority |
| WP-14 | Off-chain policy checks complement but never replace ledger restrictions |
| WP-15 | Secrets are isolated from agent-facing interfaces, repository, telemetry and responses |
| WP-16 | Payment and service-delivery status remain distinct; confirmations and rollbacks are handled |

Define what is enforceable by the validator, what is enforced by trusted off-chain infrastructure, and what remains an operational assumption. Do not describe untested invariants as proven. A compromised agent may spend its legitimately permitted budget; a compromised owner key is outside ordinary delegate restrictions. A pending revocation cannot be advertised as already effective. State clearly what happens if owner keys are lost; do not invent recovery guarantees.

### 4.3 x402 commercial protocol

Verify the exact Cardano scheme, network identifiers, supported asset semantics, payment-required response, proof/payload formats, signing/witness expectations, verification/settlement behavior and submission mode. Pin compatible client and facilitator versions. Paying a script recipient is not evidence that script-funded payer transactions are compatible. Review the official facilitator implementation and documents, not only examples using standard key-controlled wallets. Record the earliest Preprod compatibility test and its pass/fail criteria.

Preferred path: an official-compatible facilitator and client integration using the WarpPact restricted smart account as payer. If hosted infrastructure is incompatible, evaluate a reproducible self-hosted supported facilitator/adapter with equivalent documented verification requirements. Do not weaken ledger policies or substitute an unrestricted payer wallet to make a demo appear successful. If compatibility cannot be demonstrated within the gate, ship direct authorized Cardano payments as an explicitly incomplete commerce fallback, preserve the honest x402 integration status and flag the missing P0 feature. Do not claim x402 compliance for an unverified custom payment flow.

Plan a deterministic reference merchant with a useful paid resource, network/asset/recipient/amount checks, stable request identity and confirmation-aware delivery. The agent requests a resource; the wallet validates the price against granted financial authority; the compatible facilitator verifies and settles; the merchant delivers on its chosen verification/confirmation policy. Blockchain payment alone does not prove service quality or delivery. Do not expose signing keys to merchants, facilitators or the LLM.

### 4.4 Wallet engine, gateway and SDK boundaries

The wallet engine is chain-facing and transport-independent. It owns state decoding, transaction construction, operation preview, chain submission/status and canonical transaction/receipt representations. Keep key custody/signing authority behind a narrow interface; decide precisely which component controls delegate signing and how the owner authorizes operations. The gateway owns scoped caller authentication, request routing, durable operation state, concurrency coordination and reconciliation. It must call the wallet engine rather than duplicate ledger or transaction logic. The SDK owns typed client interfaces, error handling and transport wrappers; MCP exposes narrowly scoped wallet actions using that SDK/gateway, not its own financial implementation. The merchant integration owns x402 protocol translation, not the general wallet policy model. Define one owner per interface implementation, one source of shared types and schema versioning, and exact transport and serialization rules.

Minimum agent-facing operations: read balance and remaining authority, read permitted actions, preview a payment, request a permitted payment or x402 purchase, get operation status and retrieve receipt. A budget/approval request may be a non-financial notification if supported; it must not self-grant authority. Do not expose seed export, unrestricted signing, arbitrary transaction submission or owner administration through the agent-facing API. Separate human administration and delegated capabilities. Authentication and authorization are not interchangeable.

Plan a durable payment lifecycle: requested, validated, authorized/constructed, submitted, pending, confirmed, rejected/failed where conclusive, and reconciliation-required where ambiguous. Define stable operation IDs, idempotency scope, duplicate request handling, retry eligibility, transaction identity, recovery after process restart, indexing/rollback behavior, and receipt semantics. No retry should silently spend again when submission outcome is unknown. Define consistent error codes across engine, gateway, SDK, MCP and UI.

### 4.5 Human wallet interface

The product is a web wallet plus headless engine. Design a responsive, accessible wallet experience with an understated professional visual identity, neutral dark/light surfaces and restrained violet accent, not a generic AI dashboard. Use the actual repo/toolchain. No heavy animation on transaction screens; respect reduced motion. Design first for usable financial interactions, exact amounts, Preprod indicators, safety messages, loading/empty/error states and confirmed vs pending state.

Required experiences: product entry, owner connection, account creation/funding, balance and asset display, receive/deposit information with correct network, authorized send/payment preview, account details, delegate/policy management, confirmed revocation, owner recovery, activity/receipts, minimal developer connection instructions. Consolidate these into a small number of routes or dialogs rather than spending the hackathon on many decorative pages. The planner must specify exact route names, forms, data contracts, state handling, accessibility and tests. Any design fixtures are test-only and cannot appear as live financial state in the submitted workflow.

## 5. Mandatory source research before design freeze

Inspect official docs and relevant source code, verify availability and pin selected versions/commits. Use this source set as a starting point, not a substitute for research:

| Topic | Primary source |
|---|---|
| Event rules | https://alwaystrue.io/terms-hackathon |
| Event brief and schedule | https://alwaystrue.io/hackathon |
| Cardano scaffold | https://github.com/input-output-hk/cardano-init |
| Reusable validators and builders | https://github.com/input-output-hk/contracts-library |
| Developer portal and ledger concepts | https://developers.cardano.org/ |
| Aiken | https://aiken-lang.org/ |
| MeshJS | https://meshjs.dev/ |
| CIP-30 owner wallet connector | https://cips.cardano.org/cip/CIP-30 |
| Agentic commerce | https://developers.cardano.org/x402/ |
| x402 standard | https://github.com/x402-foundation/x402 |
| Cardano facilitator | https://github.com/cardano-foundation/cardano-x402-facilitator |
| Facilitator verification notes | https://github.com/cardano-foundation/cardano-x402-facilitator/blob/main/docs/verification.md |
| MCP protocol | https://modelcontextprotocol.io/specification/latest |
| Git worktree | https://git-scm.com/docs/git-worktree |
| GitHub protected branches | https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches |

The planner must identify exact usable ContractsLibrary primitives, dependencies, parameters, licenses, integration locations and upstream test coverage. Do not invent module names or claim an upstream audit. Record whether library reuse is deployed, composed, imported or appropriately forked and why it is substantive. Verify the scaffold's generated layout, task runner, Aiken version, SDK and local devnet. Research provider rate limits and testnet funding availability; distinguish access requirements from actual access. Verify Git commands and branch-protection behavior against current official docs. If source access is unavailable, record the blocker and choose a defensible conditional path, not fictional APIs.

## 6. Required output bundle (produce all in one planning pass)

Write actual files, not a promise to create them. Use `planning/` and `planning/execution/` as the proposed plan directory; adapt only if the existing repository demands it. Do not overwrite this master directive with an executor assignment. Include a concise execution entry point. The planning bundle may be generated outside the repository first; commit only after the valid scaffold origin and human approval.

```text
AGENTS.md
SETUP.md
planning/
  README.md
  01-SOURCE-VERIFICATION.md
  02-PRODUCT-SCOPE.md
  03-ARCHITECTURE.md
  04-FINANCIAL-PROTOCOL.md
  05-INTERFACES.md
  06-SECURITY-AND-INVARIANTS.md
  07-DEPENDENCIES-AND-OWNERSHIP.md
  08-HOST-EXECUTION-MATRIX.md
  09-INTEGRATION-AND-GIT.md
  10-TEST-AND-ACCEPTANCE.md
  11-BLOCKERS-AND-FALLBACKS.md
  12-DEPLOYMENT-AND-SUBMISSION.md
  13-IMPLEMENTATION-SCHEDULE.md
  14-DECISION-REGISTER.md
  15-PLAN-VALIDATION.md
  16-FUTURE-ROADMAP.md
  execution/
    E01-SMART-ACCOUNTS.md
    E02-WALLET-ENGINE.md
    E03-X402-COMMERCE.md
    E04-AGENT-GATEWAY.md
    E05-SDK-AND-MCP.md
    E06-WEB-WALLET.md
    E07-VERIFICATION-AND-RELEASE.md
  optional/
    README.md
    [one file per approved independent stretch package]
```

`SETUP.md` is the complete human/operator runbook, finalized from the supplied baseline. It must contain actual commands and gate-dependent execution order rather than only general Git recommendations. `planning/README.md` is the one-page operator entry point and links to the root runbook: exact plan revision, entry commands, required human inputs, current gate status, host assignments, branch names, file paths, parallel start set, blocked tasks, next integration action and scope restrictions.

The normative documents must cover the following, without duplicate competing specifications:

| File | Required content |
|---|---|
| 01 | Official sources, versions, evidence levels, unresolved compatibility and access |
| 02 | Product requirements, user journeys, P0/P1/P2, acceptance mapping |
| 03 | Components, trust boundaries, runtime/deployment topology, data flow |
| 04 | Canonical account schema and semantics, operation state machines, financial accounting |
| 05 | Exact interface contracts, data types, identifiers, serialization, errors, transport, fixtures |
| 06 | Trust model, secret handling, invariants, limitations, defensive validation |
| 07 | Task DAG, dependency labels, exact file ownership and shared-file change procedure |
| 08 | Definitive three-host map and ordered Markdown execution instructions for each host |
| 09 | Detailed Git/integration policy and evidence schema; links to the root `SETUP.md` for the operational command sequence |
| 10 | Requirements-to-tests mapping, test environments, pass criteria and evidence |
| 11 | Blocker registry, compatibility gates, bounded fallbacks, explicit consequences |
| 12 | Deployment config, provider keys, test funds, manifests, commands, deadline and submission checklist |
| 13 | Absolute and relative time schedule, critical path, resource assumptions, milestone gates |
| 14 | Architecture decisions with reasons, version pins and approved alternatives |
| 15 | Consistency review results, remaining decisions, plan status and freeze approval checklist |
| 16 | Deferred roadmap; no implication that deferred features are implemented |

Do not copy the same interface definitions into seven files with slight differences. Use references to a single authoritative definition, with sufficient assignment-local context for each executor. Cross-link documents using exact relative paths. No `TBD`, vague placeholders, or unspecified shared types for ordinary implementation decisions. Required human secrets or experimental observations may remain explicit external inputs; give them an owner, a deadline and an action if unavailable.

## 7. Work-package decomposition: maximize safe parallelism

Start with the seven executor assignments below. They are proposed ownership boundaries, not an assertion that all seven workflows are completely independent. The planner must inspect actual dependencies, refine decomposition and provide a final justified allocation. Keep seven nominal executor IDs unless the actual architecture strongly justifies a different count. If the count changes, regenerate the host matrix, execution files, task graph and merge schedule together.

An independently implementable feature or workflow must have its own Markdown execution plan, not be buried in an unrelated agent assignment. Independence means its implementation can proceed against frozen interfaces without waiting for another feature's implementation, not that its final integration can occur without dependencies. Use sub-files under `planning/execution/E##/` for genuinely independent work packages owned by an existing executor; if a separately runnable executor is needed, assign a new ID, branch, worktree and host explicitly. Avoid fragmenting every small function into a separate agent. Separate optional packages under `planning/optional/` even when their owner also has mandatory work. Do not create unowned tasks or multiple owners for the same file.

### E01 — Smart accounts and on-chain protocol

Own validators and on-chain specifications-to-code mapping, actual ContractsLibrary integration, datum/redeemer codecs as applicable, account lifecycle, ledger-enforced authorization and financial invariants, generated contract artifacts (define their single publisher), validator tests and local contract fixtures. Coordinate with E02 through frozen schemas and versioned artifacts. Do not implement web/gateway logic. Include independent owner recovery in the protocol.

### E02 — Wallet engine and Cardano transaction integration

Own the shared chain-facing library: provider abstraction, account queries, state decoding, transaction preview/construction, operation builders, narrow signing adapter, submission/status interfaces, exact amount handling and independently usable owner recovery tooling. Own engine unit/integration tests. Consume E01 contract artifacts; start immediately using approved schema fixtures and explicit stubs that are removed or isolated before release. Do not implement merchant HTTP protocols, caller authentication or persistence workflows owned elsewhere. Coordinate with E03/E04 on transaction and signing boundaries.

### E03 — x402 commerce and reference merchant

Own x402 compatibility investigation and authorized execution-phase probe, pinned client/facilitator configuration, scheme translation, reference merchant and merchant verification/delivery behavior. Implement against E02's frozen payment/transaction contracts and E04's operation contract. Start with supported sample flow and local fixtures; the real script-funded Preprod gate depends on E01/E02. Own commerce tests and evidence. No duplicate wallet engine, separate account policy or unrestricted fallback signer. Provide direct-payment fallback status honestly if required.

### E04 — Agent gateway and payment reconciliation

Own gateway service, scoped identities, credential lifecycle, safe access to the delegate signer interface, operation persistence, idempotency, concurrency coordination, status reconciliation, read models and error routing. Define actual authorization trust boundary with E01/E02 and use E03 integration rather than duplicating x402. Own DB schema/migrations and gateway tests. Build contract-first using fixtures. Agent-facing calls cannot administer owner wallets. Owner recovery remains available without this service.

### E05 — TypeScript SDK and MCP

Own typed client API, serialization adapters, narrow MCP tool definitions and transport, tool error/status handling, runnable agent integration example, developer usage docs and SDK/MCP tests. Consume the frozen E04 interface. Develop using a deterministic local contract fixture from the start; integrate actual E04 and E03 flows at the specified gate. Do not create another financial authority, signing service or alternative API schema. Use a real MCP client for integration verification, not a screenshot of a simulated tool call.

### E06 — Web wallet and human control console

Own the user-facing application, design system, owner connector, account and policy forms, read views, pending/confirmed feedback, send/receive/fund/revoke/recover UX, receipt and developer connection views, and component/browser tests. Work against frozen E02/E04/E05 interfaces and typed fixtures until implementations are available. Distinguish owner signing from delegated agent requests. Do not store owner signing keys in application storage or implement a parallel wallet backend. Remove demo-only fixtures from real workflows before release.

### E07 — Independent verification, devnet, deployment and release engineering

Own integration environment, CI, cross-component tests, defensive independent verification, Preprod deployment process, versioned deployment manifest, root build/test orchestration with the lead, reproducible setup, release evidence and technical documentation/submission checklist. Begin from the scaffold and frozen acceptance matrix; no need to wait for all features. Verify P0 across merged branches. Do not silently rewrite other owners' code; open tracked issues/PRs and coordinate fixes. Prepare release candidate; only the human lead authorizes final merges, release tag, and submission. Do not produce the business pitch before the permitted phase.

### 7.1 Required format for each execution Markdown file

Every executable assignment must be sufficiently complete for a fresh coding agent to implement it without designing the whole product again. Include all of these sections:

1. **Identity:** executor/work-package ID, role, plan revision, assigned host, exact branch, exact worktree path convention and initial base commit/ref.
2. **Mission:** bounded deliverable, relevant P0/P1 requirements and explicit exclusions.
3. **Prerequisites:** read the finalized root `SETUP.md`, verify common foundation SHA and exact gate status; what must be read, installed, available or merged; exact setup/check commands and expected outputs; no secret values in docs.
4. **Dependency contract:** required upstream interfaces/artifacts and versions, consumer expectations, dependencies classified as `START`, `INTEGRATE` or `RELEASE` gates. Explain what can start without an upstream implementation, and which fixture is allowed.
5. **File ownership:** exact create/modify/read-only paths, shared files requiring approval, generated artifact responsibility and cross-component handoff rules. Paths must be derived from the actual scaffold or explicitly labeled new paths.
6. **Ordered tasks:** granular IDs, file-level intent, exact inputs/outputs, implementation behavior, official documentation references, task predecessors, test commands and objective completion criteria. Mark parallelizable tasks and optional work. Do not leave business logic to guesswork; do not include production implementation code in the planning deliverable.
7. **Interface requirements:** canonical schema links, version, units, examples, expected errors and contract test fixtures; no competing schema declarations.
8. **Verification:** positive and negative behavior, local/devnet tests, integration checks, evidence paths, resource/confirmation assumptions and pass/fail handling.
9. **Handoff:** mandatory commit-and-push triggers for each independent task, feature, bug fix and milestone increment (see section 9.1), incremental PR/commit checkpoints, merge order and predecessor PR/gate IDs, exact artifact version/hash and merged SHA, consumer notification and precise definition of ready for downstream integration. Separate locally implemented, pushed, merged and verified states.
10. **Stop conditions:** blocking errors, safety violations, compatibility failures, exhausted quota, missing inputs, elapsed deadline; preapproved fallback steps and escalation owner. No improvising a weaker financial model.
11. **Resume protocol:** read latest progress, inspect branch and relevant merged interfaces, continue unfinished task, rerun necessary checks; do not repeat already verified work or regenerate the plan.
12. **Final checklist:** deliverables, acceptance IDs, test results, known limitations, commit SHA, open blockers and next owner.

Add a copy-paste launch prompt for each executor, instructing it to read the global directive in executor mode, the named execution file and its referenced canonical documents, then implement only assigned tasks. It must not recreate the planning bundle. It must stop and report if the plan freeze or required foundation gate is not satisfied; individual blocked integration tasks must not prevent unrelated approved work. Distinguish executor instructions from planner instructions clearly in every generated prompt.

## 8. Three-host execution strategy

The baseline placement below deliberately groups frequent collaborators and places an independent verifier on a different host from the core protocol. It assumes roughly comparable hardware, tool access and AI concurrency. Do not assume actual machine specifications or API quotas. If the human provides hardware/availability data, optimize against it. Produce exactly one final recommended mapping and, if useful, one degraded-capacity fallback; never leave the user to infer which documents to run.

| Host | Executor | Execution entry file | Branch | Recommended launch |
|---|---|---|---|---|
| H1 — Core financial protocol | E01 | `planning/execution/E01-SMART-ACCOUNTS.md` | `feat/e01-smart-accounts` | Immediately after plan freeze and scaffold setup |
| H1 — Core financial protocol | E02 | `planning/execution/E02-WALLET-ENGINE.md` | `feat/e02-wallet-engine` | Parallel with E01 against frozen schemas |
| H2 — Commerce and agent interfaces | E03 | `planning/execution/E03-X402-COMMERCE.md` | `feat/e03-x402-commerce` | Immediately; compatibility-first |
| H2 — Commerce and agent interfaces | E04 | `planning/execution/E04-AGENT-GATEWAY.md` | `feat/e04-agent-gateway` | Parallel with E03 against frozen contracts |
| H2 — Commerce and agent interfaces | E05 | `planning/execution/E05-SDK-AND-MCP.md` | `feat/e05-sdk-mcp` | Parallel using gateway fixtures |
| H3 — Product and release | E06 | `planning/execution/E06-WEB-WALLET.md` | `feat/e06-web-wallet` | Immediately using typed fixtures |
| H3 — Product and release | E07 | `planning/execution/E07-VERIFICATION-AND-RELEASE.md` | `feat/e07-verification-release` | Immediately for baseline tests/CI; later full E2E |

Host 1 also houses the principal planning workspace and human integration workspace by default, but the planning agent is not an eighth continuously running executor. Host 2 has three executors; if its capacity is insufficient, stagger E05's non-critical tasks or move it to H3 after recording the new map. Do not simply choose host assignments by equal agent count. Justify them by critical path, local resource cost, frequency of handoffs, runtime/port conflicts, provider quota and independent review.

For `08-HOST-EXECUTION-MATRIX.md`, output a clear section per host containing the exact file paths, agent IDs, launch prompts, branch/worktree setup, parallel vs sequential sub-tasks, required credentials, ports, devnet/DB names, test account allocation, expected outputs and merge gates. Include a table mapping every executable Markdown file (including approved split packages) to exactly one host and executor. No duplicate execution of the same assignment on multiple hosts. Give explicit instructions for reassignment and resumption if one host or agent fails. The lead must be able to paste the matching file into a coding agent on that host without interpreting another agent's workflow.

## 9. Git, workspace and continuous integration policy

Use one public repository under the chosen Zerovant Labs organization (intended slug `warppact`, subject to repository availability). Never assume the repository exists. Each machine clones the same repository. Each concurrently active executor has a separate worktree or separate clone, own feature branch, local environment file and isolated runtime processes. No two agents share a mutable working directory or switch each other's branches. Plan exact commands using verified Git behavior and actual remote refs; include commands for both initial setup and reconnecting after interruption.

- Lead creates the repository during the official period with the scaffold as its first commit. No automatic README/license commit preceding the scaffold. Preserve history; no backdating, rewriting or destructive reset.
- Commit approved plan and canonical shared interface baseline on the integration branch before distributing execution branches. The named foundation executor materializes the baseline after planning approval; the planner itself does not implement production code. All seven branches originate from the same recorded merged `F0_SHA`, reachable from all three machines. If the scaffold already exists, inspect rather than regenerate it.
- `main` is the validated release branch; `develop` is the shared integration branch. Each executor works on one named `feat/e##-*` branch. If splitting an assignment into independently running tasks, give them separate branches/worktrees and documented merge targets. Feature PRs target `develop`; validated releases merge into `main` with lead approval.
- One owner for each mutable path. The lead or explicitly designated integrator owns shared schema changes, root dependency manifest/lockfile coordination, scaffold tasks, deployment manifests and release metadata. E07 may implement root orchestration via reviewed changes. Specify one canonical producer of generated contract artifacts. Downstream agents consume rather than independently regenerate conflicting tracked outputs.
- Use small meaningful commits, scoped diffs and incremental PRs. Each PR references task/requirement IDs and relevant evidence. Default to merge commits for repeated PRs from long-lived executor branches; preserve ancestry, disable auto-delete of active branches and avoid incompatible linear-history requirements. One human integration authority serializes merges and checks the latest integration base. Do not wait for an entire executor to finish before merging compatible tested increments. No feature agent directly pushes to `main` or merges other agents' PRs without authorization.
- Synchronize from `develop` at planned checkpoints and whenever an upstream handoff is merged. Do not merge arbitrary unreviewed sibling branches or overwrite upstream work. Prefer ordinary merges for published branches; no force pushes. Resolve shared-file conflicts with the designated owner rather than blindly accepting one side.
- Protect `main` and `develop` if available; require applicable build/test checks and reviewed PRs while avoiding approval rules that deadlock a solo maintainer. Verify actual GitHub permission settings. Do not bypass protections or credentials.
- Define a baseline build that remains valid during intermediate merges. Temporary fixtures must be isolated from release behavior, with tracked removal/integration gates. CI should detect schema drift and test failures. If dependent PRs cannot merge independently, use an explicitly reviewed integration branch/stack rather than leaving `develop` broken.
- Each executor owns a separate progress log (proposed `planning/progress/E##.md` or a dedicated issue; choose one). Record task IDs, completed commits, passing/failing checks, exact blockers, next steps and handoff status. No secrets, private keys or provider tokens in logs. The lead maintains an integration ledger and decision register. A replacement model reads this state, not just the original prompt.
- Pin runtime/toolchain and package versions; verify scaffold-specific installation. Unique local ports, isolated containers/devnets/database names, separate testnet funding and collateral per concurrent account. No simultaneous test submissions using the same mutable UTxO except controlled concurrency verification. Define deployment ownership and explicit network configuration; no mainnet defaults.
- Keep `.env.example` public with placeholders only; keep real credentials outside Git. Scope and rotate credentials, avoid unrestricted tokens and wallet seeds in AI context, and use local protected signing. Shared provider accounts may share rate limits; three machines do not increase provider quotas automatically.

### 9.1 Mandatory incremental commit and push policy (all executors)

The repository must maintain a genuine, reviewable development history throughout the event. All executors, including the foundation owner, E01–E07, additional authorized independent work-package executors and the release integrator, must commit their own completed increments to their assigned branch/worktree. Do not accumulate an entire feature, milestone, agent assignment or host's work into a single final commit. Meaningful engineering evidence takes priority over raw commit count.

- **Commit triggers:** immediately after each independently completed task or coherent subtask, implemented feature or independently usable feature increment, milestone deliverable, bug fix, regression test, meaningful refactor, dependency/configuration change, documentation improvement or verified integration adjustment. Do not wait for the full milestone or end of the session. If a large task spans multiple milestones, split it into real, logically reviewable checkpoints. Commit source changes and the tests necessary to establish their correctness together when separating them would leave a misleading or broken intermediate state.
- **Before each commit:** verify assigned branch/worktree and path ownership, review the scoped diff and staged changes, scan for secrets, and run the planned relevant checks. Record actual results. If a checkpoint cannot pass because an upstream dependency is unavailable, a safe partial checkpoint is permitted on the feature branch with an explicit WIP/blocked status and failing or unrun checks recorded; it cannot pass a gate or become a ready PR.
- **After each commit:** push it promptly to the assigned remote feature branch using the approved command in SETUP.md. Verify success, record the actual commit SHA, task ID, test status and next action in the executor's progress record, and notify affected consumers when relevant. If the network or permissions prevent pushing, preserve the local commit, mark it unpushed and retry once access is restored; never report a local-only commit as remotely available. A pushed commit does not authorize consumers to bypass merged handoff gates.
- **Messages:** use accurate scoped messages, for example `feat(e02): implement wallet balance decoding [E02-T03]`, `fix(e03): reconcile timed-out payments [E03-T07]`, `test(e07): verify recovery behavior [E07-T04]`, `docs(e05): document MCP configuration [E05-T06]`. These are illustrative only; use actual task IDs and describe real work. Prefer conventional `feat`, `fix`, `test`, `refactor`, `docs`, `build`, `ci`, `chore` and `perf` types as appropriate.
- **Review boundaries:** push increments of the same PR scope as they become ready. Once a PR is declared ready, do not push unrelated changes into it. Continue another task only in an approved isolated task branch/worktree, or after that PR is merged; coordinate with the lead if review blocks further independent work. No simultaneous writers on a branch. Do not use frequent commits as permission to merge without review or skip predecessor gates.
- **Preserve history:** use approved merge commits for incremental PRs and the final release so the meaningful individual commits remain reachable from the submitted branch. Do not squash away the engineering history, rebase published commits, force-push, backdate, create empty or duplicate commits, manufacture trivial changes solely to inflate counts, misattribute authorship, or attempt to influence reviewers. No minimum commit-count quota; judge work by substantive verified progress and traceability.
- **Planner obligation:** every execution Markdown file must contain an explicit per-task commit trigger, scoped ownership, relevant checks, push instructions, expected PR/gate, and progress evidence requirements. Identify sensible commit boundaries for long tasks rather than prescribing an artificial commit count. SETUP.md must specify the operational procedure and merge preservation policy. The independent verifier and lead must check at milestone handoffs that completed increments are pushed and attributable to actual work, and at release that their relevant commits are ancestors of the final verified submission SHA. Only claim what the history actually establishes.

## 10. Dependency DAG and merge policy

Produce an actual directed acyclic task graph, not just seven rectangles in a diagram. Each node must map to one execution file, owner, host, branch, output, prerequisites, estimated duration/window and acceptance test. Distinguish `START` dependencies (must exist before coding), `INTEGRATE` dependencies (required for real integration but not independent implementation), and `RELEASE` dependencies (required before submission). A shared frozen schema is a start dependency, not an excuse for everyone to wait for E01 to finish.

Baseline dependency structure to refine:

| Workstream | Can start with | Real integration needs |
|---|---|---|
| E01 | Scaffold, financial spec, verified library choice | Library composition and local validator tests |
| E02 | Frozen schema, scaffold, interface fixtures | E01 validator artifacts and contract behavior |
| E03 | Frozen wallet/gateway contracts, scheme research | E01/E02 script-funded transaction path; E04 operation lifecycle |
| E04 | Frozen wallet/commerce interfaces and fixtures | E02 real wallet operations; E03 commerce adapter |
| E05 | Frozen gateway contract and fixture | E04 actual API; E03 purchase route through it |
| E06 | Frozen owner/agent interfaces and fixtures | E02 owner operations, E04 read/operation state, E05 client as chosen |
| E07 | Scaffold, acceptance matrix, test environment | Incremental integrated artifacts; all P0 for final release |

Avoid circular code dependencies between gateway and commerce. Decide an acyclic package direction and use a narrow injected interface where coordination crosses boundaries. Produce explicit import/dependency rules and a graph check. Each provider has one implementation owner and each consumer has a published fixture/contract test before integration. If an interface changes, stop only affected tasks, record a versioned decision, update the canonical source and notify consumers. Do not allow each executor to independently reinterpret policy semantics.

Suggested incremental merge order: shared baseline and E07's CI foundation; E01 contract schema/artifacts; E02 chain operations; E03 and E04 compatible interfaces and implementations in reviewed increments; E05 real SDK/MCP integration; E06 actual wallet paths; E07 complete release checks. This is an integration dependency order, not a serial implementation schedule. Intermediate PRs can merge earlier when their tests pass and interfaces remain stable.

### 10.1 Mandatory concurrency-control and operational planning contract

This section strengthens sections 6–10 and is mandatory, not optional advice. The most important outcome of the planning engagement is a plan that seven executors can implement across three hosts without independently designing the same interfaces, overwriting one another's files, or waiting unnecessarily. Zero conflicts cannot be guaranteed; prevent predictable conflicts and make the remaining ones controlled, visible and recoverable. Planning is complete only when the lead has an executable procedure, not just an architecture diagram.

**A. Serialized foundation before parallel work.** Define `G0` (event/repository origin) and `F0` (approved shared foundation) as hard START gates. Specify the exact owner and tasks needed to materialize F0 after planning approval. Include real canonical types/schemas, package skeletons/exports, fixtures and adapter interfaces, root manifests, version pins and lockfile, baseline build/test commands, sanitized environment template, ownership registry, integration ledger and initial CI checks or a verified local gate. The foundation executor is a short serialized role, not an unplanned eighth continuous agent. Name its exact launch instructions. The lead must merge the foundation to `develop` and record `F0_SHA` before creating or launching the seven feature branches. If the actual scaffold structure differs from the baseline, update paths and commands coherently. A Markdown specification alone does not satisfy F0.

**B. One source of truth and conflict-proof path allocation.** Generate an exhaustive ownership registry covering actual tracked paths and all new paths needed for P0, including directory boundaries, nested manifests, lockfiles, exports, shared schemas, contract artifacts, migrations, devnet scripts, CI files, configuration, docs, fixtures and per-executor progress. One mutable path has one designated owner at a time. No overlapping globs or informal co-ownership. Define a single root dependency/lockfile writer, a single generator/publisher for contract artifacts, and a single migration and deployment writer. If multiple owners need a shared change, create a reviewed change request rather than duplicate edits. Include a path-ownership validation approach and a CI/PR diff check appropriate to the actual repo. Validate all proposed paths against the actual scaffold before plan freeze; never assume `apps/` or `packages/` already exist.

**C. Interface-first implementation.** E06 must be able to start UI, state handling, forms and tests immediately after F0 using canonical typed fixtures; E05 must start SDK/MCP using gateway fixtures; E02, E03 and E04 must start against frozen upstream interfaces. For each producer/consumer pair specify canonical types, exact units and semantics, method/API signatures, schemas, expected errors, fixture values, version and contract-test location. Define adapter injection/package boundaries that prevent E03/E04 circular dependencies; allow isolated x402 script-funded verification without waiting for a complete gateway, and gateway tests with an approved merchant fixture. Do not allow each executor to create different copies of the same schema or duplicate the wallet engine. Production/live mode must fail closed when an actual provider is unavailable, never silently show fixture balances or payment success. Keep fixtures only in explicit development/test modes. Record exactly when each fixture-backed path must be replaced by the real adapter and verified.

**D. Task-level DAG, not agent-level serialization.** For each executor split independent build tasks from live integration tasks and final release tasks. For every task and every incremental PR record stable IDs, owner, host, branch, exact paths, `START`/`INTEGRATE`/`RELEASE` predecessor gates, estimated duration/window, outputs, exact acceptance commands, consumer IDs and failure action. Include a ready-to-start matrix and a blocked/waiting matrix for each host at each milestone. For waiting work provide a named independent task queue, not an instruction to guess what to build. Validate the DAG is acyclic, all references exist, all mandatory tasks are reachable, every wait has a producer, and no P1 feature is a P0 prerequisite. Distinguish code availability from validated merged artifacts: a pushed branch or screenshot does not unblock a consumer. No general requirement that E06 wait for E01–E05 completion. The actual dependency order is among specific tasks/artifacts, not whole hosts.

**E. Canonical gate and PR schedule.** Adopt the baseline `G0`, `F0`, `CI0`, `G1` through `G9` identifiers from `SETUP.md`, or revise all dependent documents consistently with a mapping. At minimum: foundation → independent increments → E01 artifact handoff → E02 real operations → E03 real payment and E04 real gateway integration → E05 real SDK/MCP and E06 live UI → E07 release. G3 gateway boundary can pass with a verified fixture before G4 real commerce; final G5/G6 must not pass with simulated commerce. Give every gate objective evidence, merged SHA, artifact hash/version, pass/fail/blocked conditions, producer, consumer and next action. Set a separate early bounded compatibility probe for x402 and library usage; do not defer the first probe until final integration. If a mandatory gate fails, use only its approved fallback and preserve security; mark the mandatory feature incomplete rather than redefining success. Convert all gate times to UTC and IST using actual remaining event time. Preserve the final 12-hour freeze and lead's submission buffer.

**F. Git sequencing and exact setup commands.** The finalized root `SETUP.md` must provide verified commands for scaffold-first repository setup, common foundation merge, feature branch creation from the same F0 SHA, host-specific clone/worktree creation, toolchain installation, environment preparation, per-executor launch, status inspection, committing scoped changes, pushing the assigned branch, opening PRs, synchronizing from `develop`, conflict handling, failed check recovery, lead-only merge, fresh-clone release and exact submission SHA. Provide resume-safe instructions when branches already exist or setup is interrupted. Never make the planner push or create the repository merely by writing these instructions. Verify Git worktree and merge behavior from official docs, and use GitHub's documented branch protections subject to actual permissions. Avoid command sequences that continue after a failed check, destructive resets, force pushes, blind conflict resolution, direct feature pushes to integration/release branches or self-approval deadlocks. Do not require CI checks before they have been established. Use a single lead-owned merge queue; test each PR against the latest `develop`, not a stale base. Resolve coupled changes via an explicit temporary reviewed integration branch, not arbitrary sibling-branch imports. Keep a green intermediate baseline; when impossible, isolate changes until a combined tested PR is ready.

**G. Cross-host runtime and resource isolation.** Plan exact per-host worktree paths, tool versions, install commands, env variable names, local ports, database/container/devnet names, build/cache locations, separate funded test accounts and collateral, service endpoints and health checks. Each concurrent agent has its own process/runtime/worktree; no shared mutable directory or DB. Centralize deployment; define how all hosts consume the same versioned manifests. Avoid exposing a local service publicly merely for development coordination. Source code and handoff records flow through the shared repository, not unversioned patches or assumed network access. If host specs, model quotas or provider keys are unavailable, label assumptions and supply explicit capacity/failure fallback. No claims that three machines multiply provider-side quotas.

**H. Change control and progress.** Define one canonical lead-owned integration ledger and separate executor-owned progress records. The ledger contains task/gate/PR IDs, state, plan revision, exact merged SHA, artifact version/hash, test evidence, consumers, deadlines and next actions. Record `NOT_STARTED`, `IN_PROGRESS`, `WAITING`, `READY_FOR_REVIEW`, `PASSED`, `BLOCKED` and `DEFERRED` consistently, with no false passed state. Shared interface or dependency changes require an approved decision, one designated writer, synchronized fixtures and tests, affected-consumer notification and revalidation. Freeze affected tasks only; unaffected tasks continue. Pause downstream merges after a failed integrated check, fix or revert through reviewed PRs without rewriting history. If an executor/model/host fails, stop its old writer, preserve branch history and progress, reassign exactly one writer, and resume from the last evidence-backed checkpoint. No repeated master planning.

**I. Finalized runbook and validation.** Root `SETUP.md` is required in the output bundle, with the exact command sequences and operational order. `07-DEPENDENCIES-AND-OWNERSHIP.md` owns the dependency and write-ownership definition; `08-HOST-EXECUTION-MATRIX.md` owns the definitive host map; `09-INTEGRATION-AND-GIT.md` owns detailed integration policy; `13-IMPLEMENTATION-SCHEDULE.md` owns the schedule; root `SETUP.md` references those definitions and gives the operator an unambiguous sequence. All duplicated summary values must agree. Each execution file references the same F0, branch, gate IDs and handoff protocol. Simulate the plan on paper or with a read-only graph check: launch all allowed independent tasks, produce and merge upstream artifacts, unblock dependent tasks, test a shared-schema change, test a failed merge, simulate one host/model failure, then walk to the release SHA. Report contradictions and corrected decisions in `15-PLAN-VALIDATION.md`; do not invent a successful execution test. If required prerequisites remain unknown, explicitly mark conditional readiness and the exact lead action to close them.

## 11. Compatibility gates and blocker register

Maintain a blocker register with ID, severity, source, assumption, owner, earliest test, required inputs, deadline, objective pass evidence, fallback, impact and escalation. At minimum cover:

- Event eligibility, legal/AI-tool usage clarification, kickoff and scaffold origin.
- Scaffold/toolchain and actual ContractsLibrary composition, dependency/version drift, local devnet baseline.
- Script-funded x402 compatibility, supported payment asset, facilitator access/submission and merchant verification.
- On-chain identity/authorization, budget semantics, destination/asset restriction, revocation/expiry and independent recovery.
- Exact ledger amounts, fees, collateral, min-output constraints and transaction/resource limits.
- UTxO contention, duplicate operations, ambiguous submission, confirmation/indexer lag, rollback and process restart.
- Agent credential and signer isolation, prompt injection resistance through deterministic authorization, human/agent privilege separation, safe local or remote MCP transport.
- Testnet provider quotas, faucet/funding access, provider/network outage, per-host runtime isolation.
- Cross-agent schema/lockfile drift, competing edits, merge deadlocks, stale plans, model/provider limits, missing human inputs.
- UI fixtures vs real state, documented single-command frontend, reproducible build/tests, deployment and submission evidence.

Classify statuses as `DOCUMENTED`, `REQUIRES_PROBE`, `VERIFIED` (only with actual evidence), `BLOCKED` or `DEFERRED`. Documentation support is not proof of successful testnet behavior. No execution agent should run an unbounded research loop; stop at the gate and use the approved decision tree or escalate.

## 12. 78-hour milestone schedule (adjust to remaining event time)

| Event hour | Target | Exit criteria |
|---|---|---|
| H0–H5 | Foundation and one-pass master planning | Valid scaffold origin, plan bundle, source review, frozen interfaces and branch/host assignments; kickoff on time; materialize F0 only after approval |
| By H6 | Baseline and compatibility decision | Merged F0 common baseline, toolchain/devnet checks, library selection, x402 compatibility strategy and early probe scheduled; unresolved evidence clearly labeled |
| H6–H24 | Core implementation in parallel | Validator and engine increments, merchant/gateway/SDK/UI contract-first work, CI and local fixtures |
| By H24 | Financial protocol gate | Core account transitions and policy tests pass locally; exact artifact handoff, recovery design checked |
| By H36 | Wallet and compatibility gate | Real wallet operations in integration environment; script-funded x402 compatibility tested as early as possible; stop optional work if blocked |
| By H42 | Integrated purchase gate | Target real Preprod x402 payment; if not achieved, record blocker, invoke bounded fallback decision and preserve financial restrictions |
| By H54 | Product integration gate | Real SDK/MCP flow, connected web wallet, end-to-end evidence, no fake live state |
| By H60 | Mandatory feature completion | P0 implemented or explicitly recorded incomplete, reconciliation/revocation/recovery verified, optional work stopped |
| H60–H66 | Independent verification and release candidate | P0 acceptance matrix, clean integrated build, testnet smoke, deployment manifest, defect triage |
| H66–H78 | Feature freeze, stabilization, submission | Only necessary fixes, fresh clone verification, actual SHA, honest README and official submission |
| By H76 | Submission-ready commit | Two-hour buffer; lead verifies exact SHA and form readiness |

Provide absolute UTC and IST times for every gate and report whether each is already past at plan freeze. Schedule x402 probe and library verification concurrently with first implementation work rather than treating H36 as the first time to inspect compatibility. Identify critical path and work that can overlap. Explicitly budget model context and tool quotas (do not invent measured token requirements), host capacity, confirmation delays, human reviews and integration buffers. If less time is left, remove P1 and non-essential presentation work first; preserve core authorization and tests. Do not claim 78-hour feasibility as a guarantee.

## 13. Test, release and evidence standard

The planner must specify exact test commands derived from the scaffold and chosen package manager. Keep the mandated `just build` and `just test` behavior; add meaningful team-authored contract tests and actual devnet E2E. Include per-package unit tests, typed interface contract tests, gateway retry/reconciliation tests, an MCP client integration, UI tests for owner and agent states, and an authorized Preprod end-to-end smoke test. Test with deterministic local fixtures where appropriate and distinguish local/devnet evidence from public Preprod evidence.

For each P0 requirement and WP invariant specify owner, test name/path, environment, expected result, evidence location, run trigger and downstream gate. Never mark a test passed without running it; report blocked or skipped checks and why. Verify valid and rejected policy decisions using our own authorized test accounts. Do not perform external offensive tests, attack services or disclose credentials in test outputs. Separate real merchant delivery from confirmation of payment. Include a clean-clone verification by E07 or the lead on a separate workspace.

Plan release evidence: actual scaffold first commit, pinned upstream dependencies and licenses, CI results, team-authored tests, local devnet results, actual Preprod validator addresses/policy IDs, sanitized transaction identifiers and receipt evidence, reproducible single-command frontend startup with external provider key, `.env.example`, operator/developer instructions, threat model, explicit limitations and final commit SHA. Record source network for every address and transaction. Never publish an invented address, balance, success screenshot or test result. Only report supported functionality; incomplete x402 or other P0 features must remain visible in the final status. A testnet prototype is not an audited mainnet wallet.

For the business phase, document a future pitch task only: problem, target users, differentiation, business model, costs, adoption, security assumptions and realistic roadmap. Recheck official dates before preparing/submitting the actual pitch. No invented users, revenue, partnerships or traction. Do not commit pitch material during the code-only phase contrary to organizer instructions.

## 14. Planning acceptance and final response requirements

Before returning, run a full self-review of the generated planning bundle. This is part of the one planning engagement, not a second project planning phase. Check all of the following and record actual findings in `15-PLAN-VALIDATION.md`:

- Every mandatory feature P0-01 through P0-12 has an exact executor, task, acceptance test and integration gate.
- Every financial property WP-01 through WP-16 has an enforcement layer, owner, test and documented limitation if applicable.
- Product definition is consistent: own restricted Cardano agent smart accounts, web wallet, headless wallet, SDK/MCP, real payment goal; no Chrome extension/mobile/full human key management in P0.
- Financial/accounting definitions, canonical units, identities, permission lifecycle, schemas, errors and interfaces agree across files.
- Every independently implementable work package is explicitly separated, owned and mapped to its executable Markdown file. No missing document references, duplicate task IDs, duplicate write ownership or circular start dependencies.
- Every execution document has exact host, branch, path, prerequisites, start/integration/release gates, commands, ordered tasks, verification and handoff.
- Host allocation covers all executors exactly once, respects actual or declared capacity assumptions and has safe isolated worktrees/environments.
- Shared files and generated artifacts have one designated owner. Every cross-host dependency has a handoff method and expected artifact version.
- Tooling and versions are supported by official sources. Experimental compatibility is marked as such; go/no-go and fallbacks are precise.
- The schedule reflects the remaining official time, kickoff, feature freeze and submission buffer. Optional features can be dropped without breaking P0.
- No unsupported claims, hidden judge instructions, secrets, pre-event application code, unapproved repo actions, or insecure financial shortcuts.
- Root `SETUP.md` is finalized with exact setup, commit/push/PR/sync commands, shared foundation owner, common-base requirement, explicit task/PR/gate sequencing, host-specific wait conditions and recovery. It matches the execution plans and no independent build task is unnecessarily blocked by another host. Check duplicate path ownership, missing prerequisite producers, incompatible Git policies, stale-base merge handling, fixture/live separation, circular task/package dependencies and consistency of the runbook with the event deadline. Record actual validation results, not assumed passes.
- Every execution document and finalized SETUP.md enforce section 9.1: meaningful incremental commits and prompt pushes, actual evidence, scoped PRs, preserved merge ancestry and no artificial commit-count targets.
- A fresh executor can start from the provided prompt without recreating project architecture. A replacement executor can resume from committed progress without restarting completed work.

Output a compact final report containing: plan revision and freeze status; exact paths of all generated files; definitive three-host matrix with Markdown launch files and branches; parallel start set and dependencies; critical path and timing; external inputs required from the lead; unresolved gates and consequences; review findings and corrections; immediate next human action. Distinguish `READY_FOR_EXECUTION` from `READY_WITH_CONDITIONAL_GATES` and `BLOCKED`. Do not claim ready if essential prerequisites or mandatory specification files are missing.

Once the lead approves the bundle, freeze architecture and shared interfaces. Downstream executors implement the plan. Targeted deviations require a recorded decision, affected-owner coordination and approval by the human lead, not a fresh master planning run. The planner's job is complete when the executable planning bundle has been delivered and validated, not when the actual wallet has been implemented.

---

## Executor-mode instruction

If you are an implementation agent receiving this file alongside a named `planning/execution/E##-*.md` assignment, treat sections 1–14 as global project constraints and the approved planning bundle, including root `SETUP.md`, as your implementation specification. Verify the common foundation gate and your task-level predecessors; while waiting for a live integration gate, proceed with the specifically assigned independent tasks only. Do not rerun the principal planning task. Verify your assigned branch/worktree and plan revision; read your exact execution file and linked normative documents; execute assigned work only; run the specified tests; report evidence and blockers; follow the mandatory incremental commit-and-push policy in section 9.1 for every completed independent increment, committing and pushing only within your authorized scope. If the plan conflicts with a mandatory competition rule or financial invariant, stop the affected task and escalate. Never bypass financial restrictions, fabricate results, expose secrets or broaden your own file ownership.
