> Current V2 documentation: [platform guides](../../docs/v2/index.md), [API](../../docs/v2/api/reference.md) and [verification limits](../../docs/v2/gaps.md). The V0.1 material below is retained for historical context.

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

**Status: run once on Preprod on 2026-12-12: hosted `/verify` returned FAIL (`invalid_exact_cardano_payload_phase1_invalid`), settle not invoked, attempt retired. Do not rerun without a new TL decision.** x402 (P0-07) stays **INCOMPLETE**; live settlement is not approved. The text below is the runbook as prepared; its gates apply to any new run. E03-T03 x402 stays gated as in [the assignment](../../planning/execution/E03-X402-COMMERCE.md).

### Deadline and budget (lead directive D12)

- B03 cutoff: **H50 = 2026-12-12 14:00 UTC (19:30 IST)**, replacing H42. It is not extended: if E02-P passes late, the probe gets less time.
- Active probe budget: at most **4 hours**. The clock starts at the first probe action after authorization. Record start and stop.
- Failure, `UNKNOWN`, or an exhausted budget: activate the [direct ADA fallback](#direct-ada-fallback) at once and record P0-07/G4 incomplete.
- The pinned self-hosted option is **removed** (plan decision D13): it cannot pass without a complete ledger phase-1 validator. A hosted no-go goes straight to direct ADA.

### Fixed terms

[`src/probe.ts`](src/probe.ts) pins the merchant `addr_test1vpdxugvjyzy20mlg5tegcv4afj47ht5esyaehuwm4nfaq5q4n47xz` (key hash `5a6e21922088a7efe8a2f28c32bd4cabebae99813b9bf1dbacd3d050`), **2000000 lovelace**, `lovelace`, Preprod. Account: `preprod:34e38b24a09e7665458d89b346f8b6504f2218a0ad6f69747996cc3a.5750`. x402 v2 `exact`, `default`, 120 s, `l1Confirmations: 1`, resource `report-v1`. The amount equals the A7 smoke amount and is under the 3000000 cap; A7 plus one payment spends 4 of the 10 tADA lifetime limit.

### Preconditions

1. E02-P accepted in the lead ledger, with A5, A6 and A7 evidence.
2. **The E02 signer is running for this account:** `signer-launch.mjs config` after the pool rotation, then `start` as the signer user ([engine runbook](../engine/README.md)). `start` begins a 241 s quarantine; do not restart it. The script asks for its status itself and requests no quote unless the answer is an authentic `READY`.
3. `signer-config.json` carries the post-A7 fee and collateral references; the script uses that same pool. Note every input A7 consumed, including its account state.
4. The mandate is unexpired, and no earlier attempt on this account is unresolved.
5. Recheck the [dependency conditions](../../planning/decisions/F0-dependencies.md). `npm ci && just build`.
6. Run as the gateway OS user. State directory: absolute, owned by that user, mode 0700, outside every checkout, and **the same one** for the probe and the fallback.
7. `$WP_PROBE_DIR/snapshot.json`: a real Preprod snapshot in the `ParameterSnapshot` shape of [src/delivery.ts](src/delivery.ts).
8. Before the hosted run, read its profile: `curl -sS --max-time 20 --max-filesize 65536 https://x402.preprod.cardanofoundation.org/supported`. Stop unless HTTP 200 with x402 v2 `exact`, `cardano:preprod`, `default`.

**The probe run needs its own TL payment authorization**, not only the absence of `/settle`: `/verify` hands fully signed, valid payment bytes to the hosted facilitator, which could broadcast them until `validToSlot` passes.

### Run

One script for both paths; `WP_PROBE_MODE` is `probe` or `direct`. It reads no delegate key.

| Variable | Value |
|---|---|
|`WP_PROBE_DIR`|state directory|
|`WP_SIGNER_CONFIG`|installed `$WP_E02P_ROOT/signer/signer-config.json` (layout, pool, `ttlSlots`)|
|`WP_E02P_ALLOCATION`, `WP_OWNER_DESCRIPTOR`|public allocation (genesis, checkpoint) and A4 descriptor|
|`WP_SPENT_INPUTS`|comma-separated inputs A7 consumed|
|`BLOCKFROST_PROJECT_ID`|secret, set in this shell only|
|`WP_DIRECT_AUTHORIZATION`|direct mode only: lead's ledger reference|
|`WP_SETTLE_AUTHORIZATION`|**leave unset**; only a separate lead settlement approval allows it|

```sh
node --input-type=module <<'JS'
import {readFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {createBlockfrostProvider,createScriptSource,createEngineRuntime,querySignerStatus} from '@warppact/engine';
import {createSignerClient,prepareSignerEnvironment} from '@warppact/gateway';
import {dirname,join} from 'node:path';
import {runProbe,runDirectFallback,reconcileProbe,checkDelivery,hostedVerifier,hostedSettler,createQuote,createParameterReport,PROBE_TERMS} from '@warppact/commerce';
const need=name=>{const value=process.env[name];if(!value)throw new Error('refused: '+name+' is not set');return value;};
const json=path=>JSON.parse(readFileSync(path,'utf8'));
const mode=need('WP_PROBE_MODE'),directory=need('WP_PROBE_DIR');
if(mode!=='probe'&&mode!=='direct')throw new Error('refused: WP_PROBE_MODE is probe or direct');
const a=json(need('WP_E02P_ALLOCATION')),descriptor=json(need('WP_OWNER_DESCRIPTOR')),signerConfig=json(need('WP_SIGNER_CONFIG'));
const socketPath=join(signerConfig.layout.directory,'signer.sock'),statusPath=join(dirname(socketPath),'signer-status.sock');
const provider=createBlockfrostProvider({network:'preprod',baseUrl:'https://cardano-preprod.blockfrost.io/api/v0',genesisHash:a.genesisHash,checkpoint:a.checkpoint,
  projectId:need('BLOCKFROST_PROJECT_ID'),genesis:{networkMagic:1,systemStartMs:'1654041600000',epochLength:432000,slotLengthMs:'1000'},
  era:{zeroTimeMs:'1655769600000',zeroSlot:'86400',slotLengthMs:'1000',ttlSlots:signerConfig.era.ttlSlots}});
const blueprint=readFileSync('blueprint/warppact-v1.json','utf8');
const scripts=await createScriptSource({blueprint,blueprintHash:createHash('sha256').update(blueprint).digest('hex'),network:'preprod',genesisHash:provider.genesisHash});
// ipc.key beside the sockets, read as the gateway user after the layout preflight.
const {ipcSecret}=prepareSignerEnvironment('gateway',signerConfig.layout);
const clock=()=>BigInt(Date.now());
const {wallet}=createEngineRuntime({ownerKeyHash:descriptor.ownerKeyHash,provider,scripts,descriptors:[descriptor],clock,
  signer:createSignerClient({socketPath,secret:ipcSecret}),delegateFunds:signerConfig.pool});
let report;
const options={wallet,directory,accountId:descriptor.accountId,spentInputs:need('WP_SPENT_INPUTS').split(','),clock,
  signerStatus:()=>querySignerStatus({socketPath:statusPath,secret:ipcSecret}),
  report:()=>report,
  requestQuote:async()=>{report=createParameterReport(json(directory+'/snapshot.json'));
    return createQuote(randomUUID(),{payTo:PROBE_TERMS.payTo,amount:PROBE_TERMS.amount},clock());}};
const settlement=process.env.WP_SETTLE_AUTHORIZATION;
const result=mode==='probe'
  ?await runProbe({...options,verify:hostedVerifier,facilitatorProfile:'hosted',...(settlement?{settle:{send:hostedSettler,authorization:settlement}}:{})})
  :await runDirectFallback({...options,observe:provider.observe,authorization:need('WP_DIRECT_AUTHORIZATION')});
console.log(JSON.stringify({...result,resourceHash:report.resourceHash}));
// Read-only: wait for the attempt to be included or proven expired. Never resubmits.
const path=mode==='probe'?'facilitator':'direct',until=Date.now()+600000;
for(;;){
  let state;try{state=await reconcileProbe(provider.observe,directory,path);}catch{state={disposition:'held'};}
  // After a settle call, wait for the depth that releases the resource.
  const delivery=settlement&&mode==='probe'?await checkDelivery(provider.observe,directory).catch(()=>null):null;
  if(Date.now()>until||state.disposition==='retired'||(state.disposition==='included'&&(!settlement||mode!=='probe'||delivery?.delivered))){
    console.log(JSON.stringify({path,disposition:state.disposition,delivery}));break;}
  await new Promise(done=>setTimeout(done,20000));
}
JS
```

With `WP_SETTLE_AUTHORIZATION` set, a `PASS` is followed by one `/settle` of the same bytes, recorded in `facilitator.settle.json` first. `settleResult.state` is `success` (this `txId`), `pending`, `rejected` or `unknown`. None of them releases the resource: `checkDelivery` does, only for a script-valid inclusion at depth >= 2 with one exact ADA merchant output and matching resource bytes. That run is a real payment, so it is not a verify-only probe, and its output is not the G4 evidence run.

Run it once. A refusal before a marker exists (`BUSY`, stale state, terms) sent nothing. After a marker exists the script refuses to run that path again. Never use `payProof`, `CommercePort.pay` or the paid-resource retry for the probe.

### Verdicts

|`/verify` outcome|Verdict|
|---|---|
|HTTP 200, bounded JSON, `isValid` exactly `true`, no `invalidReason`|**PASS** for verification of this attempt only|
|`isValid: false` with a payload or requirement reason (`unsupported_scheme`, `network_mismatch`, `invalid_exact_cardano_…`)|**FAIL** (no-go)|
|Timeout, transport error, non-200, malformed body, any other reason, or one ending `unavailable`, `lookup_failed`, `verification_error`|**UNKNOWN**. Never a pass, never rewritten as a rejection|

### Evidence record (public values only)

|Field|E03-P (verify only)|E03-T03 pass (G4)|
|---|---|---|
|`facilitatorProfile`|`hosted`; `/supported` response SHA-256; deployed revision or `unknown`|same facilitator that passed E03-P|
|`verifyVerdict`|PASS / FAIL / UNKNOWN, `httpStatus`, `invalidReason`, request and response SHA-256, time|PASS|
|`settleResult`|`NOT_INVOKED` (anything else is a violation)|`success: true` for the same `transaction`; `settlement_pending` is not a pass|
|`txId`|signed body hash, `inputRef`, `validToSlot`, final disposition|canonical, script-valid, depth >= 2, one exact ADA-only merchant output|
|`resourceHash`|frozen hash; `delivered: false`|SHA-256 of the delivered bytes equals the frozen hash|

Also record: E02-P accepted SHA, authorization scope and time, budget start and stop. `disposition: included` means the payment happened although only verification was asked: report it at once. `held` blocks every further attempt.

E03-T03 additionally needs G2, its own authorization and live merchant, provider and settle wiring. The merchant and facilitator factories still accept only fixtures, so **that wiring is still to be written**.

## Direct ADA fallback

**Status: activated after the hosted no-go and run once on Preprod (`fab232421f6713d7a461dfa2831dd7798cc49c69800d90e1406915978ba86739`). Any further payment needs a new TL decision.** A restricted Pay from the same script account to the same merchant. It keeps every ledger restriction and is **not x402**.

1. The lead records activation (B03 failure or exhausted budget) and separately authorizes one payment. E02-P accepted; A5 confirmed with an unexpired mandate.
2. Run the script above with `WP_PROBE_MODE=direct` and the same `WP_PROBE_DIR`.
3. **One broadcaster per attempt.** A facilitator attempt is never submitted by the engine. The fallback is a new transaction with a new quote, and is refused until the facilitator `txId` is absent, its input unspent and its ttl passed (depth >= 2).
4. `submission: unknown` is reconciled on the original `txId`. It is never re-signed or resubmitted.
5. Evidence: `txId`, depth >= 2, the exact ADA-only merchant output, fee, account state before and after.

The script marks its direct attempt after signing and before the single `submitDirect`. It does not use the gateway, whose live `serve` waits for E04-T02.

## Merchant delivery for a confirmed direct payment

**Status: run once on Preprod (`DEC-E03-T03-DELIVERY`): delivered, depth 173, direct ADA, not x402. P0-07 x402 stays INCOMPLETE. Another run needs its own TL decision.** It is G4 resource evidence for the direct ADA fallback: no HTTP 402 exchange, no facilitator, no signer, no submission. The reference merchant's release check ran once against the chain ([`deliverDirect`](src/probe.ts)) and wrote `direct.delivery.json`.

The attempt run with the script pinned at `2f4b0e1` kept its resource only in memory. Its bytes can only be rebuilt from the `snapshot.json` that run used, so preserve that file and never rerun a probe or direct block over it. A rebuilt resource is released only if its hash equals the one printed by that run. Attempts made with the current code freeze `direct.quote.json` before submitting.

| Variable | Value |
|---|---|
|`WP_PROBE_DIR`|the state directory holding `direct.json`|
|`WP_SNAPSHOT`, `WP_SNAPSHOT_SHA256`|archived copy of that run's `snapshot.json` and its recorded SHA-256|
|`WP_DIRECT_TXID`|the confirmed transaction|
|`WP_EXPECTED_RESOURCE_HASH`|`resourceHash` printed by that run|
|`WP_E02P_ALLOCATION`|public allocation (genesis, checkpoint)|
|`BLOCKFROST_PROJECT_ID`|secret, set in this shell only; used for read-only GET queries|

```sh
node --input-type=module <<'DELIVER'
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createBlockfrostProvider} from '@warppact/engine';
import {createParameterReport,deliverDirect} from '@warppact/commerce';
const need=name=>{const value=process.env[name];if(!value)throw new Error('refused: '+name+' is not set');return value;};
const bytes=readFileSync(need('WP_SNAPSHOT'));
if(createHash('sha256').update(bytes).digest('hex')!==need('WP_SNAPSHOT_SHA256'))throw new Error('refused: snapshot differs from the archived copy');
const report=createParameterReport(JSON.parse(bytes.toString('utf8')));
if(report.resourceHash!==need('WP_EXPECTED_RESOURCE_HASH'))throw new Error('refused: this snapshot does not rebuild the resource of that run');
const a=JSON.parse(readFileSync(need('WP_E02P_ALLOCATION'),'utf8'));
const provider=createBlockfrostProvider({network:'preprod',baseUrl:'https://cardano-preprod.blockfrost.io/api/v0',genesisHash:a.genesisHash,checkpoint:a.checkpoint,
  projectId:need('BLOCKFROST_PROJECT_ID'),genesis:{networkMagic:1,systemStartMs:'1654041600000',epochLength:432000,slotLengthMs:'1000'},
  era:{zeroTimeMs:'1655769600000',zeroSlot:'86400',slotLengthMs:'1000',ttlSlots:'120'}});
const result=await deliverDirect(provider.observe,need('WP_PROBE_DIR'),report,need('WP_DIRECT_TXID'));
console.log(JSON.stringify(result));
if(result.delivered)console.log(Buffer.from(result.resource.bodyBase64,'base64').toString('utf8'));
DELIVER
```

`delivered:true` needs a script-valid canonical inclusion at depth >= 2 with one exact ADA-only merchant output. A repeat returns the same bytes and leaves the first record unchanged.

### Product status text

Use the line that matches the evidence. Root README and web copy belong to their owners.

- **Now:** "Direct ADA payment confirmed and resource delivered (authorized fallback; not x402). x402 commerce is incomplete (P0-07). Transaction: `fab232421f6713d7a461dfa2831dd7798cc49c69800d90e1406915978ba86739`."
- **Fallback activated, no confirmed payment:** "x402 commerce is incomplete (P0-07, G4 not passed). No direct ADA payment has been confirmed."
- **Fallback activated, payment confirmed:** "Direct ADA payment confirmed (authorized fallback; not x402). Merchant delivery not exercised." Add: "x402 commerce is incomplete (P0-07, G4 not passed). Transaction: `<txId>`."
