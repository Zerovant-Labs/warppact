// E01-T02 • Account transitions (P0-03 restricted_delegate, P0-04 mandate_lifecycle,
// WP-01 owner_only, WP-02 delegate_only, WP-03 lifetime_limit, WP-04 cap_bounds,
// WP-05 fixed_output, WP-06 no_self_grant, WP-07 revoked_expired,
// WP-09 distinct_instances (two instances), WP-10 value_conservation).
// Environment: local Aiken toolchain only (no devnet, no network transaction).
// Runs the team Aiken suite and evaluates the parameter-applied compiled
// script (the real validator entry point) on full V3 ScriptContexts.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  D, NONE, ON_CHAIN, aikenCheck, aikenVersion, applyParams, buildBlueprint, bytesParam, datum,
  evalScript, finiteRange, input, inline, keyAddress, outRef, outRefParam, output, printCases,
  scriptAddress, some, spendingCtx, mintingCtx, testsOf, txInfo, value,
} from './aiken.mjs';

console.log(`E01-T02 environment: node ${process.version}, ${aikenVersion()}, ${process.platform}-${process.arch}`);

const team = aikenCheck(ON_CHAIN);
const cases = testsOf(team);
printCases('aiken check (on-chain)', cases.filter((c) => c.module !== 'giftcard'));

const REQUIRED = {
  restricted_delegate: ['pay_ok', 'pay_without_change_ok', 'pay_exact_remaining_ok', 'rejects_pay_before_grant', 'rejects_pay_beyond_principal', 'pay_all_principal_ok'],
  mandate_lifecycle: ['first_set_ok', 'lower_ceiling_ok', 'rejects_raise_ceiling', 'rejects_ceiling_below_spent', 'ceiling_equal_spent_ok', 'regrant_after_revoke_keeps_spent', 'rejects_regrant_spent_reset', 'rejects_regrant_raise_after_revoke', 'fund_keeps_policy', 'rejects_fund_spent_reset', 'revoke_ok', 'withdraw_ok', 'close_from_active_ok', 'v1_example_sequence'],
  owner_only: ['rejects_set_by_other', 'rejects_fund_by_other', 'rejects_revoke_by_other', 'rejects_withdraw_by_other', 'rejects_close_by_other', 'withdraw_pays_owner_not_signer'],
  delegate_only: ['rejects_pay_signed_by_owner', 'rejects_pay_signed_by_other', 'rejects_set_by_delegate', 'rejects_fund_by_delegate', 'rejects_revoke_by_delegate', 'rejects_withdraw_by_delegate', 'rejects_close_by_delegate'],
  lifetime_limit: ['rejects_one_over_ceiling', 'rejects_after_exhaustion', 'property', 'overspend_property'],
  cap_bounds: ['pay_cap_ok', 'pay_one_lovelace_ok', 'rejects_cap_plus_one', 'rejects_zero', 'rejects_negative', 'rejects_set_zero_cap', 'rejects_set_cap_above_limit'],
  fixed_output: ['rejects_other_recipient', 'rejects_missing_merchant_output', 'rejects_short_amount', 'rejects_extra_amount', 'rejects_native_asset_to_merchant', 'rejects_split_merchant_outputs', 'rejects_merchant_staked_variant', 'rejects_merchant_reference_script', 'rejects_third_party_output', 'rejects_two_change_outputs', 'rejects_change_with_token', 'rejects_change_with_datum', 'rejects_foreign_fee_input', 'rejects_fee_input_with_token', 'rejects_mint_during_pay', 'rejects_withdrawal_during_pay', 'rejects_certificate_during_pay', 'rejects_donation_during_pay'],
  no_self_grant: ['rejects_raised_ceiling', 'rejects_unchanged_spent', 'rejects_raised_cap', 'rejects_new_delegate', 'rejects_new_merchant', 'rejects_extended_expiry', 'rejects_reserve_shift', 'rejects_delegate_equal_owner', 'rejects_merchant_is_delegate', 'rejects_merchant_is_owner', 'rejects_script_merchant', 'rejects_staked_merchant', 'set_other_merchant_ok', 'rejects_set_datum_mismatch',
    // Carried PR #16 finding (fixed for E01-T03): 28-byte key hashes only.
    'delegate_hash_28_ok', 'rejects_delegate_hash_27', 'rejects_delegate_hash_29', 'rejects_delegate_hash_empty',
    'rejects_merchant_hash_27', 'rejects_merchant_hash_29', 'rejects_merchant_hash_empty'],
  revoked_expired: ['upper_inclusive_before_expiry_ok', 'upper_exclusive_at_expiry_ok', 'rejects_upper_inclusive_at_expiry', 'rejects_after_expiry', 'rejects_open_upper', 'rejects_open_lower', 'rejects_pay_after_revoke', 'rejects_disabled_with_fields', 'rejects_partial_revoke', 'rejects_revoke_resetting_spent', 'rejects_set_expiry_not_future', 'rejects_set_open_upper'],
  distinct_instances: ['rejects_successor_at_other_instance', 'rejects_second_account_input', 'other_owner_cannot_administer', 'pay_on_instance_b_ok'],
  value_conservation: ['fund_reserve_ok', 'rejects_fund_value_short', 'rejects_fund_reserve_unrecorded', 'rejects_fund_negative_delta', 'rejects_fund_zero', 'withdraw_all_principal_ok', 'rejects_withdraw_into_reserve', 'rejects_withdraw_zero', 'rejects_withdraw_overpaid_successor', 'rejects_withdraw_payout_datum', 'rejects_revoke_value_change', 'rejects_set_value_change', 'rejects_seq_unchanged', 'rejects_seq_plus_two', 'rejects_successor_extra_token', 'rejects_successor_without_marker', 'rejects_two_successors', 'rejects_missing_successor', 'rejects_successor_reference_script', 'rejects_successor_datum_hash', 'rejects_marker_mint_on_fund', 'rejects_marker_burn_on_withdraw', 'rejects_negative_principal_state', 'property', 'perturbed_property'],
};
const PROPERTIES = new Set(['lifetime_limit_property', 'lifetime_limit_overspend_property', 'value_conservation_property', 'value_conservation_perturbed_property']);
const HANDLERS = ['handler_fund', 'handler_set', 'handler_pay_instance_a', 'handler_pay_instance_b', 'handler_pay_rejects_successor_on_other_instance', 'handler_revoke', 'handler_withdraw'];

function assertCase(title, module) {
  const hit = cases.filter((c) => c.title === title && (!module || c.module === module));
  assert.equal(hit.length, 1, `missing or duplicate team case ${title}`);
  assert.equal(hit[0].status, 'pass', `${title} did not pass: ${hit[0].traces.join(' / ')}`);
  return hit[0];
}

// ------------------------------------------------ compiled entry-point fixture
const ADA = 1000000n;
const OWNER = '11'.repeat(28);
const DELEGATE = '22'.repeat(28);
const MERCHANT = '33'.repeat(28);
const SEED_TX = '44'.repeat(32);
const EXPIRY = 1797163200000n;
const RANGE = finiteRange(1797150000000n, 1797159600000n);
const MARKER = '5750';

const blueprint = buildBlueprint();
const applied = applyParams(blueprint.text, 'account', 'account', [bytesParam(OWNER), outRefParam(SEED_TX, 0)]);
const script = applied.validators.find((v) => v.title === 'account.account.mint');
const H = script.hash;
const CODE = script.compiledCode;
const ACCOUNT = scriptAddress(H);
const ACC_REF = outRef('77'.repeat(32), 0);
const WALLET_REF = outRef('88'.repeat(32), 0);
const marker = (q) => [H, MARKER, q];
const accountOut = (lovelace, d) => output(ACCOUNT, value(lovelace, [marker(1)]), inline(d));
const wallet = (key, lovelace) => input(WALLET_REF, output(keyAddress(key), value(lovelace)));
const ACTIVE = {seq: 5n, reserve: 5n * ADA, ceiling: 25n * ADA, spent: 0n, enabled: 1n, delegate: DELEGATE, cap: 5n * ADA, merchant: keyAddress(MERCHANT), expiryMs: EXPIRY};
const SPEND = (ref) => D.c(1, [ref]);
const R = {
  Fund: (dp, dr) => D.c(0, [D.i(dp), D.i(dr)]),
  Set: () => D.c(1, [D.i(25n * ADA), D.b(DELEGATE), D.i(5n * ADA), keyAddress(MERCHANT), D.i(EXPIRY)]),
  Pay: (a) => D.c(2, [D.i(a)]),
  Revoke: () => D.c(3),
  Withdraw: (a) => D.c(4, [D.i(a)]),
  Close: () => D.c(5),
};

/** Spending context for `action` on the active account input with V = 105 ADA. */
function spendCtx(action, {current = ACTIVE, outputs, signer, mint = [], witness} = {}) {
  const d = datum(current);
  const tx = txInfo({
    inputs: [input(ACC_REF, accountOut(105n * ADA, d)), wallet(signer, 20n * ADA)],
    outputs, mint, signatories: [signer], range: RANGE,
    redeemers: [[SPEND(ACC_REF), action]],
  });
  return spendingCtx(tx, action, ACC_REF, witness === undefined ? some(d) : witness);
}

const POSITIVE = {
  Fund: () => spendCtx(R.Fund(ADA, 0n), {signer: OWNER, outputs: [accountOut(106n * ADA, datum({...ACTIVE, seq: 6n}))]}),
  Set: () => {
    const initial = {reserve: 5n * ADA};
    return spendCtx(R.Set(), {current: initial, signer: OWNER, outputs: [accountOut(105n * ADA, datum({...ACTIVE, seq: 1n}))]});
  },
  Pay: () => spendCtx(R.Pay(3n * ADA), {signer: DELEGATE, outputs: [
    accountOut(102n * ADA, datum({...ACTIVE, seq: 6n, spent: 3n * ADA})),
    output(keyAddress(MERCHANT), value(3n * ADA)),
    output(keyAddress(DELEGATE), value(19n * ADA)),
  ]}),
  Revoke: () => spendCtx(R.Revoke(), {signer: OWNER, outputs: [accountOut(105n * ADA, datum({...ACTIVE, seq: 6n, enabled: 0n, delegate: null, cap: 0n, merchant: null, expiryMs: 0n}))]}),
  Withdraw: () => spendCtx(R.Withdraw(10n * ADA), {signer: OWNER, outputs: [accountOut(95n * ADA, datum({...ACTIVE, seq: 6n})), output(keyAddress(OWNER), value(10n * ADA))]}),
  Close: () => spendCtx(R.Close(), {signer: OWNER, mint: [marker(-1)], outputs: [output(keyAddress(OWNER), value(105n * ADA))]}),
};

function createCtx(redeemer, policy = H) {
  const tx = txInfo({
    inputs: [input(outRef(SEED_TX, 0), output(keyAddress(OWNER), value(200n * ADA)))],
    outputs: [accountOut(105n * ADA, datum({reserve: 5n * ADA})), output(keyAddress(OWNER), value(90n * ADA))],
    mint: [marker(1)], signatories: [OWNER], redeemers: [[D.c(0, [D.b(policy)]), redeemer]],
  });
  return mintingCtx(tx, redeemer, policy);
}

/** Replace the redeemer of a spending context (both the context and the map entry). */
function withRedeemer(ctx, redeemer) {
  const [tx, , info] = ctx.f;
  const redeemers = D.m(tx.f[9].m.map(([k]) => [k, redeemer]));
  const tx2 = D.c(0, tx.f.map((x, i) => (i === 9 ? redeemers : x)));
  return D.c(0, [tx2, redeemer, info]);
}
const withWitness = (ctx, w) => D.c(0, [ctx.f[0], ctx.f[1], D.c(1, [ctx.f[2].f[0], w])]);

test('named E01-T02 Aiken cases pass', async (t) => {
  await t.test('suite totals', () => {
    assert.equal(team.exitCode, 0);
    assert.equal(team.summary.failed, 0);
    assert.equal(team.summary.passed, team.summary.total);
    assert.equal(cases.filter((c) => c.module === 'giftcard').length, 7, 'scaffold example tests preserved');
  });
  for (const [prefix, suffixes] of Object.entries(REQUIRED)) {
    await t.test(prefix, () => {
      const ids = suffixes.map((s) => {
        const title = `${prefix}_${s}`;
        const c = assertCase(title, 'warppact/transition.test');
        if (PROPERTIES.has(title)) {
          const raw = team.modules.find((m) => m.name === c.module).tests.find((x) => x.title === title);
          assert.equal(raw.iterations, 100, `${title} must run 100 generated cases`);
        }
        return title;
      });
      console.log(`${prefix}: ${ids.length} team cases passed`);
    });
  }
  await t.test('direct handler calls for every spend action constructor', () => {
    for (const h of HANDLERS) assertCase(h, 'account');
    console.log(`handlers: ${HANDLERS.length} direct validator cases passed`);
  });
});

test('compiled entry point (applied script) on full V3 ScriptContexts', async (t) => {
  console.log(`applied account (owner 11.., seed 44..#0): hash ${H}, ${CODE.length / 2} bytes`);

  await t.test('every action constructor is accepted through the compiled script', () => {
    const create = evalScript(CODE, createCtx(D.c(0)));
    assert.ok(create.ok, `Create: ${create.out}`);
    for (const [name, mk] of Object.entries(POSITIVE)) {
      const r = evalScript(CODE, mk());
      assert.ok(r.ok, `${name}: ${r.out}`);
    }
    // Destroy accompanies Close: same transaction, minting purpose.
    const close = POSITIVE.Close();
    const destroy = evalScript(CODE, mintingCtx(close.f[0], D.c(1), H));
    assert.ok(destroy.ok, `Destroy: ${destroy.out}`);
    console.log('compiled positives: Create, Destroy, Fund, Set, Pay, Revoke, Withdraw, Close accepted');
  });

  // Carried T01 finding 1: malformed Data must be refused by the compiled
  // validator itself, each beside a passing well-formed control.
  await t.test('malformed mint redeemers are refused at the entry point', () => {
    const bad = {
      int_redeemer: D.i(7),
      out_of_range_constructor: D.c(2),
      create_with_field: D.c(0, [D.i(1)]),
      bytes_redeemer: D.b('00'),
    };
    for (const [name, red] of Object.entries(bad)) {
      const r = evalScript(CODE, createCtx(red));
      assert.equal(r.ok, false, `mint ${name} accepted`);
    }
    console.log(`malformed mint redeemers refused: ${Object.keys(bad).join(', ')}`);
  });

  await t.test('malformed spend redeemers are refused at the entry point', () => {
    const control = POSITIVE.Pay();
    assert.ok(evalScript(CODE, control).ok, 'control must pass');
    const bad = {
      out_of_range_constructor: D.c(6),
      pay_bytes_amount: D.c(2, [D.b('00')]),
      pay_missing_amount: D.c(2),
      pay_extra_field: D.c(2, [D.i(3n * ADA), D.i(1)]),
      int_redeemer: D.i(2),
      list_redeemer: D.l([D.i(3n * ADA)]),
    };
    for (const [name, red] of Object.entries(bad)) {
      const r = evalScript(CODE, withRedeemer(control, red));
      assert.equal(r.ok, false, `spend ${name} accepted`);
    }
    console.log(`malformed spend redeemers refused: ${Object.keys(bad).join(', ')}`);
  });

  await t.test('malformed or mismatched witnessed datum is refused at the entry point', () => {
    const control = POSITIVE.Pay();
    const good = datum(ACTIVE);
    const fields = good.f;
    const bad = {
      missing_datum: NONE,
      int_datum: some(D.i(7)),
      wrong_constructor: some(D.c(1, fields)),
      extra_field: some(D.c(0, [...fields, D.i(0)])),
      missing_field: some(D.c(0, fields.slice(0, 9))),
      enabled_as_bytes: some(D.c(0, fields.map((x, i) => (i === 5 ? D.b('01') : x)))),
      version_two: some(D.c(0, fields.map((x, i) => (i === 0 ? D.i(2) : x)))),
      witness_differs_from_inline: some(datum({...ACTIVE, spent: 1n})),
    };
    for (const [name, w] of Object.entries(bad)) {
      const r = evalScript(CODE, withWitness(control, w));
      assert.equal(r.ok, false, `datum ${name} accepted`);
    }
    console.log(`malformed datums refused: ${Object.keys(bad).join(', ')}`);
  });

  await t.test('other script purposes and foreign policies are refused', () => {
    const tx = POSITIVE.Pay().f[0];
    const purposes = {
      withdrawing: D.c(0, [tx, D.c(0), D.c(2, [D.c(1, [D.b(H)])])]),
      publishing: D.c(0, [tx, D.c(0), D.c(3, [D.i(0), D.c(0, [D.c(1, [D.b(H)]), NONE])])]),
    };
    for (const [name, ctx] of Object.entries(purposes)) assert.equal(evalScript(CODE, ctx).ok, false, `${name} accepted`);
    assert.equal(evalScript(CODE, createCtx(D.c(0), 'cc'.repeat(28))).ok, false, 'Create under a foreign policy accepted');
    console.log('refused: withdrawing, publishing, Create under foreign policy');
  });

  await t.test('compiled Set refuses delegate and merchant key hashes that are not 28 bytes', () => {
    const initial = {reserve: 5n * ADA};
    const setCtx = (delegate, merchantKey) => {
      const merchant = keyAddress(merchantKey);
      const red = D.c(1, [D.i(25n * ADA), D.b(delegate), D.i(5n * ADA), merchant, D.i(EXPIRY)]);
      return spendCtx(red, {current: initial, signer: OWNER, outputs: [
        accountOut(105n * ADA, datum({...ACTIVE, seq: 1n, delegate, merchant})),
      ]});
    };
    assert.ok(evalScript(CODE, setCtx(DELEGATE, MERCHANT)).ok, '28-byte control must pass');
    const bad = {delegate_27: [DELEGATE.slice(2), MERCHANT], delegate_29: [DELEGATE + '22', MERCHANT],
      merchant_27: [DELEGATE, MERCHANT.slice(2)], merchant_29: [DELEGATE, MERCHANT + '33']};
    for (const [name, [d, m]] of Object.entries(bad)) assert.equal(evalScript(CODE, setCtx(d, m)).ok, false, `Set ${name} accepted`);
    console.log(`compiled Set refuses: ${Object.keys(bad).join(', ')}`);
  });

  await t.test('compiled script enforces the Pay ledger policy independently of any client', () => {
    const over = spendCtx(R.Pay(6n * ADA), {signer: DELEGATE, outputs: [
      accountOut(99n * ADA, datum({...ACTIVE, seq: 6n, spent: 6n * ADA})),
      output(keyAddress(MERCHANT), value(6n * ADA)),
    ]});
    assert.equal(evalScript(CODE, over).ok, false, 'Pay above cap accepted');
    const wrongRecipient = spendCtx(R.Pay(3n * ADA), {signer: DELEGATE, outputs: [
      accountOut(102n * ADA, datum({...ACTIVE, seq: 6n, spent: 3n * ADA})),
      output(keyAddress('66'.repeat(28)), value(3n * ADA)),
    ]});
    assert.equal(evalScript(CODE, wrongRecipient).ok, false, 'Pay to other recipient accepted');
    console.log('refused: Pay above cap, Pay to non-merchant');
  });
});
