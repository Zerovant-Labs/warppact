import test from 'node:test';
import assert from 'node:assert/strict';
import {buildPaymentPayload, preparePurchase} from '../dist/client.js';
import {createWalletFixture, accountId, quote, fixtureClock, stateRef} from '@warppact/v1/testing';

test('script_x402 uses actual pinned SDK with canonical wallet port and never submits', async () => {
  const wallet = createWalletFixture('fixture');
  wallet.submitDirect = async () => { throw new Error('Commerce must not submit'); };
  const prepared = await preparePurchase(wallet, accountId, {kind:'x402',resourceId:'report-v1',maxAmount:'3000000'}, quote, () => fixtureClock);
  assert.equal(prepared.payload.x402Version, 2);
  assert.deepEqual(prepared.payload.accepted, quote.requirements);
  assert.equal(prepared.payload.payload.nonce, stateRef);
  assert.equal(prepared.payload.payload.transaction, 'gA==');
  assert.equal(prepared.attempt.inputRef, stateRef);
});

test('inactive wallet, expired quote and low maximum refuse before signing', async () => {
  for (const scenario of ['revoked','expired','unavailable']) await assert.rejects(preparePurchase(createWalletFixture('fixture', scenario), accountId, {kind:'x402',resourceId:'report-v1',maxAmount:'3000000'}, quote, () => fixtureClock));
  let signed = false;
  const wallet = createWalletFixture('fixture');
  wallet.authorizePay = async () => { signed = true; throw new Error('Unexpected signing'); };
  await assert.rejects(preparePurchase(wallet, accountId, {kind:'x402',resourceId:'report-v1',maxAmount:'2999999'}, quote, () => fixtureClock), {code:'POLICY_DENIED'});
  await assert.rejects(preparePurchase(wallet, accountId, {kind:'x402',resourceId:'report-v1',maxAmount:'3000000'}, quote, () => BigInt(quote.expiresAtMs)), {code:'POLICY_DENIED'});
  assert.equal(signed, false);
});

test('maximum amount is checked even when a wallet port ignores the intent ceiling', async () => {
  const wallet = createWalletFixture('fixture');
  let previewed = false;
  wallet.preview = async () => { previewed = true; throw new Error('Unexpected preview'); };
  await assert.rejects(preparePurchase(wallet, accountId, {kind:'x402',resourceId:'report-v1',maxAmount:'1'}, quote, () => fixtureClock), {code:'POLICY_DENIED'});
  assert.equal(previewed, false);
});

test('adapter rejects contradictory engine preview and signed input', async () => {
  const wallet = createWalletFixture('fixture');
  const preview = wallet.preview;
  wallet.preview = async (...args) => ({...await preview(...args), amount:'2999999'});
  await assert.rejects(preparePurchase(wallet, accountId, {kind:'x402',resourceId:'report-v1',maxAmount:'3000000'}, quote, () => fixtureClock), {code:'POLICY_DENIED'});
  const other = createWalletFixture('fixture');
  const authorize = other.authorizePay;
  other.authorizePay = async (...args) => ({...await authorize(...args),inputRef:'ff'.repeat(32)+'#0'});
  await assert.rejects(preparePurchase(other, accountId, {kind:'x402',resourceId:'report-v1',maxAmount:'3000000'}, quote, () => fixtureClock), {code:'SIGN_DENIED'});
});

test('encoding a recorded attempt cannot mutate terms or invoke wallet signing', async () => {
  const wallet = createWalletFixture('fixture');
  const preview = await wallet.preview(accountId, {kind:'x402',resourceId:'report-v1',maxAmount:'3000000'}, quote);
  const draft = await wallet.buildPay(preview, preview.stateRef);
  const attempt = await wallet.authorizePay(draft, preview);
  const payload = await buildPaymentPayload(quote, attempt, () => fixtureClock);
  assert.equal(payload.payload.nonce, attempt.inputRef);
  assert.equal(payload.payload.transaction, Buffer.from(attempt.signedCborHex,'hex').toString('base64'));
});

test('equivalent intent field order is accepted while quote/preview expiry is bounded', async () => {
  const wallet = createWalletFixture('fixture');
  const preview = wallet.preview;
  wallet.preview = async (...args) => ({...await preview(...args),intent:{maxAmount:'3000000',resourceId:'report-v1',kind:'x402'}});
  assert.equal((await preparePurchase(wallet, accountId, {kind:'x402',resourceId:'report-v1',maxAmount:'3000000'}, quote, () => fixtureClock)).payload.payload.nonce, stateRef);
  wallet.preview = async (...args) => ({...await preview(...args),expiresAtMs:String(BigInt(quote.expiresAtMs)+1n)});
  await assert.rejects(preparePurchase(wallet, accountId, {kind:'x402',resourceId:'report-v1',maxAmount:'3000000'}, quote, () => fixtureClock), {code:'POLICY_DENIED'});
});

test('draft input and signed validity must match the approved attempt', async () => {
  const wallet = createWalletFixture('fixture');
  const build = wallet.buildPay;
  wallet.buildPay = async (...args) => ({...await build(...args), inputRef:'ff'.repeat(32)+'#0'});
  await assert.rejects(preparePurchase(wallet, accountId, {kind:'x402',resourceId:'report-v1',maxAmount:'3000000'}, quote, () => fixtureClock), {code:'STALE_STATE'});
  const other = createWalletFixture('fixture');
  const authorize = other.authorizePay;
  other.authorizePay = async (...args) => ({...await authorize(...args),validToSlot:'121'});
  await assert.rejects(preparePurchase(other, accountId, {kind:'x402',resourceId:'report-v1',maxAmount:'3000000'}, quote, () => fixtureClock), {code:'SIGN_DENIED'});
});

test('expiry during asynchronous build or SDK preparation refuses delivery of a proof', async () => {
  let now = fixtureClock;
  const wallet = createWalletFixture('fixture');
  const build = wallet.buildPay;
  wallet.buildPay = async (...args) => { const draft = await build(...args); now = BigInt(quote.expiresAtMs); return draft; };
  let signed = false;
  wallet.authorizePay = async () => { signed = true; throw new Error('Unexpected signing'); };
  await assert.rejects(preparePurchase(wallet, accountId, {kind:'x402',resourceId:'report-v1',maxAmount:'3000000'}, quote, () => now), {code:'POLICY_DENIED'});
  assert.equal(signed, false);
  const valid = createWalletFixture('fixture');
  const preview = await valid.preview(accountId, {kind:'x402',resourceId:'report-v1',maxAmount:'3000000'}, quote);
  const draft = await valid.buildPay(preview, stateRef);
  const attempt = await valid.authorizePay(draft, preview);
  let ticks = 0;
  await assert.rejects(buildPaymentPayload(quote, attempt, () => ticks++ === 0 ? fixtureClock : BigInt(quote.expiresAtMs)), {code:'POLICY_DENIED'});
});
