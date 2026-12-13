Urgent L3 handoff: operator is pausing further execution on human request due to the remaining session limit.

Confirmed on BOTH independent sources:
- Normal-key signer funding: ca33cd8d567af889ad60263e0fbeaeec2d0bdcaee28af8fb6818d86dd26b6424, observed depth 26. No resubmission.
- Guard reference publication: 68b8563514a769441d896c3423eeb7e42f7cebebde2254e9e80d38deb99117c3, observed depth 3, reference output #0. Deposit 32156910 lovelace; fee 485293 lovelace.
- Guard stake registration: fadbed5d789c02212d116fdf6b66a089b1e897afc4f6036bbd39792d82267b4d, observed depth 3. Registration deposit 2000000 lovelace; fee 165765 lovelace.
- Parameterized core publication: 30b761e7e66d890d4feb25c2637e153de5507d6c8fd291e3ff0a96dc34e6a1e4, observed depth 4, reference output #0. Deposit 67723030 lovelace; fee 848381 lovelace; actual signed size 15750 bytes, below 16384.

Current blocker: preview create on accepted application base f113a38c72cd0de2dde37f73c096d5733a7f1a7b failed before signing/submission:
code=POLICY, reason=EX_UNITS_EXCEEDED
"Script execution units exceed limits or evaluation failed: script evaluation failed: Invalid EvaluationResult key"
This wrapper error does NOT establish measured execution-unit exhaustion. The concrete observed failure is evaluation-response key parsing. Please have the provider/settlement owner inspect the real Blockfrost EvaluationResult format, including the new guard withdrawal redeemer. No Create transaction was signed or submitted, and no collateral was consumed.

Derived vault information below is NOT a created/live vault; do not treat Create as confirmed:
```json
{
  "account": "14363902ee9bd53e394461adc6c34fb7657694244c17781e3337d71b",
  "seedRef": "ca33cd8d567af889ad60263e0fbeaeec2d0bdcaee28af8fb6818d86dd26b6424#0",
  "genesis32": "162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86",
  "initialOwnersHash32": "d25104f2fa04d1e5631081ffe0fa13e8d3536b92d759478dbc37926decedb99d",
  "referenceScriptRef": "30b761e7e66d890d4feb25c2637e153de5507d6c8fd291e3ff0a96dc34e6a1e4#0",
  "guardReferenceScriptRef": "68b8563514a769441d896c3423eeb7e42f7cebebde2254e9e80d38deb99117c3#0"
}
```

Pending state: null. Existing actor keys and signed publication bytes remain only on the Mac under ~/.config/warppact/v2-l3/live, mode 0600. No secrets are in this comment or repository.

All prior Koios live-shape findings remain relevant: unsupported _outputs flag, absent top-level valid_contract, nested output address. Operator-local compatibility verifies validity from Koios's hash- and block-matched on-chain CBOR, retains independent comparison, and has four passing tests. Application code was not edited by the operator. A 31-slot divergence was allowed to recover naturally; no threshold was relaxed.

Next action: fix/verify the real evaluation response parsing, send accepted SHA, then resume a fresh Create preview with human approval. Fund, Configure, Pay, negative checks, gateway/x402, revoke and recovery remain NOT_RUN. Preserve the existing seed/reference/collateral outputs and do not create another funding or publication transaction.

Evidence lives in planning/v2/evidence/l3-host/runs/live-preprod on ops/v2-l3-host. The final checkpoint with registration/core confirmations and this blocker will be pushed immediately after this notice.
