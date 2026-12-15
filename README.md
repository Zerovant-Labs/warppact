# WarpPact V2

WarpPact is a programmable financial operating system on Cardano for businesses, DAOs, developers and autonomous agents. It brings smart accounts, multi-asset vaults, organization roles, treasury allocation, payroll, reward campaigns, multisig governance and bounded agent spending into one financial infrastructure platform.

Human owners control business funds and administration. Agents receive narrow payment authority enforced by vault contracts. Organization records and analytics describe operations; the Cardano ledger determines settled assets and authority.

> ### Judges: start here
>
> | What | Where |
> | --- | --- |
> | **Pitch deck (8 slides, PDF)** | [`release/v2/pitch/WarpPact-Pitch-Overhaul.pdf`](release/v2/pitch/WarpPact-Pitch-Overhaul.pdf) |
> | **Console & site screenshots** | [Pitch deck and screenshots](#pitch-deck-and-screenshots) |
> | **Documentation portal** | [`docs/v2/index.md`](docs/v2/index.md) · [architecture](docs/v2/architecture.md) · [known gaps](docs/v2/gaps.md) |
> | **Confirmed Preprod transactions** | [`release/v2/preprod-evidence-v2.json`](release/v2/preprod-evidence-v2.json) · [`release/v2/preprod-manifest-v2.json`](release/v2/preprod-manifest-v2.json) |
> | **Requirement-by-requirement status** | [`release/v2/requirements-matrix.md`](release/v2/requirements-matrix.md) · [`release/v2/release-status.md`](release/v2/release-status.md) |
> | **Honest gaps (`NOT_RUN` / partial)** | [`release/v2/known-limitations.md`](release/v2/known-limitations.md) |
> | **Reproduce the build** | [`SETUP.md`](SETUP.md) |
> | **Live site** | <https://warp-pact.zerovant-labs.tech/> |

## Explore the platform

| Product | What it does |
|---|---|
| [Smart accounts and multi-asset vaults](docs/v2/products/accounts.md) | Independent script-controlled accounts with principal, reserves, owner thresholds and recovery |
| [Organizations and financial identities](docs/v2/products/organizations.md) | Tenant roles, departmental assignments, agent identity and scoped credential lifecycle |
| [Treasury and budget pools](docs/v2/products/treasury.md) | Allocate central treasury principal to child vaults, payroll locks and campaign pools |
| [Payroll and vesting](docs/v2/products/payroll.md) | Fund beneficiary-specific locks with linear or stepped vesting and beneficiary claims |
| [Rewards and campaigns](docs/v2/products/rewards.md) | Fund attested reward pools, reject repeat redemptions and recover expired pools |
| [Multisig governance](docs/v2/products/governance.md) | Coordinate proposals and distinct owner approvals; enforce financial execution on chain |
| [Agent spending and policies](docs/v2/products/agents.md) | Vault, grant and merchant limits; lifetime and period counters; exact asset and recipient checks |
| [Commerce and settlement](docs/v2/products/commerce.md) | Preview, submit, observe and reconcile payments independently of resource delivery |
| [Analytics and reporting](docs/v2/products/reporting.md) | Tenant-scoped projections, journal exports and internal-transfer-aware reconciliation |
| [Security and recovery](docs/v2/security.md) | Key boundaries, fail-closed execution and gateway-independent owner exit |

## Verification status

This is an unaudited prototype. Mainnet is unsupported. Documentation describes implemented source surfaces separately from release verification.

| Environment / area | Recorded result |
|---|---|
| Local unit/integration and Yaci devnet | Five validators; S1/S2 devnet reports pass |
| Preprod | Core/Guard publication, vault create/fund/configure/pay/revoke, gateway-off withdraw/close, payroll create/claim verified |
| Rewards and governance on Preprod | Not run; local/devnet results only |
| USDM on Preprod | Not run; no verified policy/faucet in the release record |
| Hosted x402 with a script-funded payer | Incomplete; confirmed direct ADA payment is not x402 verification |
| Compose and console | Seven services healthy and local browser/restart checks recorded |
| Final independent clean-clone release seal | Pending in release records |

Use [release status](release/v2/release-status.md), [known limitations](release/v2/known-limitations.md), [Preprod evidence](release/v2/preprod-evidence-v2.json) and [manifest](release/v2/preprod-manifest-v2.json) for claims. `planning/v2/` describes intended requirements, not completed behavior. Website replay data is synthetic. Live browser CIP-30 Preprod signing has not been separately verified.

## Pitch deck and screenshots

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

## Build and start

Pinned toolchain: Node `22.22.0`, npm `10.9.4`, Aiken `v1.1.24`. Packages remain private workspace packages; the root package version is still `0.1.0`, while `/v2` identifies this protocol and documentation version.

```sh
npm ci --ignore-scripts
(cd on-chain && aiken build)
npm run build
npm run build:v2
node off-chain/sdk/src/v2/cli.ts help
```

`build:v2` validates schemas and bundles five entrypoints in memory; it does not write a deployment bundle or execute transactions. Follow [self-hosting](docs/v2/operations/self-hosting.md) for provider credentials, guard publication/registration, secret mounts and SQLite persistence before starting services. The agent gateway exposes seven constrained wallet verbs. Owner treasury, payroll, campaign and governance builders are separate interfaces; an SDK method or metadata update alone does not move funds.

## Documentation and developer tools

- [V2 documentation home](docs/v2/index.md) and [website portal](site/v2/docs/index.html).
- [Architecture and eight workflow diagrams](docs/v2/architecture.md).
- [API reference](docs/v2/api/reference.md) and [OpenAPI 3.1 specification](docs/v2/api/openapi.json).
- [TypeScript SDK](docs/v2/developer/sdk.md), [CLI](docs/v2/developer/cli.md), [local/remote MCP and OAuth](docs/v2/developer/mcp.md).
- [Five-validator reference](docs/v2/protocol/contracts.md) and [financial semantics](docs/v2/protocol/accounting.md).
- [Business tutorials](docs/v2/tutorials/index.md), [coverage matrix](docs/v2/coverage.md) and [remaining gaps](docs/v2/gaps.md).
- [Documentation maintenance and validation](docs/README.md).

## Repository map

`on-chain/` contains Aiken contracts and TypeScript core/policy builders. `shared/v2/` owns wire schemas. `off-chain/` contains engine, gateway, organization/treasury, payroll, rewards, governance, commerce, SDK and console modules. `blueprint/v2/` pins artifacts. `deploy/v2/` defines runtime configuration. `site/v2/` serves the product website and generated documentation. `release/v2/` records verification evidence.

## Legacy, license and contribution

[V0.1 documentation and evidence](docs/legacy/index.md) are retained separately. [SETUP.md](SETUP.md) is the historical V0.1 execution runbook; use the V2 operational guides for V2.

WarpPact is developed by Zerovant Labs under [Apache-2.0](LICENSE). See [third-party notices](verification/v2/legacy/licenses-and-notices.json) for dependency licenses and [security reporting](SECURITY.md). No completed external audit or production-readiness claim is made.
