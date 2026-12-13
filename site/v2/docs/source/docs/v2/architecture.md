# Platform architecture and workflows

Owners fund independent vaults. Treasury allocation moves principal into departmental vaults, payroll locks and reward pools. Grants let agents purchase within policy. Observers, durable projections and journal reconciliation connect all of these to reporting. Governance coordinates human decisions; on-chain quorums decide financial authority.

Diagrams describe implemented component interfaces. Optional adapter wiring is labeled. A sequence does not establish that every variant has been live verified; see [release status](../../release/v2/release-status.md).

```mermaid
flowchart TD
  Owner[Human owner wallet] --> Console[Web console / owner builders]
  Console --> Org[Organization API / treasury coordinator]
  Console --> Chain[Cardano devnet or Preprod]
  Agent[Agent SDK / CLI / MCP] --> Gateway[Scoped payment gateway]
  Gateway --> Engine[Wallet engine / protected delegate signer]
  Engine --> Chain
  Engine --> Merchant[Merchant / optional facilitator]
  Chain --> Observer[Independent providers / observer]
  Observer --> Gateway
  Gateway --> Store[Durable attempts / outbox]
  Store --> Org
  Org --> Report[Journal / analytics / exports]
  Chain --> Core[Core and Guard]
  Chain --> Payroll[Payroll locks]
  Chain --> Rewards[Reward pools]
  Chain --> Gov[Governance vault]
```

## Organization onboarding

```mermaid
sequenceDiagram
  actor Human
  participant API as Organization API
  participant DB as Tenant store
  participant Wallet as Owner wallet
  participant Ledger as Cardano
  Human->>API: Enroll with human session (name, genesis)
  API->>DB: Organization + active owner member
  Human->>Wallet: Review Create draft / unique seed / initial owners
  Wallet->>Ledger: Owner-signed Create with Guard witness
  Ledger-->>Human: Confirmed marker and vault state
  Human->>API: Register actual vault manifest / roles / assignments
  API->>DB: Metadata only, no additional chain authority
```

## Treasury allocation

```mermaid
sequenceDiagram
  actor Owners
  participant T as Treasury coordinator
  participant B as Owner Allocate builder
  participant C as Cardano
  participant P as Reconciliation
  Owners->>T: Request allocation with stable key / exact child datum
  T->>B: Build when execution adapter is supplied
  B-->>Owners: Draft / principal debit / external costs
  Owners->>C: Submit reviewed owner-signed Allocate
  C-->>P: Canonical source and destination outputs
  P->>T: Pair source debit and child credit
  Note over T,P: Eliminate internal transfer in consolidated reports
```

## Agent-to-gateway payment

```mermaid
sequenceDiagram
  participant A as Agent SDK / MCP
  participant G as Gateway
  participant E as Engine / delegate signer
  participant C as Cardano
  participant M as Merchant
  A->>G: Scoped preview(intent with saved UUID)
  G->>E: Read authenticated state and evaluate intersected rules
  E-->>A: Preview digest / debit / cost ceilings
  A->>G: Pay(same intent, digest, idempotency key)
  G->>G: Durable reservation and attempt fence
  G->>E: Construct and sign bounded Pay only
  E->>C: Submit exact transaction
  C-->>G: Independent observation / required depth
  G-->>A: Operation / receipt / delivery state
  M-->>A: Resource when delivery policy passes
  Note over A,M: Payment confirmation and delivery are separate
```

## Payroll funding and claims

```mermaid
sequenceDiagram
  actor Owners
  actor Beneficiary
  participant B as Payroll builder
  participant C as Cardano payroll validator
  participant R as Reporting
  Owners->>Beneficiary: Exact terms / consent challenge
  Beneficiary-->>Owners: Bound consent proof
  Owners->>B: Fund lock directly or via treasury Allocate
  B-->>Owners: Draft with total / reserve / LOCK marker
  Owners->>C: Sign and submit CreateLock
  Beneficiary->>B: Read claimable at ledger lower bound
  B-->>Beneficiary: Claim draft within vested minus claimed
  Beneficiary->>C: Sign Claim, final completion burns marker
  C-->>R: Observed lock/claim outputs, separate reserves
```

## Reward creation and redemption

```mermaid
sequenceDiagram
  actor Owners
  participant B as Campaign bridge
  participant C as Cardano rewards validator
  participant A as Attestor
  actor Recipient
  Owners->>B: Create funded pool / expiry / attestor
  B-->>Owners: Draft via configured chain adapter
  Owners->>C: Sign pool creation / treasury funding
  A-->>Recipient: Domain-bound entitlement for event and quantity
  Recipient->>C: Signed redemption + attestation
  C->>C: Verify expiry, remaining value and unused nullifier
  C-->>Recipient: Exact asset payout
  Note over B,C: Local/devnet verified, live Preprod not run
```

## Multisig approval and execution

```mermaid
sequenceDiagram
  actor Proposer
  participant O as Organization proposal API
  actor Owners
  participant G as Governance coordinator / chain adapter
  participant C as Cardano governance validator
  Proposer->>O: Store proposal with context and expiry
  Owners->>O: Record eligible vote witnesses
  O-->>Proposer: Approved database record
  Note over O,G: API execute changes records only
  Proposer->>G: Build actual bound governance envelope / transaction
  G-->>Owners: Review exact body and required quorum
  Owners->>G: Distinct signatures for current context
  G->>C: Submit signed action via configured adapter
  C-->>G: Validate context / quorum / conservation
```

## Observation and reconciliation

```mermaid
sequenceDiagram
  participant G as Gateway outbox
  participant P as Primary provider
  participant O as Independent observer
  participant A as Organization projection
  participant R as Journal / reports
  G->>P: Submit persisted signed transaction
  P-->>G: Acknowledged or ambiguous
  G->>O: Observe same transaction / spent input / validity
  O-->>G: Canonical point and depth or unknown
  G->>A: Versioned projection event
  A-->>G: Acknowledge applied version
  A->>R: Attributed canonical legs / payment vs delivery
  O-->>A: Rollback common-parent evidence via internal relay
  A->>R: Mark orphaned / rebuild snapshots / retain disputes
```

## Independent owner recovery

```mermaid
sequenceDiagram
  actor Owner
  participant Local as Owner recovery client
  participant Node as Independent synced node
  participant Wallet as Owner wallet
  participant C as Cardano
  Note over Owner,C: Gateway and delegate may be offline
  Owner->>Local: Verified manifests / recovery input
  Local->>Node: Read current authenticated marker UTxO
  Node-->>Local: Datum / ref / canonical point
  Local-->>Owner: Withdraw or Close payout plan / fees / burn
  Owner->>Wallet: Inspect and sign matching transaction body
  Wallet->>Node: Submit independently
  Node->>C: Validate owner quorum and payouts
  C-->>Owner: Observe sufficient depth
  Note over Local,C: Delayed Start/Finish additionally need configured recovery quorum
```
