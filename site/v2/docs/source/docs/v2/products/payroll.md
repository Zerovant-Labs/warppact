# Payroll and vesting

Payroll funds immutable beneficiary-specific locks rather than giving agents general salary-transfer authority. The lock contains `id`, `lockerOwners`, `beneficiaryKey`, `asset`, `total`, `claimed`, `start`, `cliff`, `end`, `steps` and ADA `reserve`. Each lock uses a unique `LOCK` NFT (`4c4f434b`) and its own parameterized payroll validator.

A lock supports linear vesting or up to 32 strictly ordered installments whose quantities sum to `total`. Before the cliff nothing is claimable. For linear terms, vested value is integer `total × (t-start) / (end-start)` after the cliff, capped at total at end. For stepped terms, vested value is the sum of steps reached at `t`. `claimable = vested - claimed`.

## Lifecycle

1. Owners agree terms and obtain contractor consent using the domain-bound consent helpers before funding.
2. `buildCreateLockDraft` funds directly, or `buildCoreAllocateCreateLockDraft` integrates treasury allocation. Funding includes the lock reserve and external transaction costs.
3. The beneficiary signs a positive `Claim(q)` within claimable value. Partial claims preserve remaining locked value and reserve.
4. `Complete` pays the final remaining entitlement at the allowed boundary, returns reserve through the specified locker-owner path and burns the lock NFT.
5. `buildCancelAtBoundaryDraft` is an alias of Complete at the end boundary and still pays remaining entitlement to the beneficiary. Reinvestment needs separate beneficiary consent; neither is early employer clawback or automatic yield.

SDK `payroll.upsertLock` stores metadata; `computeVestedAt` and `computeClaimableAt` are calculations. Neither funds nor claims a payroll lock. Chain transaction builders are exported from the source module [payroll/index.ts](../../../off-chain/payroll/index.ts), which is not a separately published workspace package.

Preprod `CreateLock` and a 3 tADA `Claim` are recorded in [release evidence](../../../release/v2/preprod-evidence-v2.json). That does not verify every vesting, cancellation or reinvestment variant on Preprod. [Tutorial](../tutorials/payroll.md) and [sequence](../architecture.md#payroll-funding-and-claims).
