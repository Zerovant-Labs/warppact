# Multisig governance

Governance separates business proposal coordination from ledger authorization. Up to five sorted unique owner keys form an M-of-N quorum. Distinct eligible signatures count once. Owner administration remains unavailable to an agent gateway credential.

The `v2/governance` artifact composes core financial transitions with a governance envelope binding genesis, consumed output reference, version, nonce, action, expiry and proposal digest. Changing any bound value invalidates the authorization. The on-chain governance digest/CBOR representation is defined in [governance codec](../../../off-chain/governance/codec.ts); it must not be replaced by an organization database digest.

## Two execution layers

| Layer | Meaning of execution |
|---|---|
| Organization API / SDK | Creates proposals, records checked vote witnesses, marks approved records executed and invalidates stale records; updates database metadata |
| Governance coordinator / transaction builder / ledger | Builds the real action, gathers the required signatures, submits through its injected treasury/chain adapter and independently observes settlement |

The organization API's `unsignedBody` is canonical JSON encoded as hex, not a ledger transaction body. `POST .../proposals/{digest}/execute` updates database status and does not submit a Cardano transaction. Do not sign that field as if it were a complete transaction.

Rotation requires current and incoming owner authorization and, when changed, recovery-owner consent. Recovery `Start` pauses the vault with a delayed pending owner change; existing owners can `Cancel`; `Finish` needs the required recovery and incoming signatures after the delay. Configure/rotation/finish invalidate stale proposal context. On-chain version/nonce checks remain authoritative even if a database record is wrong.

[Governance source](../../../off-chain/governance/index.ts), [tutorial](../tutorials/governance.md), [diagram](../architecture.md#multisig-approval-and-execution). Local/devnet verification exists; live governance Preprod and its parameterized publication transaction size are not verified.
