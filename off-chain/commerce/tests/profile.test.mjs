import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePaymentRequired, inspectSupport} from '../dist/profile.js';
import {quote, fixtureClock} from '@warppact/v1/testing';

const resourceUrl = 'http://127.0.0.1:8534/reports/cardano-parameters';
const config = {resourceUrl, payTo:quote.payTo, amount:quote.amount};
const required = () => ({x402Version:2, resource:{url:resourceUrl, mimeType:'application/json'}, accepts:[structuredClone(quote.requirements)]});
const header = x => Buffer.from(JSON.stringify(x)).toString('base64');

test('script_x402 profile accepts only the registered v2 exact ADA terms', async () => {
  const parsed = await parsePaymentRequired(header(required()), config);
  assert.deepEqual(parsed.requirements, quote.requirements);
  assert.equal(parsed.resource.url, resourceUrl);
});

test('script_x402 rejects altered asset, recipient, amount, network, method and policy', async () => {
  for (const patch of [{asset:'ADA'}, {asset:'ab'.repeat(28)+'.'}, {amount:'03000000'}, {amount:'3000001'}, {amount:'0'}, {payTo:quote.payTo+'x'}, {network:'cardano:preview'}, {maxTimeoutSeconds:121}, {extra:{assetTransferMethod:'script'}}, {extra:{...quote.requirements.extra, submissionPolicy:'client'}}, {extra:{...quote.requirements.extra, confirmationPolicy:{l1Confirmations:0}}}]) {
    const value = required(); Object.assign(value.accepts[0], patch);
    await assert.rejects(parsePaymentRequired(header(value), config), {code:'INVALID_INPUT'});
  }
});

test('remote terms are bounded and closed before the SDK parser', async () => {
  const values = [];
  const extra = required(); extra.accepts[0].extra.untrusted = 'x'; values.push(header(extra));
  const many = required(); many.accepts.push(quote.requirements); values.push(header(many));
  const url = required(); url.resource.url += '?redirect=1'; values.push(header(url));
  const extension = required(); extension.extensions = {nested:{value:'x'}}; values.push(header(extension));
  values.push('A'.repeat(16385), 'not base64', Buffer.from('{"x402Version":2,"x402Version":2}').toString('base64'));
  values.push(Buffer.from('{"a":'+ '['.repeat(40)+'0'+']'.repeat(40)+'}').toString('base64'));
  for (const value of values) await assert.rejects(parsePaymentRequired(value, config), {code:'INVALID_INPUT'});
});

test('supported network and recipient methods never establish script payer support', () => {
  const observation = inspectSupport(JSON.stringify({kinds:[{x402Version:2,scheme:'exact',network:'cardano:preprod',extra:{assetTransferMethods:['default','masumi','script'],areFeesSponsored:false,l1Confirmations:{minimum:0,maximum:20}}}],extensions:[],signers:{'cardano:*':[]}}));
  assert.equal(observation.profile, 'supported');
  assert.equal(observation.scriptPayer, 'unknown');
  assert.equal(observation.fullLedgerValidationHook, 'unknown');
  assert.equal(inspectSupport('{"kinds":[]}').profile, 'unsupported');
  assert.throws(() => inspectSupport('x'.repeat(65537)), {code:'INVALID_INPUT'});
});
