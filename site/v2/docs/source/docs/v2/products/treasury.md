# Treasury and departmental budget pools

A central treasury vault supplies separately controlled child vaults, payroll locks and reward pools. Departmental budgets combine allocated principal with ledger-enforced spending rules; a database department label is not a financial restriction.

`Allocate` is an owner-authorized action bound to an exact target address, datum hash, asset and positive quantity. The source principal decreases by `q`; it does not consume an agent purchase counter or accrue a purchase fee. Child policy does not inherit or enlarge source delegate authority. A new core child uses its own valid marker/state construction; payroll/reward adapters bind their own target datums and minimum-output reserves.

## Integration surfaces

- [Treasury service](../../../off-chain/org/src/treasury/service.ts) and [allocations](../../../off-chain/org/src/treasury/allocations.ts) coordinate typed builders and dependencies.
- [Payroll treasury adapter](../../../off-chain/payroll/treasury.ts) and [reward treasury bridge](../../../off-chain/rewards/src/integration/treasury.ts) build and reconcile allocated pools.
- SDK `treasury.proposeAllocate` creates an organization proposal record. The organization API does not submit the allocation transaction.
- Expense records classify operations. Journal legs and observer readback establish the accounting attribution; posting metadata does not move funds.

## Conservation and reporting

Central debit and child credit are two legs of one internal transfer. Consolidated business reporting must eliminate that transfer rather than count it as revenue and expenditure. Purchase payments, protocol fees, network fees, collateral loss and beneficiary claims remain separate categories. Do not sum a treasury's allocated value and the same value now held in a child as free funds.

Keep source and destination chain anchors, target datum hash, transaction ID/output index and reconciliation status. On a rollback, invalidate the affected projection and rebuild from the canonical common parent; never resolve a mismatch by creating another allocation automatically.

See [treasury tutorial](../tutorials/treasury.md), [allocation diagram](../architecture.md#treasury-allocation), [accounting](../protocol/accounting.md) and [reporting](reporting.md). Source code and devnet support exist; the release Preprod drill does not verify a complete live departmental workflow.
