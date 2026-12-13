# Latest operator status

Paused after the human requested immediate Lead handoff. No signed transaction
is pending. Application base: `f113a38c72cd0de2dde37f73c096d5733a7f1a7b`.

Both-source confirmations:

- Signer funding `ca33cd8d567af889ad60263e0fbeaeec2d0bdcaee28af8fb6818d86dd26b6424`: depth 26.
- Guard publication `68b8563514a769441d896c3423eeb7e42f7cebebde2254e9e80d38deb99117c3`: depth 3; reference index 0.
- Guard registration `fadbed5d789c02212d116fdf6b66a089b1e897afc4f6036bbd39792d82267b4d`: depth 3.
- Core publication `30b761e7e66d890d4feb25c2637e153de5507d6c8fd291e3ff0a96dc34e6a1e4`: depth 4; reference index 0; signed size 15,750 bytes.

Create preview failed before signing or submission with `Invalid EvaluationResult key`.
The wrapping `EX_UNITS_EXCEEDED` code does not prove measured execution-unit
exhaustion. Lead must inspect the actual Blockfrost evaluation response format.
No Create collateral was consumed. The derived account is not a created vault.

Read [the complete handoff](runs/live-preprod/LEAD-HANDOFF.md),
[the exact preview failure](runs/live-preprod/create-preview-failure.json),
[public state](runs/live-preprod/state.json), and `status.json`.
Lead was notified on PR #89 immediately. All application edits remain Lead-owned.

Resume by fetching the accepted fix, preserving the existing signing keys,
seed, publication outputs and collateral, then preparing a fresh Create preview
for human approval. Do not repeat funding, publication or registration.
Fund, Configure, Pay, gateway/x402, revocation/recovery, payroll, USDM and
interviews remain NOT_RUN. Historical snapshots remain in their existing files.
