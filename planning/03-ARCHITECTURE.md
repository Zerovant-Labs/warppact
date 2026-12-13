# Runtime and trust boundaries

```text
owner's browser  ── CIP-30 ── owner wallet (approval and witness)
       │ same-origin, loopback-only owner builder / read proxy
       └── local console host ── engine ── Preprod Blockfrost or private devnet
agent runtime ── stdio MCP ── TS SDK ── HTTP scoped gateway (loopback)
                                      ├── SQLite + reconciliation worker
                                      ├── engine ── isolated delegate/fee signer
                                      └── commerce adapter ── reference merchant ── facilitator
                                                                                    │
                                                                                 Preprod
offline-hosted recovery UI + owner wallet ── independent local engine/provider ──────┘
```

Run the demo services on one operator machine or as independent loopback processes on the same test host. Each developer runs a private copy. The protected signer is an OS-user-isolated process with a local socket and no agent-facing route. It accepts one typed payment intent and a locally rebuilt/verified body at a time. The privileged owner service runs on a separate loopback origin with per-session CSRF token, origin and Host validation. Owner witnesses stay in the local owner flow. Bind browser and MCP clients to their configured local service and scope; browser JS cannot retrieve delegate or provider secrets. No public deployment is needed for a local agent and merchant demo with an outbound public Preprod facilitator. Merchant talks outbound to the facilitator.

E01 publishes the parameterized scripts, blueprint, golden datum/actions and hashes. E02 supplies a single reusable transport-independent chain engine in Node, used by the gateway, owner service and standalone recovery command. It resolves a full account identity against the configured network, validates markers, queries exact inputs, previews outputs/costs and returns bounded transactions. E04 composes E02 + E03. E03 depends only on the shared wallet port and x402 libraries. E05 uses the shared gateway HTTP contract; E06 uses E05 for agent read/status and local owner service for CIP-30. E07 exercises published entry points. Shared V1 schema imports no implementation. CI rejects an import from commerce to gateway, SDK to signer or browser to server modules. Fixture adapters are a separate test-only entry point; each live entry point requires explicit network, manifest and provider health.

Single gateway instance per delegate/account set, SQLite WAL, foreign keys and unique constraints. Use atomic write transactions for intent/reservation/attempt and an exclusive live account operation index. Ensure durable sync before handing bytes to a broadcaster. On startup reconcile before opening affected accounts for writes. Other accounts can progress. No shared database across machines; a multi-instance production signer is out of scope. Derive balances from canonical UTxOs at a chain point; keep pending intents, delivery evidence and historical observations separately.

### Paths through the system

1. Owner connects, verifies network and intended signer, builds locally, reviews exact state and fee, signs via CIP-30 and submits the checked body. Owner recovery can use a fresh checkout with manifest, account descriptor, owner wallet, external provider key, ADA for costs and collateral. It discovers the current UTxO without gateway records.
2. Agent selects a registered resource. An x402 requirement is untrusted input. The merchant adapter checks the pinned resource, price constraints and expiry. Gateway reserves the operation, engine builds a script-funded payment, signer independently verifies the mandate/transaction, then gateway durably records bytes and tx ID. E03 delivers the proof to merchant, which calls facilitator for verification/settlement. One party broadcasts each mode.
3. Reconciler matches transaction, exact account input, beneficiary and output, then updates confirmation and delivery independently. The browser reads confirmation depth, balance, remaining capacity and merchant receipt. Unknown outcome locks the affected operation until reconciliation.
4. The human revokes or recovers even with gateway stopped. A competing spend may win first; fetch confirmed state, show changed amounts, obtain a new owner signature. Revocation takes effect at the spending of the authentic input in the canonical chain.

See [financial semantics](04-FINANCIAL-PROTOCOL.md), [ports](05-INTERFACES.md) and [security model](06-SECURITY-AND-INVARIANTS.md).
