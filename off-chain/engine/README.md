# WarpPact wallet engine

Owner E02, WP-PLAN-R2. E02-T01 implements `createWalletEngine({provider, signer, descriptors, clock})` as the canonical `WalletPort`. It reads marker-bearing account outputs, decodes V1 typed Plutus Data, calculates integer principal and remaining authority, and produces direct or supplied-quote previews. Account reads report `reserved: null`: gateway reservations are outside this chain view.

`AccountProvider` extends the shared provider health port with `snapshot(descriptor)`. Its snapshot must be a coherent, complete account query at `point`; `canonical` reports whether that point belongs to the canonical branch, and each output's `depth` counts inclusion as one. Noncanonical reads are stale, depth below two is pending, and both disable previews. Transport failures and malformed container responses fail closed. No provider credentials or raw exceptions are returned.

Descriptors are trusted operator inputs at this stage, validated structurally and matched to the provider's network/genesis, exact marker and enterprise script address. This does **not** reproduce a script hash from a real blueprint. Script derivation, actual chain adapters, protocol-parameter/minimum-output checks, unsigned builders and witness validation remain T02/G1 integration work. `decodeDatum` consumes the canonical V1 `Data` shape; raw ledger CBOR decoding is an adapter responsibility.

The signer port is narrow (`DelegateSigner` is the canonical `authorizePay` signature), injected separately from the provider, and may be null. T01 never calls it: transaction methods refuse with `PROVIDER_UNAVAILABLE` until T02 supplies verified construction/body checks. `buildPay` already rereads the account and refuses expired or changed-input previews. `startLive` also remains unavailable. No fixture is imported by production code, no transaction is broadcast, and no real-chain result is claimed.

Preview `feeUpper=2000000` and `collateralUpper=5000000` are external operating limits in lovelace, not cost estimates or principal deductions. Actual fees, collateral return, reserve sizing, validity intervals and merchant minimum output require T02 and later live acceptance. Quote expiry and mandate expiry bound the preview; quote authenticity/resource routing belongs to commerce.

Run `node --test verification/E02/E02-T01.test.mjs` from the root. It compiles the shared contracts and engine, then executes deterministic F0 vectors through injected test ports. The synthetic script-address vector was derived from F0's dummy hash with installed Mesh core-cst 2.0.1 `scriptHashToBech32(hash, undefined, 0)`; it is never a deployment address. Browser exports remain limited to the existing safe canonical helpers.

Sources: canonical [financial protocol](../../planning/04-FINANCIAL-PROTOCOL.md), [V1 contracts](../../planning/05-INTERFACES.md), and [Node 22 assertions](https://nodejs.org/docs/latest-v22.x/api/assert.html). Context7 served Node 22 current docs and Mesh v2.0.0 (nearest indexed release); the address helper was additionally inspected/executed in installed 2.0.1. No dependency or shared schema changed.

Status note: the paragraphs above describe the E02-T01 state. E02-T02 (builders, owner witness assembly, recovery, observation) is recorded in [`planning/progress/E02.md`](../../planning/progress/E02.md). E02 tests consume the published G1 `blueprint/warppact-v1.json` pinned to SHA-256 `ed71b822…baae`. Identity is derived only through pinned Aiken 1.1.24 `blueprint apply`; Mesh `applyParamsToScript` yields different hashes. The applied script is attached inline in V1 and reference inputs are refused.

## E02-P delegate signer backend: integration requirements

Prepared, **not implemented**. Real E02-P work waits for E07-D acceptance. Nothing here changes a shared V1 type.

**Placement.** E02 implements `createDelegateSigner(config)` in `off-chain/engine/src/signer.ts`, an E02-owned registry path, and exports it from the engine entry point. It returns E04's `SignerBackend`, which is `Pick<WalletPort,'authorizePay'>` and resolves to the V1 `SignedAttempt` `{txId, signedCborHex, inputRef, validToSlot}`.

**Wiring, owned by E04-T02:**
- The signer process runs `startSignerWorker({socketPath: WP_SIGNER_SOCKET, secret, accounts, backend: createDelegateSigner(...)})` as its own OS user.
- The gateway runs `createEngineRuntime({..., signer: createSignerClient({socketPath, secret}), delegateFunds: {feeRefs, collateralRef}})`.
- The IPC secret and the pool references reach both processes out of band, never through an agent route.

**Configuration** (signer process only):
- `keyFile`: the path in `WP_DELEGATE_KEY_FILE`, read only inside the signer.
  - Format: a cardano-cli TextEnvelope of type `PaymentSigningKeyShelley_ed25519`, whose `cborHex` is `5820` followed by a 32-byte seed.
  - Refuse to start unless the file is a regular file owned by the process user with mode 0600, and blake2b-224 of the derived verification key equals each configured account's delegate key hash.
  - Neither the key nor its path ever appears in output, errors, logs or the agent context.
- `accounts`: per account ID, the script hash and enterprise script address, delegate key hash, granted merchant address and policy expiry. They come from the deployment manifest descriptor and the owner's Set grant. This is the same set as the worker's `accounts`.
- `pool`: the same `feeRefs` and `collateralRef` as the gateway's `delegateFunds`. The operator funds the pool with at most 10 ADA in total and no automatic refill.
- `era` (zero time, zero slot, slot length) and `clock`.

**Checks before signing.** These use only the draft and preview bytes, with no provider. Any failure refuses with `SIGN_DENIED`, or `STALE_STATE` for expiry.
1. **Request:** draft and preview parse; the account is configured; `draft.inputRef` equals `preview.stateRef`; the preview has not expired; the asset is `lovelace`.
2. **Body identity:** blake2b-256 of `bodyCborHex` is the transaction ID, and `unsignedTxCborHex` embeds that body unchanged. The phase-2 valid flag is set and there are no vkey witnesses.
3. **Witness set:** only `plutus_v3_scripts` and `redeemers`, with exactly one V3 script whose hash is the account's script hash.
4. **Body fields:** exactly `inputs`, `outputs`, `fee`, `ttl`, `validity_start_interval`, `script_data_hash`, `collateral`, `collateral_return`, `total_collateral` and `required_signers`. A `network_id`, if present, must match. No mint, certificates, withdrawals, reference inputs, votes, proposals, donation, treasury value or auxiliary data.
5. **Inputs:** the state reference plus a non-empty subset of `pool.feeRefs`. Collateral is exactly `[pool.collateralRef]` and is not also a normal input.
6. **Required signers:** exactly the delegate key hash.
7. **Redeemer:** exactly one Spend redeemer, at the state input's sorted position. Its data is V1 `actionData({kind:'Pay',amount})`; for 3 ADA that is the G1 vector `d87b811a002dc6c0`.
8. **Outputs:**
   - Output 0 is the account script address holding lovelace plus exactly one marker (policy H, name `5750`), with an inline datum and no script.
   - Output 1 is the preview's `payTo` holding exactly `preview.amount`, with no assets, datum or script.
   - At most one more output, ADA-only, to the delegate enterprise address.
   - Nothing else.
9. **Costs:** `fee` ≤ min(2 ADA, `preview.feeUpper`). `total_collateral` ≤ min(5 ADA, `preview.collateralUpper`). The collateral return goes to the delegate enterprise address and is ADA-only.
10. **Validity:** `ttl` equals `draft.validToSlot`, and its slot time is no later than the preview expiry or the granted policy expiry.

**Left to the ledger, not the signer:**
- The successor datum transition and principal, enforced by the validator.
- Input values and minimum UTxO, enforced by the ledger.

Because outputs are restricted (checks 5 and 8) and the ledger balances value, the delegate pool can lose at most the fee, or the collateral if phase 2 fails. That bound needs no provider.

**Signing:**
- Ed25519 over the 32-byte body hash.
- Add exactly one vkey witness, leaving the body bytes, script and redeemers byte-identical.
- Return `{txId, signedCborHex, inputRef: draft.inputRef, validToSlot: draft.validToSlot}`.

The worker re-checks `inputRef` and `validToSlot`, and the engine's `authorizePay` re-verifies the signed bytes. **Recommended, pending a lead decision:** an in-memory refusal to sign a second, different body for the same `inputRef` while the first attempt is open. This is defence in depth behind the gateway's unique open-attempt index.

**Executable reference:**
- `payDraftFacts` in `verification/E02/fixtures.mjs` decodes these facts from a draft alone.
- The preparation cases in `verification/E02/E02-P.test.mjs` assert them on a synthetic unsigned draft, evaluated by Aiken against the published script.

**E02-P will add, in order:**
1. Synthetic-key unit cases, where each mutated check is refused.
2. A loopback worker-and-client round trip with a synthetic key and account.
3. The real seam, using the operator's key file, only on the authorized host after E07-D.
