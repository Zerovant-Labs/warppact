# E03 commerce profile

WP-PLAN-R2 / V1 1.0.0. Implements the profile in [canonical interfaces](../../planning/05-INTERFACES.md), without changing financial authority. The approved root lock supplies `@x402/core` and `@x402/cardano` 2.26.0. No dependency upgrade is included.

Only x402 v2 `exact`, `cardano:preprod`, `lovelace`, `extra.assetTransferMethod=default`, `maxTimeoutSeconds=120` and `extra.confirmationPolicy.l1Confirmations=1` are accepted. The configured key-controlled merchant address and integer price must match exactly. No native asset, alternate network, Masumi or script-recipient flow is enabled. Script-funded payer compatibility remains a separate gate.

`parsePaymentRequired` limits the base64 header to 16 KiB before decoding, requires canonical padded base64 and valid UTF-8, uses the V1 duplicate-key/depth-limited JSON parser, and checks closed envelopes, exactly one requirements object, fixed resource URL, fixed price/address, and closed extra/policy fields before invoking the x402/Zod schema. Unknown extensions and altered requirements are refused. This preserves the mitigation required by the open F0 dependency audit; it does not resolve that audit globally.

`createQuote` constructs a deeply frozen quote with a finite 120-second expiry. Validation rejects expired terms and expiry beyond the profile horizon. T02's merchant store adds durable purchase identity, immutable resource bytes and quote replay across restart. A caller must preserve the original quote and cannot extend an existing purchase by constructing another quote. See [reference merchant contract](README.md#reference-merchant-contract).

`buildPaymentPayload` wraps one already signed canonical `SignedAttempt` in the actual pinned `ExactCardanoScheme`. Its SDK signer adapter returns the same CBOR as padded base64 and the consumed account input as nonce; it does not construct, sign or submit another transaction. The wallet engine remains responsible for body hash, inline script witness, transaction validity interval, costs, policy and ledger construction. Only the facilitator may broadcast commerce transactions. No success here proves that the synthetic fixture CBOR is ledger-valid.

`preparePurchase` exercises the SDK build/sign interface against the injected canonical `WalletPort`, checking price ceiling, preview, input, quote expiry and returned attempt. It is preparation tooling for an explicitly invoked operator probe, never a gateway retry loop. A production gateway must durably store its quote and signed attempt before calling commerce `pay`; ambiguous outcomes retain that original transaction identity. No new public probe or signer invocation is authorized by importing this package. The `startLive` entry still fails closed until real commerce configuration is implemented and its gates pass.

Read-only checks and source pins are in [EVIDENCE.md](EVIDENCE.md). Run fixture acceptance after building:

```sh
npm run build --workspace @warppact/commerce
node --test verification/E03/E03-T01.test.mjs
```

These deterministic tests use the explicit `@warppact/v1/testing` wallet fixture. They do not call a provider, facilitator, signer or public chain. D11 Commit checks apply to routine commits; a commerce PR additionally needs Strict before merge in an exclusive physical-host devnet window. E03-P requires verified T01/T02/E02-P and separate lead authorization; E03-T03 requires T02/E03-P/G2 and public-operation authorization. No x402 settlement or delivery gate is claimed by T01.

T02 fixture acceptance additionally runs `node --test verification/E03/E03-T02.test.mjs`. It calls actual loopback merchant/facilitator HTTP services and contracted test-only chain/verifier adapters. SDK transaction inspection is available through the pinned `decodeCardanoTransaction` API, but the canonical synthetic CBOR fixture uses an explicitly injected fixture inspector. Neither that inspector nor an HTTP advertisement establishes hosted script-payer support. Non-fixture factories and public endpoints remain disabled; future native Strict requires an explicit coordinated lead window.
