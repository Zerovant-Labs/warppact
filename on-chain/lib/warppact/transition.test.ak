// E01-T02 team cases: account transitions Fund, Set, Pay, Revoke, Withdraw
// (and Close interplay). Named prefixes map to plan 10: restricted_delegate
// (P0-03), mandate_lifecycle (P0-04), owner_only (WP-01), delegate_only
// (WP-02), lifetime_limit (WP-03), cap_bounds (WP-04), fixed_output (WP-05),
// no_self_grant (WP-06), revoked_expired (WP-07), distinct_instances (WP-09),
// value_conservation (WP-10). Every rejection is one mutation of a passing
// fixture; property tests use testkit's independent PRNG generators.

use aiken/primitive/bytearray
use aiken/interval.{
  Finite, Interval, IntervalBound, NegativeInfinity, PositiveInfinity,
}
use cardano/address.{Address, Inline, VerificationKey}
use cardano/assets
use cardano/certificate.{RegisterCredential}
use cardano/transaction.{
  DatumHash, InlineDatum, Output, Transaction,
}
use warppact/identity
use warppact/state.{
  AccountDatum, Close, Fund, Pay, Revoke, Set, SpendAction, Withdraw,
}
use warppact/testkit.{
  account_input, account_output, account_ref, active, ada, continuing,
  delegate, expiry, key_output, marker, merchant, merchant_key, other_owner,
  owner, policy_a, policy_b, wallet_input, wallet_ref, window_hi, window_lo,
}
use warppact/transition

// ------------------------------------------------------------- helpers ---

fn spend(current: AccountDatum, action: SpendAction, t: Transaction) -> Bool {
  transition.validate_spend(owner, Some(current), action, account_ref(0), t)
}

fn next(current: AccountDatum) -> AccountDatum {
  AccountDatum { ..current, seq: current.seq + 1 }
}

fn paid(current: AccountDatum, amount: Int) -> AccountDatum {
  AccountDatum { ..next(current), spent: current.spent + amount }
}

/// Standard Pay of `amount` from V = 105 ADA (P = 100) at `current`.
fn pay_tx(current: AccountDatum, amount: Int) -> Transaction {
  continuing(
    policy_a,
    current,
    105 * ada,
    paid(current, amount),
    105 * ada - amount,
    delegate,
    [key_output(merchant_key, amount), key_output(delegate, 19 * ada)],
  )
}

fn pay(current: AccountDatum, amount: Int, t: Transaction) -> Bool {
  spend(current, Pay { amount }, t)
}

fn with_outputs(t: Transaction, outputs: List<Output>) -> Transaction {
  Transaction { ..t, outputs: outputs }
}

fn succ(current: AccountDatum, amount: Int) -> Output {
  account_output(policy_a, 105 * ada - amount, paid(current, amount))
}

/// A Set that grants the standard mandate from `current` (owner-signed).
fn set_action() -> SpendAction {
  Set {
    limit: 25 * ada,
    delegate,
    cap: 5 * ada,
    merchant: merchant(),
    expiry_ms: expiry,
  }
}

fn granted(current: AccountDatum, limit: Int) -> AccountDatum {
  AccountDatum {
    ..next(current),
    ceiling: Some(limit),
    enabled: 1,
    delegate: Some(delegate),
    cap: 5 * ada,
    merchant: Some(merchant()),
    expiry_ms: expiry,
  }
}

fn set_tx(current: AccountDatum, limit: Int, signer) -> Transaction {
  continuing(
    policy_a,
    current,
    105 * ada,
    granted(current, limit),
    105 * ada,
    signer,
    [],
  )
}

fn set_with(limit: Int, cap: Int) -> SpendAction {
  Set { limit, delegate, cap, merchant: merchant(), expiry_ms: expiry }
}

fn revoked(current: AccountDatum) -> AccountDatum {
  AccountDatum {
    ..next(current),
    enabled: 0,
    delegate: None,
    cap: 0,
    merchant: None,
    expiry_ms: 0,
  }
}

fn revoke_tx(current: AccountDatum, signer) -> Transaction {
  continuing(
    policy_a,
    current,
    105 * ada,
    revoked(current),
    105 * ada,
    signer,
    [],
  )
}

fn fund_tx(current: AccountDatum, dp: Int, dr: Int, signer) -> Transaction {
  continuing(
    policy_a,
    current,
    105 * ada,
    AccountDatum { ..next(current), reserve: current.reserve + dr },
    105 * ada + dp + dr,
    signer,
    [],
  )
}

fn withdraw_tx(current: AccountDatum, amount: Int, signer) -> Transaction {
  continuing(
    policy_a,
    current,
    105 * ada,
    next(current),
    105 * ada - amount,
    signer,
    [key_output(owner, amount)],
  )
}

fn close_tx(current: AccountDatum, signer) -> Transaction {
  Transaction {
    ..testkit.tx(
      [
        account_input(account_ref(0), policy_a, 105 * ada, current),
        wallet_input(wallet_ref(0), signer, 20 * ada),
      ],
      [key_output(owner, 105 * ada)],
      marker(policy_a, -1),
      [signer],
    ),
    validity_range: testkit.range(window_lo, window_hi),
  }
}

fn initial() -> AccountDatum {
  state.initial(5 * ada)
}

// ------------------------------------------------- restricted_delegate ---

test restricted_delegate_pay_ok() {
  pay(active(0), 3 * ada, pay_tx(active(0), 3 * ada))
}

test restricted_delegate_pay_without_change_ok() {
  let t = pay_tx(active(0), 3 * ada)
  pay(
    active(0),
    3 * ada,
    with_outputs(t, [succ(active(0), 3 * ada), key_output(merchant_key, 3 * ada)]),
  )
}

test restricted_delegate_pay_exact_remaining_ok() {
  pay(active(20 * ada), 5 * ada, pay_tx(active(20 * ada), 5 * ada))
}

test restricted_delegate_rejects_pay_before_grant() fail {
  pay(initial(), 3 * ada, pay_tx(initial(), 3 * ada))
}

test restricted_delegate_rejects_pay_beyond_principal() fail {
  // V = 8 ADA, R = 5 ADA: P = 3 ADA; paying 4 ADA would eat the reserve.
  let current = active(0)
  pay(
    current,
    4 * ada,
    continuing(
      policy_a,
      current,
      8 * ada,
      paid(current, 4 * ada),
      4 * ada,
      delegate,
      [key_output(merchant_key, 4 * ada)],
    ),
  )
}

test restricted_delegate_pay_all_principal_ok() {
  let current = active(0)
  pay(
    current,
    3 * ada,
    continuing(
      policy_a,
      current,
      8 * ada,
      paid(current, 3 * ada),
      5 * ada,
      delegate,
      [key_output(merchant_key, 3 * ada)],
    ),
  )
}

// --------------------------------------------------- mandate_lifecycle ---

test mandate_lifecycle_first_set_ok() {
  spend(initial(), set_action(), set_tx(initial(), 25 * ada, owner))
}

test mandate_lifecycle_lower_ceiling_ok() {
  let current = active(3 * ada)
  spend(
    current,
    set_with(20 * ada, 5 * ada),
    set_tx(current, 20 * ada, owner),
  )
}

test mandate_lifecycle_rejects_raise_ceiling() fail {
  let current = active(3 * ada)
  spend(
    current,
    set_with(26 * ada, 5 * ada),
    set_tx(current, 26 * ada, owner),
  )
}

test mandate_lifecycle_rejects_ceiling_below_spent() fail {
  let current = active(10 * ada)
  spend(current, set_with(9 * ada, 5 * ada), set_tx(current, 9 * ada, owner))
}

test mandate_lifecycle_ceiling_equal_spent_ok() {
  let current = active(10 * ada)
  spend(
    current,
    set_with(10 * ada, 5 * ada),
    set_tx(current, 10 * ada, owner),
  )
}

test mandate_lifecycle_regrant_after_revoke_keeps_spent() {
  // Revoked account keeps ceiling 25 and spent 3; regrant cannot reset spent.
  let current = revoked(active(3 * ada))
  spend(current, set_action(), set_tx(current, 25 * ada, owner))
}

test mandate_lifecycle_rejects_regrant_spent_reset() fail {
  let current = revoked(active(3 * ada))
  let t = set_tx(current, 25 * ada, owner)
  spend(
    current,
    set_action(),
    with_outputs(
      t,
      [
        account_output(
          policy_a,
          105 * ada,
          AccountDatum { ..granted(current, 25 * ada), spent: 0 },
        ),
      ],
    ),
  )
}

test mandate_lifecycle_rejects_regrant_raise_after_revoke() fail {
  let current = revoked(active(3 * ada))
  spend(
    current,
    set_with(30 * ada, 5 * ada),
    set_tx(current, 30 * ada, owner),
  )
}

test mandate_lifecycle_fund_keeps_policy() {
  spend(
    active(3 * ada),
    Fund { delta_principal: 10 * ada, delta_reserve: 0 },
    fund_tx(active(3 * ada), 10 * ada, 0, owner),
  )
}

test mandate_lifecycle_rejects_fund_spent_reset() fail {
  let current = active(3 * ada)
  let t = fund_tx(current, 10 * ada, 0, owner)
  spend(
    current,
    Fund { delta_principal: 10 * ada, delta_reserve: 0 },
    with_outputs(
      t,
      [
        account_output(
          policy_a,
          115 * ada,
          AccountDatum { ..next(current), spent: 0 },
        ),
      ],
    ),
  )
}

test mandate_lifecycle_revoke_ok() {
  spend(active(3 * ada), Revoke, revoke_tx(active(3 * ada), owner))
}

test mandate_lifecycle_withdraw_ok() {
  spend(
    active(3 * ada),
    Withdraw { amount: 10 * ada },
    withdraw_tx(active(3 * ada), 10 * ada, owner),
  )
}

test mandate_lifecycle_close_from_active_ok() {
  transition.validate_spend(
    owner,
    Some(active(3 * ada)),
    Close,
    account_ref(0),
    close_tx(active(3 * ada), owner),
  )
}

test mandate_lifecycle_v1_example_sequence() {
  // 04 example: P=100, R=5, ceiling 25, cap 5. Pay 3 -> P 97, spent 3; fund 10
  // -> P 107, residual 22; lower ceiling to 20 -> residual 17; revoke -> 0.
  let s0 = active(0)
  let ok_pay =
    spend(
      s0,
      Pay { amount: 3 * ada },
      continuing(
        policy_a,
        s0,
        105 * ada,
        paid(s0, 3 * ada),
        102 * ada,
        delegate,
        [key_output(merchant_key, 3 * ada)],
      ),
    )
  let s1 = paid(s0, 3 * ada)
  let s2 = next(s1)
  let ok_fund =
    spend(
      s1,
      Fund { delta_principal: 10 * ada, delta_reserve: 0 },
      continuing(policy_a, s1, 102 * ada, s2, 112 * ada, owner, []),
    )
  let s3 = granted(s2, 20 * ada)
  let ok_set =
    spend(
      s2,
      set_with(20 * ada, 5 * ada),
      continuing(policy_a, s2, 112 * ada, s3, 112 * ada, owner, []),
    )
  let s4 = revoked(s3)
  let ok_revoke =
    spend(
      s3,
      Revoke,
      continuing(policy_a, s3, 112 * ada, s4, 112 * ada, owner, []),
    )
  let principal = 112 * ada - s4.reserve
  expect Some(ceiling) = s3.ceiling
  and {
    ok_pay,
    ok_fund,
    ok_set,
    ok_revoke,
    principal == 107 * ada,
    s4.spent == 3 * ada,
    ceiling - s3.spent == 17 * ada,
    s4.ceiling == Some(20 * ada),
    s4.enabled == 0,
  }
}

// ---------------------------------------------------------- owner_only ---

test owner_only_rejects_set_by_other() fail {
  spend(initial(), set_action(), set_tx(initial(), 25 * ada, other_owner))
}

test owner_only_rejects_fund_by_other() fail {
  spend(
    active(0),
    Fund { delta_principal: ada, delta_reserve: 0 },
    fund_tx(active(0), ada, 0, other_owner),
  )
}

test owner_only_rejects_revoke_by_other() fail {
  spend(active(0), Revoke, revoke_tx(active(0), other_owner))
}

test owner_only_rejects_withdraw_by_other() fail {
  spend(
    active(0),
    Withdraw { amount: ada },
    withdraw_tx(active(0), ada, other_owner),
  )
}

test owner_only_rejects_close_by_other() fail {
  transition.validate_spend(
    owner,
    Some(active(0)),
    Close,
    account_ref(0),
    close_tx(active(0), other_owner),
  )
}

test owner_only_withdraw_pays_owner_not_signer() fail {
  // Owner signs, but the designated payout goes to someone else.
  let t = withdraw_tx(active(0), 10 * ada, owner)
  spend(
    active(0),
    Withdraw { amount: 10 * ada },
    with_outputs(
      t,
      [
        account_output(policy_a, 95 * ada, next(active(0))),
        key_output(other_owner, 10 * ada),
      ],
    ),
  )
}

// -------------------------------------------------------- delegate_only ---

test delegate_only_rejects_pay_signed_by_owner() fail {
  let t = pay_tx(active(0), 3 * ada)
  pay(active(0), 3 * ada, Transaction { ..t, extra_signatories: [owner] })
}

test delegate_only_rejects_pay_signed_by_other() fail {
  let t = pay_tx(active(0), 3 * ada)
  pay(
    active(0),
    3 * ada,
    Transaction { ..t, extra_signatories: [other_owner] },
  )
}

test delegate_only_rejects_set_by_delegate() fail {
  spend(active(0), set_action(), set_tx(active(0), 25 * ada, delegate))
}

test delegate_only_rejects_fund_by_delegate() fail {
  spend(
    active(0),
    Fund { delta_principal: ada, delta_reserve: 0 },
    fund_tx(active(0), ada, 0, delegate),
  )
}

test delegate_only_rejects_revoke_by_delegate() fail {
  spend(active(0), Revoke, revoke_tx(active(0), delegate))
}

test delegate_only_rejects_withdraw_by_delegate() fail {
  spend(
    active(0),
    Withdraw { amount: ada },
    withdraw_tx(active(0), ada, delegate),
  )
}

test delegate_only_rejects_close_by_delegate() fail {
  transition.validate_spend(
    owner,
    Some(active(0)),
    Close,
    account_ref(0),
    close_tx(active(0), delegate),
  )
}

// -------------------------------------------------------- lifetime_limit ---

test lifetime_limit_rejects_one_over_ceiling() fail {
  pay(active(20 * ada + 1), 5 * ada, pay_tx(active(20 * ada + 1), 5 * ada))
}

test lifetime_limit_rejects_after_exhaustion() fail {
  pay(active(25 * ada), 1, pay_tx(active(25 * ada), 1))
}

/// Generated scenario: ceiling c, cap k and 8 steps of (kind, amount).
fn scenario() -> Fuzzer<(Int, Int, List<(Int, Int)>)> {
  let c <- testkit.and_then(testkit.int_between(1, 200 * ada))
  let k <- testkit.and_then(testkit.int_between(1, c))
  let step =
    testkit.and_then(
      testkit.int_between(0, 2),
      fn(kind) {
        testkit.map(testkit.int_between(0, 50 * ada), fn(n) { (kind, n) })
      },
    )
  testkit.map(testkit.list_of(step, 8), fn(steps) { (c, k, steps) })
}

/// Apply one generated step through the validator when the model admits it;
/// return the new (state, value). Fails the test if the validator refuses a
/// step the model admits.
fn apply_step(
  current: AccountDatum,
  value: Int,
  step: (Int, Int),
) -> (AccountDatum, Int) {
  let (kind, n) = step
  expect Some(ceiling) = current.ceiling
  let principal = value - current.reserve
  if kind == 0 {
    // Pay a in [1, cap] when within ceiling and principal.
    let a = 1 + n % current.cap
    if current.spent + a <= ceiling && a <= principal {
      let s = paid(current, a)
      expect
        spend(
          current,
          Pay { amount: a },
          continuing(
            policy_a,
            current,
            value,
            s,
            value - a,
            delegate,
            [key_output(merchant_key, a)],
          ),
        )
      (s, value - a)
    } else {
      (current, value)
    }
  } else if kind == 1 {
    // Owner top-up of principal.
    let dp = 1 + n
    let s = next(current)
    expect
      spend(
        current,
        Fund { delta_principal: dp, delta_reserve: 0 },
        continuing(policy_a, current, value, s, value + dp, owner, []),
      )
    (s, value + dp)
  } else {
    // Owner lowers the ceiling to some value in [max(spent, 1), ceiling].
    let floor =
      if current.spent > 0 {
        current.spent
      } else {
        1
      }
    if floor > ceiling {
      (current, value)
    } else {
      let limit = floor + n % ( ceiling - floor + 1 )
      let cap =
        if current.cap <= limit {
          current.cap
        } else {
          limit
        }
      let s =
        AccountDatum {
          ..next(current),
          ceiling: Some(limit),
          enabled: 1,
          delegate: Some(delegate),
          cap: cap,
          merchant: Some(merchant()),
          expiry_ms: expiry,
        }
      expect
        spend(
          current,
          Set {
            limit,
            delegate,
            cap,
            merchant: merchant(),
            expiry_ms: expiry,
          },
          continuing(policy_a, current, value, s, value, owner, []),
        )
      (s, value)
    }
  }
}

test lifetime_limit_property(input via scenario()) {
  let (c, k, steps) = input
  let start = AccountDatum { ..active(0), ceiling: Some(c), cap: k }
  let (final, _) =
    list_fold(
      steps,
      (start, 105 * ada),
      fn(step, acc) {
        let (s, v) = acc
        let (s2, v2) = apply_step(s, v, step)
        expect Some(c1) = s.ceiling
        expect Some(c2) = s2.ceiling
        // Ceiling never grows, spent never decreases and stays bounded.
        expect c2 <= c1
        expect s2.spent >= s.spent
        expect s2.spent <= c2
        (s2, v2)
      },
    )
  expect Some(cf) = final.ceiling
  final.spent <= cf && cf <= c
}

/// Generated overspend: ceiling c, cap k, amount a <= k, spent s <= c with
/// s + a > c.
fn overspend() -> Fuzzer<(Int, Int, Int, Int)> {
  let c <- testkit.and_then(testkit.int_between(1, 100 * ada))
  let k <- testkit.and_then(testkit.int_between(1, c))
  let a <- testkit.and_then(testkit.int_between(1, k))
  let r <- testkit.map(testkit.int_between(0, a - 1))
  (c, k, a, c - a + 1 + r)
}

test lifetime_limit_overspend_property(input via overspend()) fail {
  let (c, k, a, s) = input
  let current =
    AccountDatum { ..active(0), ceiling: Some(c), cap: k, spent: s }
  // Principal is ample (P = 1000 ADA): only the lifetime ceiling binds.
  pay(
    current,
    a,
    continuing(
      policy_a,
      current,
      1005 * ada,
      paid(current, a),
      1005 * ada - a,
      delegate,
      [key_output(merchant_key, a)],
    ),
  )
}

fn list_fold(xs: List<a>, acc: b, f: fn(a, b) -> b) -> b {
  when xs is {
    [] -> acc
    [x, ..rest] -> list_fold(rest, f(x, acc), f)
  }
}

// ----------------------------------------------------------- cap_bounds ---

test cap_bounds_pay_cap_ok() {
  pay(active(0), 5 * ada, pay_tx(active(0), 5 * ada))
}

test cap_bounds_pay_one_lovelace_ok() {
  pay(active(0), 1, pay_tx(active(0), 1))
}

test cap_bounds_rejects_cap_plus_one() fail {
  pay(active(0), 5 * ada + 1, pay_tx(active(0), 5 * ada + 1))
}

test cap_bounds_rejects_zero() fail {
  pay(active(0), 0, pay_tx(active(0), 0))
}

test cap_bounds_rejects_negative() fail {
  // spent 10 ADA keeps the successor well-formed, so the amount check decides.
  pay(active(10 * ada), -ada, pay_tx(active(10 * ada), -ada))
}

test cap_bounds_rejects_set_zero_cap() fail {
  let current = initial()
  let t = set_tx(current, 25 * ada, owner)
  spend(
    current,
    set_with(25 * ada, 0),
    with_outputs(
      t,
      [
        account_output(
          policy_a,
          105 * ada,
          AccountDatum { ..granted(current, 25 * ada), cap: 0 },
        ),
      ],
    ),
  )
}

test cap_bounds_rejects_set_cap_above_limit() fail {
  let current = initial()
  let t = set_tx(current, 4 * ada, owner)
  spend(
    current,
    set_with(4 * ada, 5 * ada),
    with_outputs(
      t,
      [account_output(policy_a, 105 * ada, granted(current, 4 * ada))],
    ),
  )
}

// --------------------------------------------------------- fixed_output ---

fn pay3_with(outputs: List<Output>) -> Bool {
  pay(active(0), 3 * ada, with_outputs(pay_tx(active(0), 3 * ada), outputs))
}

test fixed_output_rejects_other_recipient() fail {
  pay3_with([succ(active(0), 3 * ada), key_output(other_owner, 3 * ada)])
}

test fixed_output_rejects_missing_merchant_output() fail {
  pay3_with([succ(active(0), 3 * ada), key_output(delegate, 3 * ada)])
}

test fixed_output_rejects_short_amount() fail {
  pay3_with(
    [succ(active(0), 3 * ada), key_output(merchant_key, 3 * ada - 1)],
  )
}

test fixed_output_rejects_extra_amount() fail {
  pay3_with(
    [succ(active(0), 3 * ada), key_output(merchant_key, 3 * ada + 1)],
  )
}

test fixed_output_rejects_native_asset_to_merchant() fail {
  pay3_with(
    [
      succ(active(0), 3 * ada),
      Output {
        ..key_output(merchant_key, 3 * ada),
        value: assets.from_lovelace(3 * ada)
          |> assets.merge(assets.from_asset(testkit.foreign_script, "USD", 3)),
      },
    ],
  )
}

test fixed_output_rejects_split_merchant_outputs() fail {
  pay3_with(
    [
      succ(active(0), 3 * ada),
      key_output(merchant_key, 2 * ada),
      key_output(merchant_key, ada),
    ],
  )
}

test fixed_output_rejects_merchant_staked_variant() fail {
  pay3_with(
    [
      succ(active(0), 3 * ada),
      Output {
        ..key_output(merchant_key, 3 * ada),
        address: Address {
          payment_credential: VerificationKey(merchant_key),
          stake_credential: Some(Inline(VerificationKey(merchant_key))),
        },
      },
    ],
  )
}

test fixed_output_rejects_merchant_reference_script() fail {
  pay3_with(
    [
      succ(active(0), 3 * ada),
      Output {
        ..key_output(merchant_key, 3 * ada),
        reference_script: Some(policy_a),
      },
    ],
  )
}

test fixed_output_rejects_third_party_output() fail {
  pay3_with(
    [
      succ(active(0), 3 * ada),
      key_output(merchant_key, 3 * ada),
      key_output(other_owner, ada),
    ],
  )
}

test fixed_output_rejects_two_change_outputs() fail {
  pay3_with(
    [
      succ(active(0), 3 * ada),
      key_output(merchant_key, 3 * ada),
      key_output(delegate, 9 * ada),
      key_output(delegate, 9 * ada),
    ],
  )
}

test fixed_output_rejects_change_with_token() fail {
  pay3_with(
    [
      succ(active(0), 3 * ada),
      key_output(merchant_key, 3 * ada),
      Output {
        ..key_output(delegate, 9 * ada),
        value: assets.from_lovelace(9 * ada)
          |> assets.merge(assets.from_asset(testkit.foreign_script, "T", 1)),
      },
    ],
  )
}

test fixed_output_rejects_change_with_datum() fail {
  pay3_with(
    [
      succ(active(0), 3 * ada),
      key_output(merchant_key, 3 * ada),
      Output {
        ..key_output(delegate, 9 * ada),
        datum: DatumHash(
          #"9999999999999999999999999999999999999999999999999999999999999999",
        ),
      },
    ],
  )
}

test fixed_output_rejects_foreign_fee_input() fail {
  let t = pay_tx(active(0), 3 * ada)
  pay(
    active(0),
    3 * ada,
    Transaction {
      ..t,
      inputs: [
        account_input(account_ref(0), policy_a, 105 * ada, active(0)),
        wallet_input(wallet_ref(0), owner, 20 * ada),
      ],
    },
  )
}

test fixed_output_rejects_fee_input_with_token() fail {
  let t = pay_tx(active(0), 3 * ada)
  let w = wallet_input(wallet_ref(0), delegate, 20 * ada)
  pay(
    active(0),
    3 * ada,
    Transaction {
      ..t,
      inputs: [
        account_input(account_ref(0), policy_a, 105 * ada, active(0)),
        transaction.Input {
          ..w,
          output: Output {
            ..w.output,
            value: assets.from_lovelace(20 * ada)
              |> assets.merge(assets.from_asset(testkit.foreign_script, "T", 1)),
          },
        },
      ],
    },
  )
}

test fixed_output_rejects_mint_during_pay() fail {
  let t = pay_tx(active(0), 3 * ada)
  pay(
    active(0),
    3 * ada,
    Transaction {
      ..t,
      mint: assets.from_asset(testkit.foreign_script, "T", 1),
    },
  )
}

test fixed_output_rejects_withdrawal_during_pay() fail {
  let t = pay_tx(active(0), 3 * ada)
  pay(
    active(0),
    3 * ada,
    Transaction { ..t, withdrawals: [Pair(VerificationKey(delegate), 0)] },
  )
}

test fixed_output_rejects_certificate_during_pay() fail {
  let t = pay_tx(active(0), 3 * ada)
  pay(
    active(0),
    3 * ada,
    Transaction {
      ..t,
      certificates: [
        RegisterCredential {
          credential: VerificationKey(delegate),
          deposit: Never,
        },
      ],
    },
  )
}

test fixed_output_rejects_donation_during_pay() fail {
  let t = pay_tx(active(0), 3 * ada)
  pay(active(0), 3 * ada, Transaction { ..t, treasury_donation: Some(1) })
}

// -------------------------------------------------------- no_self_grant ---

fn pay3_successor(s: AccountDatum) -> Bool {
  pay3_with(
    [
      account_output(policy_a, 102 * ada, s),
      key_output(merchant_key, 3 * ada),
    ],
  )
}

test no_self_grant_rejects_raised_ceiling() fail {
  pay3_successor(
    AccountDatum { ..paid(active(0), 3 * ada), ceiling: Some(1000 * ada) },
  )
}

test no_self_grant_rejects_unchanged_spent() fail {
  pay3_successor(next(active(0)))
}

test no_self_grant_rejects_raised_cap() fail {
  pay3_successor(AccountDatum { ..paid(active(0), 3 * ada), cap: 50 * ada })
}

test no_self_grant_rejects_new_delegate() fail {
  pay3_successor(
    AccountDatum { ..paid(active(0), 3 * ada), delegate: Some(other_owner) },
  )
}

test no_self_grant_rejects_new_merchant() fail {
  pay3_successor(
    AccountDatum {
      ..paid(active(0), 3 * ada),
      merchant: Some(testkit.key_address(other_owner)),
    },
  )
}

test no_self_grant_rejects_extended_expiry() fail {
  pay3_successor(
    AccountDatum { ..paid(active(0), 3 * ada), expiry_ms: expiry + 1 },
  )
}

test no_self_grant_rejects_reserve_shift() fail {
  pay3_successor(
    AccountDatum { ..paid(active(0), 3 * ada), reserve: 0 },
  )
}

test no_self_grant_rejects_delegate_equal_owner() fail {
  let current = initial()
  let t = set_tx(current, 25 * ada, owner)
  spend(
    current,
    Set {
      limit: 25 * ada,
      delegate: owner,
      cap: 5 * ada,
      merchant: merchant(),
      expiry_ms: expiry,
    },
    with_outputs(
      t,
      [
        account_output(
          policy_a,
          105 * ada,
          AccountDatum { ..granted(current, 25 * ada), delegate: Some(owner) },
        ),
      ],
    ),
  )
}

fn set_merchant(m: Address) -> Bool {
  let current = initial()
  let t = set_tx(current, 25 * ada, owner)
  spend(
    current,
    Set {
      limit: 25 * ada,
      delegate,
      cap: 5 * ada,
      merchant: m,
      expiry_ms: expiry,
    },
    with_outputs(
      t,
      [
        account_output(
          policy_a,
          105 * ada,
          AccountDatum { ..granted(current, 25 * ada), merchant: Some(m) },
        ),
      ],
    ),
  )
}

test no_self_grant_rejects_merchant_is_delegate() fail {
  set_merchant(testkit.key_address(delegate))
}

test no_self_grant_rejects_merchant_is_owner() fail {
  set_merchant(testkit.key_address(owner))
}

test no_self_grant_rejects_script_merchant() fail {
  set_merchant(identity.account_address(policy_a))
}

test no_self_grant_rejects_staked_merchant() fail {
  set_merchant(
    Address {
      payment_credential: VerificationKey(merchant_key),
      stake_credential: Some(Inline(VerificationKey(merchant_key))),
    },
  )
}

test no_self_grant_set_other_merchant_ok() {
  set_merchant(testkit.key_address(other_owner))
}

test no_self_grant_rejects_set_datum_mismatch() fail {
  // Owner-signed Set whose successor does not match the action fields.
  let current = initial()
  let t = set_tx(current, 25 * ada, owner)
  spend(
    current,
    set_action(),
    with_outputs(
      t,
      [
        account_output(
          policy_a,
          105 * ada,
          AccountDatum { ..granted(current, 25 * ada), cap: 6 * ada },
        ),
      ],
    ),
  )
}

// ------------------------------------------------------- revoked_expired ---

fn pay_in(lower: IntervalBound, upper: IntervalBound) -> Bool {
  let t = pay_tx(active(0), 3 * ada)
  pay(
    active(0),
    3 * ada,
    Transaction {
      ..t,
      validity_range: Interval { lower_bound: lower, upper_bound: upper },
    },
  )
}

fn lo() -> IntervalBound {
  IntervalBound { bound_type: Finite(window_lo), is_inclusive: True }
}

test revoked_expired_upper_inclusive_before_expiry_ok() {
  pay_in(lo(), IntervalBound { bound_type: Finite(expiry - 1), is_inclusive: True })
}

test revoked_expired_upper_exclusive_at_expiry_ok() {
  pay_in(lo(), IntervalBound { bound_type: Finite(expiry), is_inclusive: False })
}

test revoked_expired_rejects_upper_inclusive_at_expiry() fail {
  pay_in(lo(), IntervalBound { bound_type: Finite(expiry), is_inclusive: True })
}

test revoked_expired_rejects_after_expiry() fail {
  pay_in(
    IntervalBound { bound_type: Finite(expiry + 1), is_inclusive: True },
    IntervalBound { bound_type: Finite(expiry + 1000), is_inclusive: True },
  )
}

test revoked_expired_rejects_open_upper() fail {
  pay_in(lo(), IntervalBound { bound_type: PositiveInfinity, is_inclusive: True })
}

test revoked_expired_rejects_open_lower() fail {
  pay_in(
    IntervalBound { bound_type: NegativeInfinity, is_inclusive: True },
    IntervalBound { bound_type: Finite(window_hi), is_inclusive: True },
  )
}

test revoked_expired_rejects_pay_after_revoke() fail {
  let current = revoked(active(3 * ada))
  pay(current, ada, pay_tx(current, ada))
}

test revoked_expired_rejects_disabled_with_fields() fail {
  // Even if fields were left in place, enabled = 0 refuses Pay.
  let current = AccountDatum { ..active(3 * ada), enabled: 0 }
  pay(current, ada, pay_tx(current, ada))
}

test revoked_expired_rejects_partial_revoke() fail {
  let current = active(3 * ada)
  let t = revoke_tx(current, owner)
  spend(
    current,
    Revoke,
    with_outputs(
      t,
      [
        account_output(
          policy_a,
          105 * ada,
          AccountDatum { ..revoked(current), delegate: Some(delegate) },
        ),
      ],
    ),
  )
}

test revoked_expired_rejects_revoke_resetting_spent() fail {
  let current = active(3 * ada)
  let t = revoke_tx(current, owner)
  spend(
    current,
    Revoke,
    with_outputs(
      t,
      [
        account_output(
          policy_a,
          105 * ada,
          AccountDatum { ..revoked(current), spent: 0 },
        ),
      ],
    ),
  )
}

test revoked_expired_rejects_set_expiry_not_future() fail {
  let current = initial()
  let t = set_tx(current, 25 * ada, owner)
  spend(
    current,
    Set {
      limit: 25 * ada,
      delegate,
      cap: 5 * ada,
      merchant: merchant(),
      expiry_ms: window_hi,
    },
    with_outputs(
      t,
      [
        account_output(
          policy_a,
          105 * ada,
          AccountDatum { ..granted(current, 25 * ada), expiry_ms: window_hi },
        ),
      ],
    ),
  )
}

test revoked_expired_rejects_set_open_upper() fail {
  let t = set_tx(initial(), 25 * ada, owner)
  spend(
    initial(),
    set_action(),
    Transaction {
      ..t,
      validity_range: Interval {
        lower_bound: lo(),
        upper_bound: IntervalBound {
          bound_type: PositiveInfinity,
          is_inclusive: True,
        },
      },
    },
  )
}

// --------------------------------------------------- distinct_instances ---

test distinct_instances_rejects_successor_at_other_instance() fail {
  pay3_with(
    [
      account_output(policy_b, 102 * ada, paid(active(0), 3 * ada)),
      key_output(merchant_key, 3 * ada),
    ],
  )
}

test distinct_instances_rejects_second_account_input() fail {
  let t = pay_tx(active(0), 3 * ada)
  pay(
    active(0),
    3 * ada,
    Transaction {
      ..t,
      inputs: [
        account_input(account_ref(1), policy_b, 50 * ada, active(0)),
        ..t.inputs
      ],
    },
  )
}

test distinct_instances_other_owner_cannot_administer() fail {
  // Instance parameterized by other_owner refuses this owner's Revoke.
  transition.validate_spend(
    other_owner,
    Some(active(0)),
    Revoke,
    account_ref(0),
    revoke_tx(active(0), owner),
  )
}

test distinct_instances_pay_on_instance_b_ok() {
  let current = active(0)
  transition.validate_spend(
    other_owner,
    Some(current),
    Pay { amount: 3 * ada },
    account_ref(0),
    continuing(
      policy_b,
      current,
      105 * ada,
      paid(current, 3 * ada),
      102 * ada,
      delegate,
      [key_output(merchant_key, 3 * ada)],
    ),
  )
}

// --------------------------------------------------- value_conservation ---

test value_conservation_fund_reserve_ok() {
  spend(
    active(0),
    Fund { delta_principal: 0, delta_reserve: 2 * ada },
    fund_tx(active(0), 0, 2 * ada, owner),
  )
}

test value_conservation_rejects_fund_value_short() fail {
  let t = fund_tx(active(0), 10 * ada, 0, owner)
  spend(
    active(0),
    Fund { delta_principal: 10 * ada, delta_reserve: 0 },
    with_outputs(
      t,
      [account_output(policy_a, 115 * ada - 1, next(active(0)))],
    ),
  )
}

test value_conservation_rejects_fund_reserve_unrecorded() fail {
  let t = fund_tx(active(0), 0, 2 * ada, owner)
  spend(
    active(0),
    Fund { delta_principal: 0, delta_reserve: 2 * ada },
    with_outputs(t, [account_output(policy_a, 107 * ada, next(active(0)))]),
  )
}

test value_conservation_rejects_fund_negative_delta() fail {
  spend(
    active(0),
    Fund { delta_principal: -ada, delta_reserve: 2 * ada },
    fund_tx(active(0), -ada, 2 * ada, owner),
  )
}

test value_conservation_rejects_fund_zero() fail {
  spend(
    active(0),
    Fund { delta_principal: 0, delta_reserve: 0 },
    fund_tx(active(0), 0, 0, owner),
  )
}

test value_conservation_withdraw_all_principal_ok() {
  spend(
    active(0),
    Withdraw { amount: 100 * ada },
    withdraw_tx(active(0), 100 * ada, owner),
  )
}

test value_conservation_rejects_withdraw_into_reserve() fail {
  spend(
    active(0),
    Withdraw { amount: 100 * ada + 1 },
    withdraw_tx(active(0), 100 * ada + 1, owner),
  )
}

test value_conservation_rejects_withdraw_zero() fail {
  spend(active(0), Withdraw { amount: 0 }, withdraw_tx(active(0), 0, owner))
}

test value_conservation_rejects_withdraw_overpaid_successor() fail {
  let t = withdraw_tx(active(0), 10 * ada, owner)
  spend(
    active(0),
    Withdraw { amount: 10 * ada },
    with_outputs(
      t,
      [
        account_output(policy_a, 96 * ada, next(active(0))),
        key_output(owner, 10 * ada),
      ],
    ),
  )
}

test value_conservation_rejects_withdraw_payout_datum() fail {
  let t = withdraw_tx(active(0), 10 * ada, owner)
  spend(
    active(0),
    Withdraw { amount: 10 * ada },
    with_outputs(
      t,
      [
        account_output(policy_a, 95 * ada, next(active(0))),
        Output {
          ..key_output(owner, 10 * ada),
          datum: InlineDatum(testkit.ada),
        },
      ],
    ),
  )
}

test value_conservation_rejects_revoke_value_change() fail {
  let t = revoke_tx(active(0), owner)
  spend(
    active(0),
    Revoke,
    with_outputs(t, [account_output(policy_a, 104 * ada, revoked(active(0)))]),
  )
}

test value_conservation_rejects_set_value_change() fail {
  let t = set_tx(initial(), 25 * ada, owner)
  spend(
    initial(),
    set_action(),
    with_outputs(
      t,
      [account_output(policy_a, 104 * ada, granted(initial(), 25 * ada))],
    ),
  )
}

test value_conservation_rejects_seq_unchanged() fail {
  pay3_successor(AccountDatum { ..paid(active(0), 3 * ada), seq: 5 })
}

test value_conservation_rejects_seq_plus_two() fail {
  pay3_successor(AccountDatum { ..paid(active(0), 3 * ada), seq: 7 })
}

test value_conservation_rejects_successor_extra_token() fail {
  pay3_with(
    [
      Output {
        ..succ(active(0), 3 * ada),
        value: succ(active(0), 3 * ada).value
          |> assets.merge(assets.from_asset(testkit.foreign_script, "T", 1)),
      },
      key_output(merchant_key, 3 * ada),
    ],
  )
}

test value_conservation_rejects_successor_without_marker() fail {
  pay3_with(
    [
      Output {
        ..succ(active(0), 3 * ada),
        value: assets.from_lovelace(102 * ada),
      },
      key_output(merchant_key, 3 * ada),
    ],
  )
}

test value_conservation_rejects_two_successors() fail {
  pay3_with(
    [
      succ(active(0), 3 * ada),
      Output {
        ..key_output(owner, 2 * ada),
        address: identity.account_address(policy_a),
      },
      key_output(merchant_key, 3 * ada),
    ],
  )
}

test value_conservation_rejects_missing_successor() fail {
  pay3_with([key_output(merchant_key, 3 * ada)])
}

test value_conservation_rejects_successor_reference_script() fail {
  pay3_with(
    [
      Output { ..succ(active(0), 3 * ada), reference_script: Some(policy_a) },
      key_output(merchant_key, 3 * ada),
    ],
  )
}

test value_conservation_rejects_successor_datum_hash() fail {
  pay3_with(
    [
      Output {
        ..succ(active(0), 3 * ada),
        datum: DatumHash(
          #"9999999999999999999999999999999999999999999999999999999999999999",
        ),
      },
      key_output(merchant_key, 3 * ada),
    ],
  )
}

test value_conservation_rejects_marker_mint_on_fund() fail {
  let t = fund_tx(active(0), ada, 0, owner)
  spend(
    active(0),
    Fund { delta_principal: ada, delta_reserve: 0 },
    Transaction { ..t, mint: marker(policy_a, 1) },
  )
}

test value_conservation_rejects_marker_burn_on_withdraw() fail {
  let t = withdraw_tx(active(0), ada, owner)
  spend(
    active(0),
    Withdraw { amount: ada },
    Transaction { ..t, mint: marker(policy_a, -1) },
  )
}

test value_conservation_rejects_negative_principal_state() fail {
  // An input whose lovelace is below its recorded reserve is inconsistent.
  let current = active(0)
  spend(
    current,
    Withdraw { amount: 1 },
    continuing(
      policy_a,
      current,
      4 * ada,
      next(current),
      4 * ada - 1,
      owner,
      [key_output(owner, 1)],
    ),
  )
}

/// Generated action: (kind 0..4, amount).
fn action_input() -> Fuzzer<(Int, Int)> {
  let kind <- testkit.and_then(testkit.int_between(0, 4))
  let n <- testkit.map(testkit.int_between(1, 100 * ada))
  (kind, n)
}

/// Exact expected (action, successor state, successor value, extra outputs,
/// signer) for a generated action from active(3 ADA) at V = 105 ADA.
fn expected(kind: Int, n: Int) {
  let current = active(3 * ada)
  if kind == 0 {
    let dr = n % ( 3 * ada )
    (
      Fund { delta_principal: n, delta_reserve: dr },
      AccountDatum { ..next(current), reserve: current.reserve + dr },
      105 * ada + n + dr,
      [],
      owner,
    )
  } else if kind == 1 {
    (Withdraw { amount: n }, next(current), 105 * ada - n, [key_output(owner, n)], owner)
  } else if kind == 2 {
    let a = 1 + n % ( 5 * ada )
    (
      Pay { amount: a },
      paid(current, a),
      105 * ada - a,
      [key_output(merchant_key, a)],
      delegate,
    )
  } else if kind == 3 {
    (Revoke, revoked(current), 105 * ada, [], owner)
  } else {
    let limit = 3 * ada + n % ( 22 * ada + 1 )
    let cap =
      if limit < 5 * ada {
        limit
      } else {
        5 * ada
      }
    (
      Set { limit, delegate, cap, merchant: merchant(), expiry_ms: expiry },
      AccountDatum { ..granted(current, limit), cap: cap },
      105 * ada,
      [],
      owner,
    )
  }
}

test value_conservation_property(input via action_input()) {
  let (kind, n) = input
  let current = active(3 * ada)
  let (action, s, v, extra, signer) = expected(kind, n)
  let ok =
    spend(
      current,
      action,
      continuing(policy_a, current, 105 * ada, s, v, signer, extra),
    )
  // Reserve only moves by an explicit Fund delta; principal changes by the
  // exact action amount and never goes negative.
  ok && v - s.reserve >= 0 && s.seq == current.seq + 1
}

/// Generated action plus a non-zero successor-value perturbation.
fn perturbed() -> Fuzzer<(Int, Int, Int)> {
  let kind <- testkit.and_then(testkit.int_between(0, 4))
  let n <- testkit.and_then(testkit.int_between(1, 100 * ada))
  let d <- testkit.map(testkit.int_between(1, 2 * ada))
  (kind, n, d)
}

test value_conservation_perturbed_property(input via perturbed()) fail {
  let (kind, n, d) = input
  let current = active(3 * ada)
  let (action, s, v, extra, signer) = expected(kind, n)
  spend(
    current,
    action,
    continuing(policy_a, current, 105 * ada, s, v + d, signer, extra),
  )
}

// ------------------------------------------- key-hash length (E01-T03 fix) ---
// Carried PR #16 review finding: Set must refuse delegate and merchant key
// hashes that are not exactly 28 bytes, independently of off-chain schemas.

fn set_delegate(d: ByteArray) -> Bool {
  let current = initial()
  let t = set_tx(current, 25 * ada, owner)
  spend(
    current,
    Set {
      limit: 25 * ada,
      delegate: d,
      cap: 5 * ada,
      merchant: merchant(),
      expiry_ms: expiry,
    },
    with_outputs(
      t,
      [
        account_output(
          policy_a,
          105 * ada,
          AccountDatum { ..granted(current, 25 * ada), delegate: Some(d) },
        ),
      ],
    ),
  )
}

const key27 = #"222222222222222222222222222222222222222222222222222222"

const key29 = #"2222222222222222222222222222222222222222222222222222222222"

const merchant27 = #"333333333333333333333333333333333333333333333333333333"

const merchant29 = #"3333333333333333333333333333333333333333333333333333333333"

test no_self_grant_delegate_hash_28_ok() {
  set_delegate(#"44444444444444444444444444444444444444444444444444444444")
}

test no_self_grant_rejects_delegate_hash_27() fail {
  set_delegate(key27)
}

test no_self_grant_rejects_delegate_hash_29() fail {
  set_delegate(key29)
}

test no_self_grant_rejects_delegate_hash_empty() fail {
  set_delegate(#"")
}

test no_self_grant_rejects_merchant_hash_27() fail {
  set_merchant(testkit.key_address(merchant27))
}

test no_self_grant_rejects_merchant_hash_29() fail {
  set_merchant(testkit.key_address(merchant29))
}

test no_self_grant_rejects_merchant_hash_empty() fail {
  set_merchant(testkit.key_address(#""))
}

test hash_lengths_fixture_sanity() {
  and {
    bytearray.length(key27) == 27,
    bytearray.length(key29) == 29,
    bytearray.length(merchant27) == 27,
    bytearray.length(merchant29) == 29,
    bytearray.length(delegate) == 28,
    bytearray.length(merchant_key) == 28,
  }
}
