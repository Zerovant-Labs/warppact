# Bounded agent spending walkthrough

Northstar grants an agent access to an approved research merchant. Owner Configure must be confirmed first, with enough principal, protocol-fee allowance and external fee/collateral funds. Register/provision/activate the agent identity separately in the organization service, then deliver its private scoped token to the agent runtime.

Use the gateway origin and an agent credential, not the human session. Example caller inputs below must refer to a real configured grant and merchant. This flow is also exercised with an injected HTTP fixture by [examples.mjs](../examples.mjs).

```js
import {createClientV2, loadCliEnvConfig} from '@warppact/sdk/v2';
const client = createClientV2(loadCliEnvConfig(process.env));
const base = {network, org, account};
const intent = {
  key: savedIntentUuid,
  rail: 'direct', merchant,
  asset: {policy: '', name: ''}, q: '2000000',
  resource: null, quoteId: null,
};
const preview = await client.preview(base, intent);
// Persist base + intent + preview.digest durably before the following call.
const started = await client.pay(base, intent, preview.digest);
const operation = await client.waitForOperation(base, started.id);
if (operation.status === 'confirmed' && operation.receiptId) {
  const receipt = await client.receipt(base, operation.receiptId);
  console.log(receipt.tx, receipt.q, receipt.delivery);
}
```

A 25 bps protocol fee makes the 2 tADA purchase consume 2.005 tADA of applicable policy counters. Preview reports network fee, attachment and collateral separately. Request an over-cap amount and expect `POLICY`/HTTP 422 without owner administration or raw signing access.

After a timeout or `UNKNOWN`, repeat only the exact saved intent/key/digest or query its known operation ID. A new key means a new payment. `waitForOperation` may return a nonterminal state on timeout. Confirmed settlement and delivered content are separate; no receipt is fabricated for a pending payment.

For x402, obtain verified quote terms and use the non-direct rail only with the appropriate adapter. The hosted Preprod script-payer x402 gap remains open. To revoke, an owner submits Configure disabling the grant and waits for confirmation; the agent cannot self-grant or revoke on chain.

[Agent payment sequence](../architecture.md#agent-to-gateway-payment). Release evidence verifies a direct 2 tADA gateway payment, replay and over-cap rejection, not this fictional business identity.
