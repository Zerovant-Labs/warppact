# WarpPact commerce

Owner E03, WP-PLAN-R2. T01 provides bounded profile parsing, immutable quote construction and a pinned SDK adapter. T02 adds a durable reference merchant, confirmation/replay, loopback HTTP and a canonical `CommercePort` client. See [profile and API behavior](PROFILE.md) and [actual compatibility observations](EVIDENCE.md).

Build with `npm run build --workspace @warppact/commerce`. Run `node --test verification/E03/E03-T01.test.mjs verification/E03/E03-T02.test.mjs` from the repository root. T02 uses ephemeral loopback HTTP ports and private temporary SQLite files; it starts no Yaci devnet and performs no public operation. Some sandboxes require permission for loopback listeners. Tests supply the explicit canonical wallet fixture and contracted local facilitator/chain adapters. The synthetic F0 CBOR is not ledger-valid evidence.

All T02 factories require explicit `mode:'fixture'`. `startLive` continues to fail closed. `createFacilitatorClient` accepts only an explicit HTTP `127.0.0.1` endpoint; hosted endpoints and redirects are refused. Actual script-funded verification/settlement remains gated by E03-P/T03 and separate operator approval. Root manifests, export maps, dependency pins and locks remain lead-owned.

## Reference merchant contract

`openMerchantStore(path)` requires an existing mode-0700 directory and creates a mode-0600 merchant-only SQLite database. Use the separate `WP_MERCHANT_DB` allocation, never the gateway DB. It holds one serving connection, WAL and FULL durability; a second serving handle fails closed. Schema v1 fixture stores migrate to v2 with preserved transaction claims. Confirmed or conclusively refused records retire signable bytes and checkpoint WAL while retaining transaction/input/validity/proof hashes and first-confirmation/delivery history. Startup also checkpoints interrupted retirement.

`createReferenceMerchant` receives this store, a canonical `WalletPort`, a `FacilitatorPort`, fixed merchant address/price/resource URL, a bounded protocol-parameter snapshot supplier and clock. It persists quote and exact resource bytes before issuing a 402. Stable intent keys always retrieve the original purchase and expiry; changing price or restarting never replaces an existing quote. A purchase and `(network,txId)` have one immutable proof claim. Transient verification and ambiguous settlement remain unknown. Once settlement begins, lookup observes the original transaction; it never signs or broadcasts a replacement. After rollback it withholds bytes and preserves history.

`createMerchantServer` returns a Node HTTP server; the operator binds it to `127.0.0.1` on the assigned merchant port (E03: 8534). It accepts one operator-paired bearer token, validates loopback peer/Host, rejects browser origins, duplicate sensitive headers and request bodies, and emits no-store JSON/resource responses. Keep the token outside agent-facing interfaces and logs. This is a single paired-client fixture topology, not a multi-tenant authentication service.

|Request|Response|
|---|---|
|GET `/reports/cardano-parameters`, Bearer token + UUIDv4 `Idempotency-Key`|402, standard `PAYMENT-REQUIRED` and JSON `{quote}`; quote/resource are already durable|
|Retry same GET with `PAYMENT-SIGNATURE` + `X-WarpPact-Purchase-Id`|200 exact resource bytes plus standard `PAYMENT-RESPONSE` and `X-WarpPact-Resource-Hash`, or 202 pending/unknown / 403 denied with JSON `{result}`|
|GET `/purchases/{purchaseId}`, paired token|JSON `{result}`; canonical `MerchantResult`, with verified bytes only when currently confirmed|

`createCommerceClient` implements canonical quote/pay/lookup for that fixed resource and paired session. Requirements are bounded and validated before SDK parsing, response bodies are streaming-bounded, and delivered bytes must match their SHA-256. A lost acknowledgement retains the same transaction ID. Replaying after quote expiry retrieves the original result rather than renewing the quote or constructing another proof.

The fixture facade translates the pinned facilitator `/verify` and `/settle` envelopes. HTTP 200 alone is insufficient; `isValid:false` evidence/provider failures remain unknown. Mempool evidence is accepted as pending but cannot release bytes: delivery requires successful canonical inclusion and one newer block, exact ADA amount and one matching merchant output. The store records verification and settlement intent before exposing bytes to the external adapter.

## E03-P probe runbook

**Status: prepared, not run, not authorized.** No step below may start before (1) the lead formally accepts E02-P and (2) the lead gives a separate probe and signing authorization. E03-T03 and G4 stay gated as in [the assignment](../../planning/execution/E03-X402-COMMERCE.md).

### Deadline and budget (lead directive D12)

- B03 cutoff: **H50 = 2026-12-12 14:00 UTC (19:30 IST)**, replacing H42. [Plan 11](../../planning/11-BLOCKERS-AND-FALLBACKS.md) still reads H42 until the lead records D12 there.
- Active probe budget: **4 hours**, hosted and self-hosted together. The clock starts at the first probe action after authorization. Record start and stop times; waiting for an approval does not count. The budget never extends H50, so using all of it means starting by 10:00 UTC (15:30 IST).
- Failure, or an exhausted budget: activate the [direct ADA fallback](#direct-ada-fallback) at once and record P0-07/G4 incomplete. Acceptance criteria do not change.

### Target and fixed terms

|Field|Value|
|---|---|
|Account|`preprod:34e38b24a09e7665458d89b346f8b6504f2218a0ad6f69747996cc3a.5750`|
|Merchant|`addr_test1vpdxugvjyzy20mlg5tegcv4afj47ht5esyaehuwm4nfaq5q4n47xz` (key hash `5a6e21922088a7efe8a2f28c32bd4cabebae99813b9bf1dbacd3d050`)|
|Price|**Lead must fix it.** Lovelace, at most the granted cap (A5 draft: 3000000, limit 10000000) and the live authority left after E02's Pay smoke. The E02 smoke plan uses 2000000; fixtures use 3000000|
|Terms|x402 v2, `exact`, `cardano:preprod`, `lovelace`, `default`, 120 s, `l1Confirmations: 1`|
|Resource|`report-v1`|

### Preconditions

1. E02-P accepted in the lead ledger, with its SHA and evidence, including the A5 Set naming this merchant and the delegate, confirmed at depth >= 2. A4 Create `0020803159ed74b069675986ea8c60160b475ab30469459fd31f569be6089c2a` is recorded confirmed in E02 progress; A5 is not approved as of 2026-12-12 07:04 UTC.
2. The mandate has not expired and will not before the probe (and later T03) ends. E02's prepared A5 step sets expiry to signing time + 48 h; confirm the value in the signed grant.
3. No unresolved earlier attempt on this account.
4. Recheck the [dependency conditions](../../planning/decisions/F0-dependencies.md). Run `npm ci && just build`.
5. A private directory outside the checkout: `umask 077; export P="$HOME/warppact-ops/e03p"; mkdir -p "$P"`. Files with signed CBOR stay there and are never committed, pasted or logged.

**What the authorization must cover:** `/verify` hands a fully signed, submittable transaction to the facilitator. Verify-only does not stop its holder from broadcasting it until `validToSlot` passes.

### Timing traps at release

From [the accepted signer](../engine/src/signer.ts) and [engine runbook](../engine/README.md):

- The signer answers `BUSY` for **241 s after every start**. Start it early and do not restart it.
- After E02's Pay smoke the fee and collateral references must be rotated by the operator, and the probe spends the successor account state.
- The signer refuses a different transaction on the same account input until the earlier one's `validToSlot` plus its clock margin (at most 120 s). A T03 attempt cannot be signed immediately after the probe.

### Step 1: hosted facilitator profile (no payload)

```sh
curl -sS --max-time 20 --max-filesize 65536 -o "$P/supported.json" -w '%{http_code}\n' https://x402.preprod.cardanofoundation.org/supported
shasum -a 256 "$P/supported.json"
```

Stop unless it is HTTP 200 and lists x402 v2 `exact`, `cardano:preprod`, `default`.

### Step 2: freeze resource and quote

`$P/snapshot.json` is a real Preprod parameter snapshot in the `ParameterSnapshot` shape of [src/delivery.ts](src/delivery.ts). The quote lives 120 seconds, so have step 3 ready first.

```sh
PRICE=<lead-approved lovelace> node --input-type=module <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {createParameterReport,createQuote} from '@warppact/commerce';
const P=process.env.P,report=createParameterReport(JSON.parse(readFileSync(P+'/snapshot.json','utf8')));
const quote=createQuote(randomUUID(),{payTo:'addr_test1vpdxugvjyzy20mlg5tegcv4afj47ht5esyaehuwm4nfaq5q4n47xz',amount:process.env.PRICE},BigInt(Date.now()));
writeFileSync(P+'/resource.json',JSON.stringify(report),{flag:'wx',mode:0o600});
writeFileSync(P+'/quote.json',JSON.stringify(quote),{flag:'wx',mode:0o600});
console.log({purchaseId:quote.purchaseId,resourceHash:report.resourceHash,expiresAtMs:quote.expiresAtMs});
JS
```

### Step 3: signed attempt (E02 seam)

The accepted engine builds and the delegate signer authorizes one attempt for intent `{kind:'x402',resourceId:'report-v1',maxAmount:<price>}` against this quote, using the exported `preparePurchase`. Save the `SignedAttempt` as `$P/attempt.json`. E03 never reads the delegate key. Use a validity window long enough for steps 4 and 5 and no longer than 120 s.

**Open gap:** no accepted command yet takes a quote and returns this attempt with a live wallet and signer. E02-P's handoff must name the runtime and signer wiring; the registered `src/probe.ts` entry is written and reviewed only after E03-P opens.

### Step 4: build the request (offline)

```sh
node --input-type=module <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {buildPaymentPayload} from '@warppact/commerce';
import {decodeCardanoTransaction} from '@x402/cardano';
const P=process.env.P,read=f=>JSON.parse(readFileSync(P+'/'+f,'utf8')),quote=read('quote.json'),attempt=read('attempt.json');
const paymentPayload=await buildPaymentPayload(quote,attempt);
const d=decodeCardanoTransaction(paymentPayload.payload.transaction);
if(d.txHash!==attempt.txId||!d.inputs.includes(attempt.inputRef)||String(d.ttlSlot)!==attempt.validToSlot||!d.isValid||!d.signaturesValid)throw new Error('attempt identity mismatch');
const body=JSON.stringify({x402Version:2,paymentPayload,paymentRequirements:quote.requirements});
writeFileSync(P+'/request.json',body,{flag:'wx',mode:0o600});
console.log({txId:attempt.txId,inputRef:attempt.inputRef,validToSlot:attempt.validToSlot,requestSha256:createHash('sha256').update(body).digest('hex')});
JS
```

### Step 5: hosted verify, exactly once

```sh
curl -sS --max-time 20 --max-filesize 65536 -H 'Content-Type: application/json' --data-binary @"$P/request.json" \
  -o "$P/verify.json" -w '%{http_code}\n' https://x402.preprod.cardanofoundation.org/verify
```

No `-L`, no retry, no `/settle`. Do not use `payProof`, `CommercePort.pay` or the paid-resource retry: they can settle.

### Step 6: pinned self-hosted fallback (only after a hosted no-go or unknown)

Pins: `@x402/cardano` and `@x402/core` 2.26.0 from the root lock (source `6323ec74c85607e706e0722dd294365a7fb57768`), provider per `DEC-PROVIDER-FINAL` (legacy Blockfrost Preprod). It runs in process, so there is no server and no `/settle` route.

It **requires** `WP_PHASE1_VALIDATOR`: an independently reviewed module exporting `validatePhase1Transaction(cborBase64, network)` that performs complete ledger phase-1 validation and throws on refusal. Script-cost evaluation is not enough, and neither is a default-signer `isValid`. **No such validator has been identified.** Without one this step is unavailable: record it and activate the fallback.

The attempt must still be within its validity window; otherwise take a new quote and attempt under a fresh authorization.

```sh
node --input-type=module <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {toFacilitatorCardanoSigner} from '@x402/cardano';
import {ExactCardanoScheme} from '@x402/cardano/exact/facilitator';
const {WP_PHASE1_VALIDATOR:file,BLOCKFROST_PROJECT_ID:projectId,P}=process.env;
if(!file)throw new Error('refused: no complete phase-1 validator');
if(!projectId)throw new Error('refused: no provider project id');
const {validatePhase1Transaction}=await import(pathToFileURL(file).href);
if(typeof validatePhase1Transaction!=='function')throw new Error('refused: validator export missing');
const signer=toFacilitatorCardanoSigner({network:'cardano:preprod',provider:{blockfrost:{baseUrl:'https://cardano-preprod.blockfrost.io/api/v0',projectId},requestTimeoutMs:20000},validatePhase1Transaction});
const {paymentPayload,paymentRequirements}=JSON.parse(readFileSync(P+'/request.json','utf8'));
const verdict=await new ExactCardanoScheme(signer).verify(paymentPayload,paymentRequirements);
writeFileSync(P+'/verify-selfhost.json',JSON.stringify(verdict),{flag:'wx',mode:0o600});
console.log({isValid:verdict.isValid,invalidReason:verdict.invalidReason??null});
JS
```

### Verdicts

|`/verify` outcome|Verdict|
|---|---|
|HTTP 200 (hosted), bounded JSON, `isValid` exactly `true`; self-hosted: the same with the reviewed validator|**PASS** for verification of this attempt only|
|`isValid: false` with a payload or requirement reason (`unsupported_scheme`, `network_mismatch`, `invalid_exact_cardano_…`)|**FAIL** (no-go). If the reason shows our own stale quote or malformed input, report it to the lead; do not retry on your own|
|Timeout, transport error, non-200, malformed body, any other reason, or one ending `unavailable`, `lookup_failed`, `verification_error`|**UNKNOWN**. Never a pass, never rewritten as a rejection|

### Evidence record (public values only)

|Field|E03-P (verify only)|E03-T03 pass (G4)|
|---|---|---|
|`facilitatorProfile`|`hosted` or `selfhost-ts-2.26.0`; endpoint; `/supported` SHA-256; deployed revision or `unknown`; validator identity or `unknown`|same facilitator that passed E03-P|
|`verifyVerdict`|PASS / FAIL / UNKNOWN, HTTP status, `invalidReason`, request and response SHA-256, time|PASS|
|`settleResult`|`NOT_INVOKED` (anything else is a violation)|`success: true` for the same `transaction`; `settlement_pending` is not a pass|
|`txId`|signed body hash, input ref, `validToSlot`|canonical, script-valid, depth >= 2, one exact ADA-only merchant output|
|`resourceHash`|frozen hash from step 2; `delivered: false`|SHA-256 of the delivered bytes equals the frozen hash|

Also record: E02-P accepted SHA, authorization scope and time, budget start and stop.

### After the probe

A successful `/verify` does not cancel the transaction. Before any further attempt, observe the original `txId` after `validToSlot` and confirm canonically that it is absent and the input unspent. If it is included, record it as a payment and report it at once. While uncertain, hold the account.

E03-T03 additionally needs G2, its own authorization and live merchant, provider and facilitator wiring. The current factories accept only fixtures, so **that wiring is still to be written**.

## Direct ADA fallback

**Status: prepared, not activated, nothing executed.** It is a restricted Pay from the same script account to the same merchant. It keeps every ledger restriction and is **not x402**.

1. Preconditions: the lead records activation (B03 failure or exhausted budget) and separately authorizes one payment; E02-P accepted; A4 and A5 confirmed with an unexpired mandate; the E03-P attempt, if any, conclusively retired.
2. Intent `{kind:'direct',amount:<approved>,payTo:<merchant>,asset:'lovelace'}`. Engine `preview` → `buildPay` → `authorizePay` → `submitDirect` once. An unclear submission is reconciled on the original `txId`, never re-signed.
3. Evidence: `txId`, depth >= 2, the exact ADA-only merchant output, fee, account state before and after.
4. Route: the gateway has a direct mode in code, but its `serve` command is unavailable until E04-T02. Until then the only route is the E02 engine seam. If E02-P's authorized first Pay (A7) already paid this merchant, the lead can cite it as the direct-ADA evidence instead of paying twice.

### Product status text

Use the line that matches the evidence. Root README and web copy belong to their owners.

- **Now:** "x402 payment from the WarpPact script account is not yet verified. Commerce runs against local test fixtures only."
- **Fallback activated, no confirmed payment:** "x402 commerce is incomplete (P0-07, G4 not passed). No direct ADA payment has been confirmed."
- **Fallback activated, payment confirmed:** "x402 commerce is incomplete (P0-07, G4 not passed). The merchant was paid with a direct ADA payment from the script account on Cardano Preprod. This is not an x402 payment: no facilitator verified or settled it, and no paid resource delivery is claimed. Transaction: `<txId>`."
