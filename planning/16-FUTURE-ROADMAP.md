# Deferred work

|Candidate|Possible owner after P0|Activation and removal boundary|
|---|---|---|
|Demeter/provider migration after the hackathon|E02 provider work and E07 configuration, under a separate lead-approved assignment|DEC-PROVIDER-FINAL keeps the existing legacy Blockfrost Preprod endpoint and private credentials through deployment, integration, G8, submission and judging. After submission and judging, reassess migration before the announced December 30, 2026 Preprod shutdown. No migration, dual-provider, failover or dependency work is authorized for the current event, and Demeter is not a G8 prerequisite. Future work needs its own network verification, safeguards and approval; see [deployment guidance](12-DEPLOYMENT-AND-SUBMISSION.md) and the [decision history](integration-ledger.md).|
|Fleet dashboard and second-account walkthrough|E06|After independently verified P0 and a new scope decision outside the feature freeze. Separate UI route and demo. Drop route if any mandatory flow needs capacity.|
|Native asset or stablecoin|E01 + E03 via a new plan|Require exact policy/name, liquidity, min ADA handling and documented facilitator support. Keep separate mandate format and merchant profile. Defer on any unverified input.|
|One-level funded subdelegation|E01|Requires separately reviewed conservation proof, expiry and authority attenuation tests. New validator version, never change V1 grants in place.|
|Second merchant, CLI, Python bindings or cost report|E03 or E05, one writer per future package|Choose one after an accepted P0 SDK. Independent example/package. Remove if it delays verification.|
|Visual polish|E06|Only after usability checks pass. Revert independently; retain reduced motion.|

P2 includes a browser extension, mobile or standalone human key custody, recurring budgets, arbitrary signing, swaps, lending, yield, unsecured credit, Hydra, channels, session metering, Masumi, AP2, cross-chain transfers, multi-level delegation, production custody, mainnet and external audit. These require new security and product decisions.

After coding, the lead prepares the business case using actual observations. Describe the agent operator and service seller, payment/control problem, differentiation, plausible pricing, fee and infrastructure costs, adoption tests, key-loss and operational risks. Distinguish proposed pricing from revenue. Reconfirm interview or PDF instructions and deadlines before delivery. [Release procedure](12-DEPLOYMENT-AND-SUBMISSION.md)
