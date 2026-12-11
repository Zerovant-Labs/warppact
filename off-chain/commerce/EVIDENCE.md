# E03 compatibility observations

Checked 2026-12-10 UTC, read-only E03-T01. No payment payload was sent; no signing, `/verify`, `/settle`, deployment or public transaction was performed.

## Hosted advertisement

Command (exit 0 after sandbox network approval):

```sh
curl -sS --max-time 20 --max-filesize 65536 -D /private/tmp/wp-e03-supported-headers.txt -o /private/tmp/wp-e03-supported.json https://x402.preprod.cardanofoundation.org/supported
```

HTTP 200, server Date `Thu, 10 Dec 2026 18:40:05 GMT`. Exact response bytes (no trailing newline), SHA-256 `e3502c9a0c2daab17926acf433e4ef8cb09ca98e791bdf9b0613b634e0e3bb86`:

```json
{"kinds":[{"x402Version":2,"scheme":"exact","network":"cardano:preprod","extra":{"assetTransferMethods":["default","masumi","script"],"areFeesSponsored":false,"l1Confirmations":{"maximum":20,"minimum":0}}}],"extensions":[],"signers":{"cardano:*":[]}}
```

|Capability|Disposition|Evidence limit|
|---|---|---|
|v2 exact Preprod default profile|Advertised supported|GET `/supported`; no payment verified|
|ADA under that profile|Documented by pinned scheme/source|Not specifically enumerated in hosted response; no live ADA verdict|
|Client adapter for signed transaction plus input nonce|Locally supported with pinned SDK|Canonical wallet fixtures only|
|Script-recipient transfer method|Advertised supported|Not evidence of a script-funded payer|
|Hosted script-funded payer|Unknown|Requires separately authorized E03-P|
|Hosted complete ledger-validation hook|Unknown|Not advertised by `/supported`|
|Script-funded payment and resource delivery|Not tested|Requires E03-T03; G4 remains open|
|Built-in facilitator without additional validator handling script spends|Unsupported by inspected source|Explicit fail-closed branch; hosted configuration unknown|

## Primary-source checks

- [Pinned Cardano SDK client](https://github.com/x402-foundation/x402/blob/6323ec74c85607e706e0722dd294365a7fb57768/typescript/packages/mechanisms/cardano/src/exact/client/scheme.ts), commit `6323ec74c85607e706e0722dd294365a7fb57768`. Read through raw source and compared installed 2.26.0 declarations/implementation. `buildAndSignPaymentTransaction` returns `transaction` base64 and `nonce`; the client does not broadcast. License in installed package: Apache-2.0. Context7 returned current main material rather than an exact-version guarantee; the pinned source and installed files control this implementation.
- [Pinned facilitator verification](https://github.com/cardano-foundation/cardano-x402-facilitator/blob/2e1c2fa981fe0fd92d64cc4b185188e600c1d183/docs/verification.md) and [implementation](https://github.com/cardano-foundation/cardano-x402-facilitator/blob/2e1c2fa981fe0fd92d64cc4b185188e600c1d183/src/main/java/org/cardanofoundation/x402/facilitator/service/verification/ExactCardanoScheme.java), commit `2e1c2fa981fe0fd92d64cc4b185188e600c1d183`. Both fetched read-only. Java file SHA-256 `7da07c87663019bccff1d0dee3e67b239eb81c9242a697f4a1ac01b84d777de1`. Script nonce ownership needs an explicit script witness. `checkPhase1` treats script-owned inputs/non-plain bodies as advanced and refuses when `phase1Validator` is absent. A full ledger-validation hook is required, not only execution-unit estimation. HTTP 200 from `/verify` would still require semantic `isValid=true`.
- [Open dependency disposition](../../planning/decisions/F0-dependencies.md): nested Zod input handling remains mitigated by bounding and closed profile checks before SDK parsing. No dependency changed. Recheck reachability before E03-P and release.

Hosted implementation/deployment revision is unknown. Source inspection and network advertisement do not establish hosted runtime configuration. Only an authorized real signed script-payer probe can resolve that; only a separately authorized settled purchase with canonical confirmation and matching resource bytes can qualify G4. No fallback signer or weakened ledger policy is permitted.

## T02 local fixture evidence — 2026-12-11

Implemented the actual 402/proof/resource HTTP exchange, SQLite claims and immutable resource persistence against explicit canonical wallet/local verifier adapters. T02 task suite currently passes 23 tests including two legacy-migration subtests, zero skipped. Tests exercise actual process death after durable commit, restart, exact paid bytes, conflicting claims, verification refusal, transport loss, transient provider evidence, mempool and shallow confirmation, late replay, delivered/denied rollback, malformed resource and streaming size/redirect refusals. This is local fixture evidence only, not public settlement or WarpPact ledger execution.

Fresh independent source review identified transient `isValid:false` failures being treated as permanent refusal and rejection of valid `confirmations:-1` mempool evidence. Both were reproduced in failing regressions and fixed. A separate denied-then-rollback regression was reproduced and fixed. Confirmed proof retirement preserves replay metadata; legacy migration initially retained raw bytes in old main-file pages under WAL, reproduced by disk inspection, and now checkpoints on startup. A confirmation-depth mutation failed its regression; original source was restored and rebuilt. No test was weakened or skipped.

Additional primary sources checked: [facilitator API at the selected commit](https://github.com/cardano-foundation/cardano-x402-facilitator/blob/2e1c2fa981fe0fd92d64cc4b185188e600c1d183/docs/api.md), [Node 22.22.0 SQLite](https://nodejs.org/download/release/v22.22.0/docs/api/sqlite.html), and [SQLite locking](https://www.sqlite.org/pragma.html#pragma_locking_mode). Official API conventions distinguish verification verdicts from transport failures and settlement-pending responses from successful payment. Pinned installed SDK declarations/source were checked for transaction-body hash, nonce-input and validity extraction. No dependency upgrade was applied.

T02 Strict, dependency registration and final integrated acceptance remain required before its merge. The initial fixture HTTP run failed because sandboxed listeners were denied; the approved loopback-only rerun passed. No Yaci process or public endpoint was used by these T02 tests. E03-P and T03 remain separately gated and unexecuted.
