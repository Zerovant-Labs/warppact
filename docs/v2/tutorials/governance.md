# Multisig approvals and execution

Northstar wants a 2-of-3 owner treasury decision. Organization membership controls who may propose/vote in the coordinator UI; the script's owner keys and threshold control financial authority. A finance user account is not itself a valid owner key.

1. Read the authenticated governance vault state, consumed reference, version and nonce; choose an action and finite expiry.
2. Record a proposal with `governance.createProposal`. The organization service generates a database coordination digest and canonical-JSON hex `unsignedBody`. Do not hand that field to a wallet as if it were ledger transaction CBOR.
3. Record eligible vote witnesses through `governance.castVote`. Repeated keys must not inflate quorum; stale/expired context must fail. `governance.executeProposal` marks the approved database record executed and may invalidate competing metadata records; it does not submit a transaction.
4. For financial execution use `createGovernanceCoordinator` with a real treasury/chain adapter. Build the actual governance envelope using the codec's network/ref/version/nonce/action/expiry digest, obtain distinct matching owner signatures, and submit the signed transaction through the configured adapter.
5. Independently observe canonical inclusion and reconcile actual outputs. A database `executed` label without a transaction/chain point is not settlement evidence.
6. After rotation or Configure, discard stale proposal context and collect fresh approvals. Rotation requires the source-defined current/incoming/recovery consent rules. Test below-threshold, duplicate-signer, wrong-genesis and expired proposals on devnet.

[Governance source](../../../off-chain/governance/index.ts), [proposal API source](../../../off-chain/org/src/base/projection.ts), [sequence](../architecture.md#multisig-approval-and-execution). Local/devnet support exists; live Preprod governance and parameterized publication size are unverified.
