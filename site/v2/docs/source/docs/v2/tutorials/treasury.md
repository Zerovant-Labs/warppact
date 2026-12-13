# Treasury management walkthrough

Northstar keeps 100 tADA principal in its central treasury and allocates 20 tADA to a research child vault, with separate ADA reserves and external transaction costs. These are illustrative values; do not derive deployed addresses from example hashes.

1. Start the [self-hosted services](../operations/self-hosting.md), obtain a trusted human session and create an API client against the organization API origin. `orgs.enroll({name:"Northstar Research DAO",network})` creates tenant membership, not a funded account.
2. Owners create/fund actual treasury and child accounts through core builders/CIP-30. Register confirmed manifests using `vaults.register(base,{account,type:"treasury",manifest})` and type `"child"` for the destination. Assign department managers using `orgs.members.assignVault`.
3. Persist a stable allocation UUID. Request a treasury allocation through the registered treasury endpoint with `{idempotencyKey,child,asset:{policy:"",name:""},q:"20000000"}` and the exact target address/datum hash/context when building execution. Department/pool records are metadata, not deposited funds.
4. The treasury service can call an injected Allocate builder/engine. The shipped API entrypoint does not provide `executionDeps`; its route registration alone is not working submission wiring. For actual execution, embed `createTreasuryRouter` with `createLiveTreasuryExecutionDeps` or use the separate reviewed owner builder, then sign in the owner wallet. Do not send an agent token to perform allocation.
5. Independently observe the transaction. Confirm allocation only from verified source/destination readback; retain the transaction/output and child datum attribution.
6. Review treasury accounting, history and internal-audit routes. Source principal is 80 tADA and child principal 20 tADA, before distinct reserves/costs. Consolidated principal is still 100 tADA; an internal allocation is not a purchase or new income.

`treasury.proposeAllocate` is useful for recording a proposal, but does not submit Allocate. Reuse its saved context only while the referenced state is current. On ambiguous submission retain the original transaction identity and reconcile; do not create a second allocation request.

Source: [treasury router](../../../off-chain/org/src/treasury/service.ts), [allocation inputs](../../../off-chain/org/src/treasury/allocations.ts), [diagram](../architecture.md#treasury-allocation). Complete departmental Preprod execution is not established by the core payment drill.
