# Rewards and campaigns

A campaign associates business metadata with a funded on-chain reward pool. A pool binds owners, an attestor key, exact asset, remaining quantity, end time, used/revoked nullifiers and ADA reserve. The validator parameters bind genesis, unique seed and attestor verification key. Pool marker asset name is `575032` (`WP2`).

Owners create/fund the pool directly or through the treasury bridge. An attestor signs a reward entitlement bound to network/pool, event, beneficiary, quantity and expiry. Redemption requires the specified recipient's authorization and a valid attestation; it cannot exceed remaining pool value or either expiry bound. The nullifier derives from pool ID, event and beneficiary key, so repeating the same entitlement cannot pay again.

Used and revoked sets are bounded by the pool capacity checks (32 reward slots). Attestors cannot change pool owners or mint unlimited pool principal. Owners can revoke an unused entitlement hash; pool closure has expiry/owner and payout checks. Reserve is not reward budget.

The SDK `rewards.upsertPool` records metadata, and `validateRedemption` validates a preview. For chain operations use `buildCreatePoolTx`, `buildRedeemTx`, `buildRevokeTx`, `buildClosePoolTx` or the `createRewardsOrganizationBridge` source interface. There is no registered generic agent campaign administration API.

[Local/devnet evidence](../../../release/v2/release-status.md) covers reward behavior. Live Preprod rewards transactions are `NOT_RUN`; campaign pages and synthetic demos must not be presented as live settlement. [Tutorial](../tutorials/rewards.md), [sequence](../architecture.md#reward-creation-and-redemption), [source exports](../../../off-chain/rewards/src/index.ts).
