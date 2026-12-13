# Live Preprod operator run

Base: `80f62733a2dcba31f1b7f4bcced90b5c1dd0e2ca` or a later approved integration.
The updated partner handoff requires human confirmation before every submit.
No container commands are used.

The live two-provider check passed with the local Blockfrost.io Preprod key.
Genesis, tip and UTxO views agreed; readiness reported `writeAllowed: true`.
See `runs/phase2-80f6273/M02-live.json`. This is read/write readiness, not yet
proof of a completed live settlement or deliberate provider failover.

The new operator script uses the existing engine and validator builders. It
writes only under this evidence directory. Secrets, unsigned drafts, signed
transactions and the local approval socket stay under
`~/.config/warppact/v2-l3/live`, directory mode 0700 and files/socket mode 0600.
The saved provider key is read from the parent private directory and supplied
only to the Blockfrost adapter. Koios receives no Blockfrost credential.

The existing funded wallets use HD keys, whereas `createEd25519DigestSigner`
requires normal 32-byte Ed25519 keys. A preliminary internal funding step
prepares separate owner, sponsor and delegate keys compatible with that
interface. It preserves the original funded wallets and the merchant address.
The preliminary transaction requires the same human approval as every later
transaction.

From the isolated operator checkout, use the pinned Node 22.22.0 executable:

```sh
node planning/v2/evidence/l3-host/operator/v2-live-drill.mjs preview STEP
```

The preview process retains the exact engine instance and draft in memory.
It prints the action, inputs, outputs, fee, collateral, size and transaction
hash, then waits on a private local socket. This preserves the engine's role
checks without rebuilding the approved transaction in a second process.
Once the human approves that exact preview, submit it from a second terminal:

```sh
node planning/v2/evidence/l3-host/operator/v2-live-drill.mjs submit STEP EXPECTED_TX_HASH
```

Signing uses `engine.signDraft` and `createEd25519DigestSigner` for contract
actions. Plain script publication and stake registration use the existing
builder's key signer. The preliminary funding transaction uses the original
HD wallet. Every signed transaction is saved privately before a durable
submission record and the single submission attempt. Both providers must
observe at least three confirmations before the next chain step can run.

An expired unsigned preview is never silently rebuilt or submitted. Obtain
fresh approval for a fresh preview. A pending or ambiguous signed attempt
blocks new construction. Reconcile its existing hash rather than creating
another transaction. A missing signing key is never silently replaced.

For an already signed pending transaction, `operator/reconcile-v2-live.mjs`
performs read-only verification through both providers and compares every
confirmed output with the exact approved preview. It never signs or submits.
The observed Koios API compatibility is isolated in `koios-live-fetch.mjs`:
unsupported `_outputs` is removed, assets and scripts are requested explicitly,
nested addresses are copied exactly, and missing validity is obtained from
Koios's hash- and block-matched on-chain CBOR. No success flag is assumed and
the dual-provider comparator remains active. The application owner must carry
the equivalent fix into the main provider implementation.

Ordered steps:

1. `provision-signers`
2. `publish-guard`
3. `register-guard`
4. `publish-core`
5. `create`
6. `fund`
7. `configure`
8. `pay`
9. `reject-six` (off-chain refusal only)
10. Await the approved gateway integration and its payment.
11. `revoke`, then `reject-revoked` (off-chain refusal only).
12. `withdraw`, then `close`.

Do not close the vault before the gateway payment is complete. Revocation
also stays after that payment so the gateway drill has an active grant.
The script refuses Close while its recorded gateway confirmation is absent.
The gateway and merchant drill remain a later approved step, not a successful
outcome implied by the direct engine run.

The live mandate uses ADA only, one merchant, a 5 ADA payment cap, 25 ADA total
authority, and expiry at 2026-12-13 17:00 UTC. Fees use separate key-wallet
inputs, bounded at 2 ADA per transaction and 5 ADA collateral. Vault principal
funding is 100 ADA with a separate 20 ADA reserve. These are test settings,
not production recommendations. Script-reference deposits remain in the
sponsor-controlled publication outputs and are recorded separately from
vault principal and spending authority.

Live rows that have not run stay NOT_RUN. The initial script's later steps
are not validated by the preliminary funding preview alone.
