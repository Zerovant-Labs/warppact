# Reward campaign creation and redemption

Northstar allocates a 30 tADA pool for research contributions. The campaign attestor may authorize a 1 tADA entitlement for a particular event and recipient; it cannot spend more than the funded pool or change owners.

1. Prepare pool owners, attestor verification key/hash, unique seed, exact asset, remaining `"30000000"`, expiry, empty used/revoked sets and measured reserve. Derive the campaign instance with `deriveCampaignScript`.
2. Build `buildCreatePoolTx` or use `createRewardsOrganizationBridge` with actual treasury/chain dependencies. Owners sign funding; record the observed marker/state before issuing entitlements.
3. Use `signAttestation` with its exact exported fields and domain-bound network/pool context. Keep the attestor private key outside the agent API and repository. [Generated interfaces](../developer/interfaces.md) includes the exact attestation and transaction input types.
4. Recipient builds `buildRedeemTx` with the entitlement, recipient signer and fee/collateral inputs. Submit and observe: recipient receives 1 tADA; remaining reward principal becomes 29 tADA; reserve remains separate.
5. Attempt the same event/recipient redemption again in devnet. The same nullifier must reject without a second payout. Owners may revoke unused hashes; total used/revoked capacity is bounded.
6. After pool expiry, owners build Close and recover the prescribed remaining pool value/reserve. Preserve historical claims and internal treasury attribution.

The SDK `upsertPool` is a metadata helper targeting an extended page not registered by the current organization runtime; it is not an operational funding endpoint. Use source builders/adapters. There are no generic agent campaign-administration tools.

[Reward exports](../../../off-chain/rewards/src/index.ts), [sequence](../architecture.md#reward-creation-and-redemption). Live Preprod rewards are not run; this is a source-backed devnet workflow, not a completed live campaign claim.
