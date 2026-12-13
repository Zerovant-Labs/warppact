import test from 'node:test';
import assert from 'node:assert/strict';
import {createQuote, validateQuote} from '../dist/quote.js';
import {quote, fixtureClock} from '@warppact/v1/testing';

test('quote binds immutable terms and a finite 120 second TTL', () => {
  const created = createQuote(quote.purchaseId, {payTo:quote.payTo,amount:quote.amount}, fixtureClock);
  assert.equal(created.expiresAtMs, String(fixtureClock+120000n));
  assert.equal(created.requirements.payTo, quote.payTo);
  assert.throws(() => { created.requirements.extra.confirmationPolicy.l1Confirmations = 0; }, TypeError);
  assert.throws(() => { created.amount = '1'; }, TypeError);
  assert.equal(validateQuote(created, fixtureClock).purchaseId, created.purchaseId);
  assert.throws(() => validateQuote(created, fixtureClock+120000n), {code:'POLICY_DENIED'});
  assert.throws(() => validateQuote({...created,expiresAtMs:String(fixtureClock+120001n)}, fixtureClock), {code:'INVALID_INPUT'});
});

test('quote requires positive exact integer ADA price and key recipient', () => {
  for (const amount of ['0','3.0','01','9223372036854775808']) assert.throws(() => createQuote(quote.purchaseId,{payTo:quote.payTo,amount},fixtureClock), {code:'INVALID_INPUT'});
  assert.throws(() => createQuote('not-uuid',{payTo:quote.payTo,amount:quote.amount},fixtureClock), {code:'INVALID_INPUT'});
  assert.throws(() => validateQuote({...quote,requirements:{...quote.requirements,amount:'1'}},fixtureClock), {code:'INVALID_INPUT'});
});
