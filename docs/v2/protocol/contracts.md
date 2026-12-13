# V2 smart-contract reference

All five artifacts are Plutus V3, compiled with Aiken `v1.1.24`. [Registry](../../../blueprint/v2/registry.json) is authoritative for unapplied script hashes and sizes. These are not parameterized deployment IDs. A script smaller than a transaction size limit does not establish that its signed publication transaction fits the limit.

| Artifact | Unapplied size | Parameters | Responsibility | Release scope |
|---|---:|---|---|---|
| Core | 15,383 B | genesis32, seed, initial_owners_hash32 | Vault marker, value conservation and financial transitions | Core lifecycle verified Preprod |
| Guard | 7,251 B | none | External script validation for Create/Configure | Published/registered Preprod |
| Payroll | 6,568 B | genesis32, seed | Beneficiary lock creation, vesting claims, final burn/payout | CreateLock/Claim verified Preprod |
| Rewards | 6,908 B | genesis32, seed, attestor_vk | Funded pool, attestation verification, nullifier replay rejection | Local/devnet; Preprod not run |
| Governance | 15,864 B | genesis32, seed, initial_owners_hash32 | Core semantics plus proposal binding and signer quorum | Local/devnet; Preprod not run |

Parameterized core publication measured 15,750 B in one signed Preprod transaction. Governance parameterized Preprod transaction size remains unmeasured. [Release acceptance](../../../release/v2/acceptance-record-v2.md) and [manifest](../../../release/v2/preprod-manifest-v2.json) identify observed deployments.

## Unapplied artifact hashes

These exact registry hashes identify compiled templates, not parameterized vault IDs.

| Artifact | Script hash |
|---|---|
| `v2/core` | `484b2642be35fbe05206b2e2ac5ffd394cdc697eca8f734fc23bce8a` |
| `v2/governance` | `358d4dea566004408e207e939aa173db754908c151a49fad5f5bbaf3` |
| `v2/guard` | `4b5269970ac874320bbb889182bb37992995b13b9fb8ece5a66e8003` |
| `v2/payroll` | `617c419725caeb8b399bde6d0f86951a8d7b5a186702a1b85cd07ed3` |
| `v2/rewards` | `c764c3354b7ebbdb2226887bcba451fc4d2bed41521c2541273223f8` |

## Core and Guard

[Core validator](../../../on-chain/validators/v2/core.ak), [Guard validator](../../../on-chain/validators/v2/guard.ak), [state types](../../../on-chain/lib/v2/core/types.ak) and [builder](../../../on-chain/lib/v2/core/tx-builder.ts) define the ABI. Envelope fields are `ref`, `version`, `nonce`, `reserveIncrease`, `action`. Constructor indices are fixed:

| Index | Action | Authority / state effect |
|---:|---|---|
| 0 | Create | Initial owners; unique seed and singleton marker mint |
| 1 | Fund | Owner; add exact asset principal and explicit reserve |
| 2 | Configure | Owner + Guard; settings/grants/pause, preserve counters |
| 3 | Pay | Active delegate/session and any required approval quorum; debit principal, accrue fee, update counters |
| 4 | Withdraw | Owner; principal payout |
| 5 | Sweep | Owner; accrued fee payout |
| 6 | Close | Owner; marker burn and complete prescribed payouts |
| 7 | Rotate | Current/incoming owner quorums; recovery consent where required |
| 8 | Start | Recovery/incoming quorum; pause and start delayed change |
| 9 | Cancel | Current owners; cancel pending recovery |
| 10 | Finish | Recovery/incoming quorum after delay; replace owners, disable grants |
| 11 | Allocate | Owner; target address + datum hash + exact quantity |

Continuing transitions consume the current authenticated state and produce the expected successor; stale output reference/version/nonce cannot authorize another spend. Configuration/owner-control changes increment version as defined by the transition; every successful continuing transition advances nonce. Pending recovery permits only Cancel/Finish. The Guard is not a second balance ledger: it carries required Create/Configure validation through its script credential and reference witness. Preprod needs its published unspent reference script and registration.

ContractsLibrary `0.2.0` is substantively composed in [composition.ak](../../../on-chain/lib/v2/core/composition.ak): marker resolution/mint/burn, threshold member signatures, fee caps, allow/deny recipient logic, hidden outflow and allowed asset checks. This reuse is not an audit claim.

## Payroll

[Validator](../../../on-chain/validators/v2/payroll.ak) uses the `LOCK` NFT and [Lock schema](../api/schemas.md). Spend actions are Claim constructor `0` and Complete constructor `1`. Mint actions create/burn the lock marker. No early cancellation action exists; the exported `buildCancelAtBoundaryDraft` delegates to Complete at the end boundary, paying all remaining entitlement to the beneficiary. It does not seize vested funds. Partial claims require the beneficiary, final completion has beneficiary/locker authorization rules and reserve return to the first sorted locker owner.

## Rewards

[Validator](../../../on-chain/validators/v2/rewards.ak) and [codec](../../../off-chain/rewards/src/codec.ts) define pool marker `575032` under the campaign's own policy. The attestor verification key is a parameter; its hash appears in pool state. Redeem verifies entitlement, beneficiary and remaining amount, inserts a nullifier and preserves reserve; Revoke inserts a blocked nullifier; Close pays the prescribed owners after expiry and burns the marker. Used/revoked capacity is bounded; no unbounded campaign history is stored in the datum.

## Governance

[Validator](../../../on-chain/validators/v2/governance.ak) and [codec](../../../off-chain/governance/codec.ts) bind the proposal digest and expiry to the exact core transition context. Duplicate/nonowner signatures do not count. Rotation invalidates old context; recovery freezes normal spending. Organization API proposal records use a separate database representation and cannot replace the on-chain governance envelope.

No V0.1 in-place upgrade is provided. Independent owner exit then new V2 funding is the migration path. See [security](../security.md), [accounting](accounting.md) and [generated interfaces](../developer/interfaces.md).
