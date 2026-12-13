# Business workflow tutorials

The examples use a fictional business, Northstar Research DAO. Amounts are illustrative exact base units, never evidence of real payroll or customers. Use devnet first. Preprod requires separately funded test identities, matching providers and owner authorization. Mainnet is unsupported.

1. [Treasury and departments](treasury.md): enroll, allocate principal and reconcile internal transfers.
2. [Agent spending](agents.md): provision a narrow identity, preview/pay with one durable key and inspect receipt.
3. [Payroll](payroll.md): agree vesting terms, fund a lock and claim as beneficiary.
4. [Reward campaign](rewards.md): create a pool, attest an entitlement and reject repeat redemption.
5. [Governance](governance.md): propose, approve and distinguish a database record from chain execution.

[Shared executable examples](../examples.mjs) validate schemas, SDK request construction and pure calculations without submitting funds. Financial builder tutorials identify explicit owner/beneficiary signatures and injected provider requirements. They do not invent one-command administration APIs where the runtime has none.
