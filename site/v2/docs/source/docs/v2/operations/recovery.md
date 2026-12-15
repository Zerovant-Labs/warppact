# Observation, reconciliation and recovery

## Routine operation

Monitor readiness separately from liveness: observer genesis, lag, provider disagreement, confirmation depth, pending operation age, outbox acknowledgments, per-vault reservation totals and SQLite durability. A process can answer health while writes are blocked. Default observer lag threshold is 120 slots and configured confirmation depth is 3 blocks; those are prototype settings, not finality guarantees.

When a transaction outcome is ambiguous, retain its transaction ID, signed attempt, consumed reference, validity bounds, operation key and reservations. Observe the same transaction through independent sources. Only conclusive rejected/expired-unspent/conflicting outcomes permit the implementation's defined retry path. Do not make a new intent UUID to resolve an unknown payment.

Projection relays acknowledge event versions, preserve delivery history and journal attribution, and rebuild on canonical rollback. `/internal/blocks` advances canonical context; `/internal/rollback` accepts an internal service credential at appropriate network scope. An agent cannot write these projections directly. Source [observer](../../../off-chain/engine/src/v2/observer-main.ts) has only `/health`, `/readiness`, `/tx/{tx}`; web proxy allowlisting additional paths does not create observer endpoints.

## Incident procedure

1. Suspend incoming execution or stop the gateway. Preserve logs with secrets redacted and retain all stores/keys; do not delete pending operations.
2. Snapshot consistent SQLite files/WAL and matching configuration. Record source/registry/manifest versions.
3. Query an independent synced node for consumed references, transaction validity and canonical outputs.
4. Repair/rebuild projections from canonical evidence. Keep orphaned/delivered history; classify unresolved cases as reconciliation-required.
5. Verify reservations and signed attempts before resuming queues. A Git rollback cannot undo a ledger payment.

## Independent owner exit

No gateway or delegate cooperation is needed for an ordinary owner withdrawal/close when the owner quorum and fee inputs remain available. Source [recovery.ts](../../../off-chain/sdk/src/v2/recovery.ts) exports `buildOfflineRecoveryPlan` and `createDirectRecoverySession`. `recovery-plan` emits a plan, not a signed transaction or guaranteed payout.

```sh
node off-chain/sdk/src/v2/cli.ts recovery-plan --input ./recovery-input.json
```

The input type `OfflineRecoveryInput` includes deployment/account manifests, an independently verified `Read`, signer key hash, owner destination, mode and timestamp, plus withdrawal/new-owner fields when needed. Modes: `withdraw`, `close`, `recovery_start`, `recovery_finish`, `recovery_cancel`. See [exact generated type](../developer/interfaces.md). The release manifest JSON is a release evidence record; do not assume it is already the SDK's `DeploymentManifestV2` format. Validate/adapt public deployment and account data through the exported schemas.

Check genesis, parameterized script hash/address, current marker UTxO/datum, owner quorum, fee destination, reserve return, fees/collateral, validity and expected burn. Sign in an owner-controlled wallet, assemble only matching body witnesses, submit through the independent node/session and observe at the required depth. Never give owner secrets to an agent MCP server.

Ordinary owner exit and delayed recovery are different. Recovery Start requires configured recovery/incoming authorization and pauses the account; current owners may Cancel; Finish needs the delay and required signatures. The default recovery delay helper is seven days, but inspect the actual datum's configured delay. No recovery group means no lost-key recovery guarantee.

[Preprod evidence](../../../release/v2/preprod-evidence-v2.json) records gateway-off Withdraw/Close. Full delayed-recovery live Preprod coverage and automated backup restore drills remain unverified. [Sequence](../architecture.md#independent-owner-recovery).
