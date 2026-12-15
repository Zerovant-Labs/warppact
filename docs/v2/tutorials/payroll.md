# Payroll funding and beneficiary claims

Northstar owes a contractor 10 tADA over a four-hour illustrative vesting period, with a one-hour cliff. Payroll terms and all identifiers in [examples.mjs](../examples.mjs) are synthetic. A real business schedule uses agreed timestamps and an owner-authorized funding transaction.

1. Set a valid Lock with `total:"10000000"`, `claimed:"0"`, beneficiary key hash, locker owners, exact ADA asset, start/cliff/end and a separately measured reserve. Empty `steps` chooses linear vesting; installments must be sorted and sum to total.
2. Use consent helpers to bind the contractor's acceptance to exact terms and network before funding. A metadata record is not consent or a funded lock.
3. Derive the payroll script from genesis/seed and construct `buildCreateLockDraft` with actual fee/collateral UTxOs and protocol parameters. For treasury funding use `buildCoreAllocateCreateLockDraft` / `createPayrollTreasuryAdapter` with the appropriate injected dependencies. Owners inspect and sign the draft; submit through the chain adapter and observe the lock marker/value.
4. At two hours, `computeClaimableAt(lock, timestampString)` returns 5 tADA claimable if nothing was claimed. `computeVestedAt` accepts a bigint time. Neither calculation submits a claim.
5. The beneficiary builds/signs `buildClaimDraft` for at most claimable value and pays external transaction costs. After confirmation record the new claimed value and remaining locked funds.
6. At the end, build Complete/final claim, pay the remaining beneficiary entitlement, return reserve to the defined locker path and burn the LOCK NFT. `buildCancelAtBoundaryDraft` aliases completion; it is not early cancellation.

The SDK payroll metadata page calls currently target unregistered extended organization pages. Use source module interfaces and chain adapters for this workflow; do not represent an SDK `upsertLock` success as funding. [Payroll exports](../../../off-chain/payroll/index.ts) and [sequence](../architecture.md#payroll-funding-and-claims).

Release evidence verifies a separate Preprod CreateLock/3 tADA Claim drill. This tutorial's schedule, completion and consent variants are not claimed as live Preprod evidence.
