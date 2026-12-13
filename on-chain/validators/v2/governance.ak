//// WarpPact Protocol V2 multisig/DAO governance and delayed recovery validator (Plutus V3).
////
//// Specification: planning/v2/04-FINANCIAL-PROTOCOL.md, 05-POLICY-SYSTEM.md,
//// 08-SECURITY-INVARIANTS.md, blueprint/v2/registry.json (C-V2-13, C-BIZ-07, C-INV-13).
////
//// A spend must carry the Blake2b-256 digest of
//// [genesis32, ref, version, nonce, action, expiry] and fit in a validity range
//// that ends by the proposal's expiry. After that v2/core/transition applies
//// every vault rule: owner, approval and recovery quorums, budgets and counters,
//// version bumps that void older proposals, and the recovery delay and freeze.

use aiken/builtin
use aiken/cbor
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash, blake2b_256}
use aiken/interval.{Finite, Interval, IntervalBound}
use aiken/primitive/bytearray
use cardano/address.{Address, Script, VerificationKey as KeyCredential}
use cardano/assets.{PolicyId, from_asset, from_lovelace}
use cardano/certificate.{RegisterCredential}
use cardano/script_context.{Publishing, ScriptContext, Withdrawing}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  placeholder,
} as cardano_tx
use v2/core/guard_hash.{guard_hash}
use v2/core/identity
use v2/core/transition
use v2/core/types.{
  Action, Allocate, Balance, Cancel, Close, Configure, Counter, Create, Fee,
  Finish, Fund, Grant, Merchant, Owners, Pay, Pending, Recovery, Rotate, Rule,
  Settings, Start, Sweep, VaultState, Withdraw, ada_asset, is_hash28,
  marker_name, owners_hash,
}

/// Governance spend redeemer matching 05-POLICY-SYSTEM.md and blueprint/v2/registry.json:
/// GovernanceEnvelope(ref, version, nonce, reserveIncrease, expiry, digest, signers, action).
pub type GovernanceEnvelope {
  ref: OutputReference,
  version: Int,
  nonce: Int,
  reserve_increase: Int,
  expiry: Int,
  digest: ByteArray,
  signers: List<VerificationKeyHash>,
  action: Action,
}

/// Default 7-day owner recovery delay in milliseconds (604,800,000 ms).
pub const default_recovery_delay_ms: Int = 604800000

/// True when `xs` is strictly ascending and every element is a 28-byte key hash.
pub fn is_unique_sorted_keys(xs: List<ByteArray>) -> Bool {
  when xs is {
    [] -> True
    [x] -> is_hash28(x)
    [x, y, ..rest] ->
      is_hash28(x) && bytearray.compare(x, y) == Less && is_unique_sorted_keys(
        [y, ..rest],
      )
  }
}

/// Canonical Blake2b-256 governance proposal digest over Plutus Data CBOR:
/// [genesis32, ref, version, nonce, action, expiry].
pub fn proposal_digest(
  genesis32: ByteArray,
  ref: OutputReference,
  version: Int,
  nonce: Int,
  action: Action,
  expiry: Int,
) -> ByteArray {
  let raw_ref: Data = ref
  let raw_action: Data = action
  let items: List<Data> = [
    builtin.b_data(genesis32),
    raw_ref,
    builtin.i_data(version),
    builtin.i_data(nonce),
    raw_action,
    builtin.i_data(expiry),
  ]
  let payload: Data = items
  blake2b_256(cbor.serialise(payload))
}

/// Governance spend: the proposal binding, then the same vault rules as
/// v2/core, including its counters, budgets, windows and hours.
pub fn validate_spend(
  genesis32: ByteArray,
  datum: Option<VaultState>,
  envelope: GovernanceEnvelope,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  let
      GovernanceEnvelope {
        ref,
        version,
        nonce,
        reserve_increase,
        expiry,
        digest,
        signers,
        action,
      }
    = envelope
  expect and {
      digest == proposal_digest(genesis32, ref, version, nonce, action, expiry),
      transition.bound_upper(tx.validity_range.upper_bound) <= expiry,
      is_unique_sorted_keys(signers),
      list.all(signers, fn(s) { list.has(tx.extra_signatories, s) }),
    }
  transition.validate_action(
    genesis32,
    datum,
    ref,
    version,
    nonce,
    reserve_increase,
    action,
    own_ref,
    tx,
  )
}

validator governance(
  genesis32: ByteArray,
  seed: OutputReference,
  initial_owners_hash32: ByteArray,
) {
  mint(redeemer: Action, own_policy: PolicyId, tx: Transaction) {
    when redeemer is {
      Create ->
        identity.validate_create(
          genesis32,
          seed,
          initial_owners_hash32,
          own_policy,
          tx,
        )
      Close -> identity.validate_destroy(own_policy, tx)
      _ -> False
    }
  }

  spend(
    datum: Option<VaultState>,
    envelope: GovernanceEnvelope,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    validate_spend(genesis32, datum, envelope, own_ref, tx)
  }

  else(_) {
    fail
  }
}

// ------------------------------------------------------------------ tests ---

const ada: Int = 1000000

const test_genesis: ByteArray =
  #"9999999999999999999999999999999999999999999999999999999999999999"

const other_genesis: ByteArray =
  #"8888888888888888888888888888888888888888888888888888888888888888"

const key1: ByteArray =
  #"11111111111111111111111111111111111111111111111111111111"

const key2: ByteArray =
  #"22222222222222222222222222222222222222222222222222222222"

const key3: ByteArray =
  #"33333333333333333333333333333333333333333333333333333333"

const key4: ByteArray =
  #"44444444444444444444444444444444444444444444444444444444"

const key5: ByteArray =
  #"55555555555555555555555555555555555555555555555555555555"

const attacker_key: ByteArray =
  #"77777777777777777777777777777777777777777777777777777777"

const policy_h: ByteArray =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const foreign_policy: ByteArray =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const merchant_id: ByteArray =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const grant_id: ByteArray =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const intent_id: ByteArray =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const lock_datum_hash: ByteArray =
  #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const seed_tx_id: ByteArray =
  #"0000000000000000000000000000000000000000000000000000000000000000"

const own_tx_id: ByteArray =
  #"6666666666666666666666666666666666666666666666666666666666666666"

const next_tx_id: ByteArray =
  #"7777777777777777777777777777777777777777777777777777777777777777"

fn seed_ref() -> OutputReference {
  OutputReference { transaction_id: seed_tx_id, output_index: 0 }
}

fn own_ref() -> OutputReference {
  OutputReference { transaction_id: own_tx_id, output_index: 0 }
}

fn next_ref() -> OutputReference {
  OutputReference { transaction_id: next_tx_id, output_index: 0 }
}

fn ext_ref() -> OutputReference {
  OutputReference { transaction_id: next_tx_id, output_index: 1 }
}

fn addr_key(k: ByteArray) -> Address {
  Address { payment_credential: KeyCredential(k), stake_credential: None }
}

fn owners_2of3() -> Owners {
  Owners { threshold: 2, keys: [key1, key2, key3] }
}

fn owners_1of1() -> Owners {
  Owners { threshold: 1, keys: [key1] }
}

fn base_recovery() -> Recovery {
  Recovery {
    owners: Owners { threshold: 2, keys: [key3, key4, key5] },
    delay_ms: default_recovery_delay_ms,
  }
}

fn base_rule() -> Rule {
  Rule {
    asset: ada_asset,
    single: Some(5 * ada),
    total: Some(25 * ada),
    count: Some(10),
    windows: [],
    hours: [],
    approval_above: Some(2 * ada),
    max_network_fee: 2 * ada,
    max_attachment: 2 * ada,
    max_collateral: 5 * ada,
  }
}

fn base_settings() -> Settings {
  Settings {
    vault_rules: [base_rule()],
    merchants: [
      Merchant {
        id: merchant_id,
        address_data: addr_key(key2),
        rules: [base_rule()],
      },
    ],
    denied_addresses: [addr_key(attacker_key)],
    fee: Fee { bps: 25, destination: addr_key(key1), threshold_by_asset: [] },
    approval_owners: owners_2of3(),
  }
}

fn base_grant() -> Grant {
  Grant {
    id: grant_id,
    key: key2,
    session_key: None,
    start: 1000,
    end: 90000000,
    active: True,
    rules: [base_rule()],
  }
}

fn initial_state() -> VaultState {
  VaultState {
    version: 0,
    nonce: 0,
    owners: owners_2of3(),
    recovery: Some(base_recovery()),
    paused: False,
    reserve: 2 * ada,
    balances: [Balance { asset: ada_asset, principal: 10 * ada, accrued: 0 }],
    settings: base_settings(),
    grants: [base_grant()],
    counters: [],
    pending: None,
  }
}

fn create_state() -> VaultState {
  VaultState { ..initial_state(), grants: [] }
}

fn vault_out(h: ByteArray, st: VaultState) -> Output {
  let raw: Data = st
  Output {
    address: identity.account_address(h),
    value: identity.expected_value(h, st),
    datum: InlineDatum(raw),
    reference_script: None,
  }
}

fn vault_in(ref: OutputReference, h: ByteArray, st: VaultState) -> Input {
  Input { output_reference: ref, output: vault_out(h, st) }
}

fn key_in(ref: OutputReference, k: ByteArray, lovelace: Int) -> Input {
  Input {
    output_reference: ref,
    output: Output {
      address: addr_key(k),
      value: from_lovelace(lovelace),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

fn key_out(k: ByteArray, lovelace: Int) -> Output {
  Output {
    address: addr_key(k),
    value: from_lovelace(lovelace),
    datum: NoDatum,
    reference_script: None,
  }
}

fn tx_window(lo: Int, hi: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound { bound_type: Finite(lo), is_inclusive: True },
    upper_bound: IntervalBound { bound_type: Finite(hi), is_inclusive: False },
  }
}

fn make_envelope(
  ref: OutputReference,
  st: VaultState,
  reserve_increase: Int,
  expiry: Int,
  signers: List<VerificationKeyHash>,
  action: Action,
) -> GovernanceEnvelope {
  let digest = proposal_digest(
    test_genesis,
    ref,
    st.version,
    st.nonce,
    action,
    expiry,
  )
  GovernanceEnvelope {
    ref,
    version: st.version,
    nonce: st.nonce,
    reserve_increase,
    expiry,
    digest,
    signers,
    action,
  }
}

/// Transaction that also runs v2/guard for vault `policy_h`.
fn with_guard(tx: Transaction) -> Transaction {
  let credential = Script(guard_hash)
  let h: Data = policy_h
  Transaction {
    ..tx,
    withdrawals: [Pair(credential, 0)],
    redeemers: [Pair(cardano_tx.Withdraw(credential), h)],
  }
}

fn spend_at(
  st: VaultState,
  env: GovernanceEnvelope,
  ref: OutputReference,
  tx: Transaction,
) -> Bool {
  governance.spend(
    test_genesis,
    seed_ref(),
    owners_hash(owners_2of3()),
    Some(st),
    env,
    ref,
    tx,
  )
}

fn create_with(owners: Owners, signatories: List<ByteArray>) -> Bool {
  governance.mint(
    test_genesis,
    seed_ref(),
    owners_hash(owners),
    Create,
    policy_h,
    with_guard(
      Transaction {
        ..placeholder,
        inputs: [key_in(seed_ref(), key1, 20 * ada)],
        outputs: [vault_out(policy_h, VaultState { ..create_state(), owners })],
        mint: from_asset(policy_h, marker_name, 1),
        extra_signatories: signatories,
      },
    ),
  )
}

test gov_create_ok() {
  create_with(owners_1of1(), [key1]) && create_with(owners_2of3(), [key1, key2])
}

test gov_create_below_threshold_denied() {
  !create_with(owners_2of3(), [key1, key1])
}

fn configure_tx(
  st: VaultState,
  settings: Settings,
) -> (GovernanceEnvelope, Transaction) {
  let env = make_envelope(
    own_ref(),
    st,
    0,
    5000000,
    [key1, key2],
    Configure { settings, grants: [base_grant()], paused: True },
  )
  let next = VaultState { ..st, version: 1, nonce: 1, paused: True, settings }
  (
    env,
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st)],
      outputs: [vault_out(policy_h, next)],
      validity_range: tx_window(1000000, 5000000),
      extra_signatories: [key1, key2],
    },
  )
}

test gov_configure_ok() {
  let st0 = initial_state()
  let (env, tx) = configure_tx(
    st0,
    Settings { ..base_settings(), denied_addresses: [] },
  )
  spend_at(st0, env, own_ref(), with_guard(tx))
}

test gov_configure_without_guard_denied() fail {
  let st0 = initial_state()
  let (env, tx) = configure_tx(
    st0,
    Settings { ..base_settings(), denied_addresses: [] },
  )
  spend_at(st0, env, own_ref(), tx)
}

fn life_counter(scope: Int, id: ByteArray, spent: Int, count: Int) -> Counter {
  Counter { scope, id, asset: ada_asset, kind: 0, index: 0, spent, count }
}

fn life_counters(spent: Int, count: Int) -> List<Counter> {
  [
    life_counter(0, identity.vault_id(policy_h), spent, count),
    life_counter(1, grant_id, spent, count),
    life_counter(2, merchant_id, spent, count),
  ]
}

/// A payment of `q` from `st`, whose successor carries `counters`.
fn pay_with(
  st: VaultState,
  q: Int,
  counters: List<Counter>,
  signers: List<ByteArray>,
) -> Bool {
  let fee = q * 25 / 10000
  let next = VaultState {
    ..st,
    nonce: st.nonce + 1,
    balances: [
      Balance { asset: ada_asset, principal: 10 * ada - q - fee, accrued: fee },
    ],
    counters,
  }
  let env = make_envelope(
    own_ref(),
    st,
    0,
    5000000,
    signers,
    Pay {
      grant: grant_id,
      merchant: merchant_id,
      asset: ada_asset,
      q,
      intent: intent_id,
    },
  )
  spend_at(
    st,
    env,
    own_ref(),
    Transaction {
      ..placeholder,
      inputs: [
        vault_in(own_ref(), policy_h, st),
        key_in(ext_ref(), key1, 5 * ada),
      ],
      outputs: [
        vault_out(policy_h, next),
        key_out(key2, q),
        key_out(key1, 4800000),
      ],
      fee: 200000,
      validity_range: tx_window(100000, 160000),
      extra_signatories: signers,
    },
  )
}

test gov_pay_by_delegate_updates_counters_ok() {
  pay_with(initial_state(), 1 * ada, life_counters(1002500, 1), [key2])
}

test gov_pay_above_threshold_with_approval_ok() {
  pay_with(initial_state(), 3 * ada, life_counters(3007500, 1), [key1, key2])
}

test gov_pay_above_threshold_without_approval_denied() fail {
  pay_with(initial_state(), 3 * ada, life_counters(3007500, 1), [key2])
}

/// A delegate may not leave the counters as they were and spend again.
test gov_pay_with_stale_counters_denied() {
  !pay_with(initial_state(), 1 * ada, [], [key2])
}

test gov_pay_with_forged_counters_denied() {
  !pay_with(initial_state(), 1 * ada, life_counters(1, 1), [key2])
}

/// 24 ADA of the 25 ADA lifetime limit is spent, 1 ADA plus its fee is over.
test gov_pay_over_lifetime_total_denied() fail {
  pay_with(
    VaultState { ..initial_state(), counters: life_counters(24 * ada, 9) },
    1 * ada,
    life_counters(25002500, 10),
    [key2],
  )
}

/// All ten uses are gone even though the amount still fits.
test gov_pay_over_use_count_denied() fail {
  pay_with(
    VaultState { ..initial_state(), counters: life_counters(1 * ada, 10) },
    1 * ada,
    life_counters(2002500, 11),
    [key2],
  )
}

test gov_allocate_ok() {
  let st0 = initial_state()
  let target = Address {
    payment_credential: Script(foreign_policy),
    stake_credential: None,
  }
  let env = make_envelope(
    own_ref(),
    st0,
    0,
    5000000,
    [key2, key3],
    Allocate {
      target_address: target,
      datum_hash: lock_datum_hash,
      asset: ada_asset,
      q: 2 * ada,
    },
  )
  let next = VaultState {
    ..st0,
    nonce: 1,
    balances: [Balance { asset: ada_asset, principal: 8 * ada, accrued: 0 }],
  }
  spend_at(
    st0,
    env,
    own_ref(),
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st0)],
      outputs: [
        vault_out(policy_h, next),
        Output {
          address: target,
          value: from_lovelace(2 * ada),
          datum: DatumHash(lock_datum_hash),
          reference_script: None,
        },
      ],
      validity_range: tx_window(100000, 200000),
      extra_signatories: [key2, key3],
    },
  )
}

test gov_close_ok() {
  let st0 = initial_state()
  let env = make_envelope(own_ref(), st0, 0, 5000000, [key1, key3], Close)
  let tx = Transaction {
    ..placeholder,
    inputs: [vault_in(own_ref(), policy_h, st0)],
    outputs: [key_out(key1, 12 * ada)],
    mint: from_asset(policy_h, marker_name, -1),
    validity_range: tx_window(100000, 200000),
    extra_signatories: [key1, key3],
  }
  governance.mint(
    test_genesis,
    seed_ref(),
    owners_hash(owners_2of3()),
    Close,
    policy_h,
    tx,
  ) && spend_at(st0, env, own_ref(), tx)
}

/// Burning the marker under any other action is refused by the spend side.
test gov_burn_outside_close_denied() fail {
  let st0 = initial_state()
  let (env, tx) = withdraw_tx(
    st0,
    own_ref(),
    3 * ada,
    [key1, key2],
    [key1, key2],
  )
  spend_at(
    st0,
    env,
    own_ref(),
    Transaction { ..tx, mint: from_asset(policy_h, marker_name, -1) },
  )
}

fn withdraw_tx(
  st: VaultState,
  ref: OutputReference,
  q: Int,
  signers: List<ByteArray>,
  signatories: List<ByteArray>,
) -> (GovernanceEnvelope, Transaction) {
  let env = make_envelope(
    ref,
    st,
    0,
    5000000,
    signers,
    Withdraw { asset: ada_asset, q },
  )
  let next = VaultState {
    ..st,
    nonce: st.nonce + 1,
    balances: [
      Balance { asset: ada_asset, principal: 10 * ada - q, accrued: 0 },
    ],
  }
  expect [payee, ..] = st.owners.keys
  (
    env,
    Transaction {
      ..placeholder,
      inputs: [vault_in(ref, policy_h, st)],
      outputs: [vault_out(policy_h, next), key_out(payee, q)],
      validity_range: tx_window(100000, 200000),
      extra_signatories: signatories,
    },
  )
}

fn withdraw_with(signers: List<ByteArray>, signatories: List<ByteArray>) -> Bool {
  let st0 = initial_state()
  let (env, tx) = withdraw_tx(st0, own_ref(), 3 * ada, signers, signatories)
  spend_at(st0, env, own_ref(), tx)
}

test gov_withdraw_ok() {
  withdraw_with([key1, key2], [key1, key2])
}

test gov_below_threshold_denied() fail {
  withdraw_with([key1], [key1])
}

test gov_duplicate_signer_in_envelope_denied() fail {
  withdraw_with([key1, key1], [key1, key2])
}

test gov_duplicate_extra_signatory_counts_once() fail {
  withdraw_with([key1], [key1, key1])
}

test gov_non_owner_signer_denied() fail {
  withdraw_with([key1, key4], [key1, key4])
}

test gov_listed_signer_must_sign() fail {
  withdraw_with([key1, key2, key3], [key1, key2])
}

fn withdraw_in(range: Interval) -> Bool {
  let st0 = initial_state()
  let (env, tx) = withdraw_tx(
    st0,
    own_ref(),
    3 * ada,
    [key1, key2],
    [key1, key2],
  )
  spend_at(st0, env, own_ref(), Transaction { ..tx, validity_range: range })
}

test gov_valid_until_expiry_ok() {
  withdraw_in(tx_window(4900000, 5000000))
}

test gov_expired_proposal_denied() fail {
  withdraw_in(tx_window(4900000, 5000001))
}

test gov_unbounded_validity_denied() fail {
  withdraw_in(interval.after(4900000))
}

test gov_wrong_digest_denied() fail {
  let st0 = initial_state()
  let (env, tx) = withdraw_tx(
    st0,
    own_ref(),
    3 * ada,
    [key1, key2],
    [key1, key2],
  )
  let foreign = proposal_digest(
    other_genesis,
    own_ref(),
    0,
    0,
    env.action,
    5000000,
  )
  spend_at(st0, GovernanceEnvelope { ..env, digest: foreign }, own_ref(), tx)
}

test gov_wrong_genesis_denied() fail {
  let st0 = initial_state()
  let (env, tx) = withdraw_tx(
    st0,
    own_ref(),
    3 * ada,
    [key1, key2],
    [key1, key2],
  )
  governance.spend(
    other_genesis,
    seed_ref(),
    owners_hash(owners_2of3()),
    Some(st0),
    env,
    own_ref(),
    tx,
  )
}

test gov_missing_datum_denied() fail {
  let st0 = initial_state()
  let (env, tx) = withdraw_tx(
    st0,
    own_ref(),
    3 * ada,
    [key1, key2],
    [key1, key2],
  )
  governance.spend(
    test_genesis,
    seed_ref(),
    owners_hash(owners_2of3()),
    None,
    env,
    own_ref(),
    tx,
  )
}

fn rotated_state() -> VaultState {
  VaultState {
    ..initial_state(),
    version: 1,
    nonce: 1,
    owners: Owners { threshold: 2, keys: [key2, key4, key5] },
  }
}

fn rotate_with(next: VaultState, signatories: List<ByteArray>) -> Bool {
  let st0 = initial_state()
  let env = make_envelope(
    own_ref(),
    st0,
    0,
    5000000,
    [key1, key2],
    Rotate { owners: next.owners, recovery: next.recovery },
  )
  spend_at(
    st0,
    env,
    own_ref(),
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st0)],
      outputs: [vault_out(policy_h, next)],
      validity_range: tx_window(100000, 200000),
      extra_signatories: signatories,
    },
  )
}

test gov_rotate_ok() {
  rotate_with(rotated_state(), [key1, key2, key4, key5])
}

test gov_rotate_without_incoming_owners_denied() fail {
  rotate_with(rotated_state(), [key1, key2])
}

/// A proposal approved before a rotation is worthless afterwards, as is or
/// with the version and nonce rewritten but the old digest.
fn stale_proposal(version: Int, nonce: Int) -> Bool {
  let st0 = initial_state()
  let rotated = rotated_state()
  let (stale, _) = withdraw_tx(
    st0,
    next_ref(),
    3 * ada,
    [key1, key2],
    [key1, key2],
  )
  let (_, tx) = withdraw_tx(
    rotated,
    next_ref(),
    3 * ada,
    [key1, key2],
    [key1, key2, key4],
  )
  spend_at(
    rotated,
    GovernanceEnvelope { ..stale, version, nonce },
    next_ref(),
    tx,
  )
}

test gov_stale_proposal_after_rotation_denied() fail {
  stale_proposal(0, 0)
}

test gov_rewritten_stale_proposal_denied() fail {
  stale_proposal(1, 1)
}

fn recovery_swap() -> VaultState {
  VaultState {
    ..rotated_state(),
    owners: Owners { threshold: 1, keys: [key5] },
    recovery: Some(
      Recovery {
        owners: Owners { threshold: 1, keys: [key2] },
        delay_ms: 86400000,
      },
    ),
  }
}

test gov_recovery_change_with_existing_recovery_consent_ok() {
  rotate_with(recovery_swap(), [key1, key2, key3, key4, key5])
}

test gov_recovery_change_without_existing_recovery_consent_denied() fail {
  rotate_with(recovery_swap(), [key1, key2, key5])
}

fn pending_state() -> VaultState {
  VaultState {
    ..initial_state(),
    version: 1,
    nonce: 1,
    paused: True,
    pending: Some(
      Pending {
        new_owners: Owners { threshold: 1, keys: [key5] },
        start_ms: 1000000,
      },
    ),
  }
}

fn step_with(
  current: VaultState,
  next: VaultState,
  action: Action,
  signers: List<ByteArray>,
  signatories: List<ByteArray>,
  lo: Int,
  hi: Int,
) -> Bool {
  spend_at(
    current,
    make_envelope(next_ref(), current, 0, hi, signers, action),
    next_ref(),
    Transaction {
      ..placeholder,
      inputs: [vault_in(next_ref(), policy_h, current)],
      outputs: [vault_out(policy_h, next)],
      validity_range: tx_window(lo, hi),
      extra_signatories: signatories,
    },
  )
}

test gov_start_recovery_ok() {
  step_with(
    initial_state(),
    pending_state(),
    Start { new_owners: Owners { threshold: 1, keys: [key5] } },
    [key3, key4],
    [key3, key4, key5],
    900000,
    1000000,
  )
}

/// Owners alone cannot start a recovery.
test gov_start_recovery_by_owners_denied() fail {
  step_with(
    initial_state(),
    pending_state(),
    Start { new_owners: Owners { threshold: 1, keys: [key5] } },
    [key1, key2],
    [key1, key2, key5],
    900000,
    1000000,
  )
}

const ready_at: Int = 1000000 + default_recovery_delay_ms

fn finish_from(current: VaultState, lo: Int) -> Bool {
  step_with(
    current,
    VaultState {
      ..current,
      version: current.version + 1,
      nonce: current.nonce + 1,
      owners: Owners { threshold: 1, keys: [key5] },
      paused: False,
      grants: [Grant { ..base_grant(), active: False }],
      pending: None,
    },
    Finish,
    [key3, key4],
    [key3, key4, key5],
    lo,
    ready_at + 60000,
  )
}

test gov_finish_recovery_ok() {
  finish_from(pending_state(), ready_at)
}

test gov_finish_recovery_early_denied() fail {
  finish_from(pending_state(), ready_at - 1)
}

test gov_vault_frozen_while_recovery_pending() fail {
  let (env, tx) = withdraw_tx(
    pending_state(),
    next_ref(),
    1 * ada,
    [key1, key2],
    [key1, key2],
  )
  spend_at(pending_state(), env, next_ref(), tx)
}

fn cancelled_state() -> VaultState {
  VaultState {
    ..pending_state(),
    version: 2,
    nonce: 2,
    paused: False,
    pending: None,
  }
}

fn cancel_with(signers: List<ByteArray>) -> Bool {
  step_with(
    pending_state(),
    cancelled_state(),
    Cancel,
    signers,
    signers,
    1100000,
    1200000,
  )
}

test gov_cancel_by_owners_ok() {
  cancel_with([key1, key2])
}

test gov_cancel_by_recovery_group_denied() fail {
  cancel_with([key4, key5])
}

test gov_finish_after_cancel_denied() fail {
  finish_from(cancelled_state(), ready_at)
}

test gov_fund_ok() {
  let st0 = initial_state()
  let env = make_envelope(
    own_ref(),
    st0,
    1 * ada,
    5000000,
    [key1, key2],
    Fund { asset: ada_asset, q: 5 * ada },
  )
  let next = VaultState {
    ..st0,
    nonce: 1,
    reserve: 3 * ada,
    balances: [Balance { asset: ada_asset, principal: 15 * ada, accrued: 0 }],
  }
  spend_at(
    st0,
    env,
    own_ref(),
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st0)],
      outputs: [vault_out(policy_h, next)],
      validity_range: tx_window(100000, 200000),
      extra_signatories: [key1, key2],
    },
  )
}

test gov_sweep_ok() {
  let st0 = VaultState {
    ..initial_state(),
    balances: [
      Balance { asset: ada_asset, principal: 8 * ada, accrued: 750000 },
    ],
  }
  let env = make_envelope(
    own_ref(),
    st0,
    0,
    5000000,
    [key1, key3],
    Sweep { asset: ada_asset },
  )
  let next = VaultState {
    ..st0,
    nonce: 1,
    balances: [Balance { asset: ada_asset, principal: 8 * ada, accrued: 0 }],
  }
  spend_at(
    st0,
    env,
    own_ref(),
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st0)],
      outputs: [vault_out(policy_h, next), key_out(key1, 750000)],
      validity_range: tx_window(100000, 200000),
      extra_signatories: [key1, key3],
    },
  )
}

test gov_rejects_withdraw_purpose() fail {
  let raw: Data = Void
  governance.else(
    test_genesis,
    seed_ref(),
    owners_hash(owners_2of3()),
    ScriptContext {
      transaction: placeholder,
      redeemer: raw,
      info: Withdrawing(KeyCredential(key1)),
    },
  )
}

test gov_rejects_publish_purpose() fail {
  let raw: Data = Void
  governance.else(
    test_genesis,
    seed_ref(),
    owners_hash(owners_2of3()),
    ScriptContext {
      transaction: placeholder,
      redeemer: raw,
      info: Publishing {
        at: 0,
        certificate: RegisterCredential {
          credential: KeyCredential(key1),
          deposit: Never,
        },
      },
    },
  )
}

test gov_golden_cbor_and_digest_parity() {
  let st0 = initial_state()
  let start_act = Start { new_owners: Owners { threshold: 1, keys: [key5] } }
  let env = make_envelope(own_ref(), st0, 0, 1000000, [key3, key4], start_act)
  let raw_st: Data = st0
  let raw_act: Data = start_act
  let raw_env: Data = env
  let expected_owners_hash: ByteArray = #"0cf6cce71ac5f710677cbd9f40a113fe818acaf2e5d1ada42fd56dc8142709b4"
  let expected_state_cbor: ByteArray = #"d8799f0000d8799f029f581c11111111111111111111111111111111111111111111111111111111581c22222222222222222222222222222222222222222222222222222222581c33333333333333333333333333333333333333333333333333333333ffffd8799fd8799fd8799f029f581c33333333333333333333333333333333333333333333333333333333581c44444444444444444444444444444444444444444444444444444444581c55555555555555555555555555555555555555555555555555555555ffff1a240c8400ffffd879801a001e84809fd8799fd8799f4040ff1a0098968000ffffd8799f9fd8799fd8799f4040ffd8799f1a004c4b40ffd8799f1a017d7840ffd8799f0aff8080d8799f1a001e8480ff1a001e84801a001e84801a004c4b40ffff9fd8799f5820aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaad8799fd8799f581c22222222222222222222222222222222222222222222222222222222ffd87a80ff9fd8799fd8799f4040ffd8799f1a004c4b40ffd8799f1a017d7840ffd8799f0aff8080d8799f1a001e8480ff1a001e84801a001e84801a004c4b40ffffffff9fd8799fd8799f581c77777777777777777777777777777777777777777777777777777777ffd87a80ffffd8799f1819d8799fd8799f581c11111111111111111111111111111111111111111111111111111111ffd87a80ff80ffd8799f029f581c11111111111111111111111111111111111111111111111111111111581c22222222222222222222222222222222222222222222222222222222581c33333333333333333333333333333333333333333333333333333333ffffff9fd8799f5820bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb581c22222222222222222222222222222222222222222222222222222222d87a801903e81a055d4a80d87a809fd8799fd8799f4040ffd8799f1a004c4b40ffd8799f1a017d7840ffd8799f0aff8080d8799f1a001e8480ff1a001e84801a001e84801a004c4b40ffffffff80d87a80ff"
  let expected_start_cbor: ByteArray = #"d905019fd8799f019f581c55555555555555555555555555555555555555555555555555555555ffffff"
  let expected_digest: ByteArray = #"4308353dd4074dfb79dc1905e6b8de23843d3dfc4f9d9641fa35104746f7f7e5"
  let expected_env_cbor: ByteArray = #"d8799fd8799f5820666666666666666666666666666666666666666666666666666666666666666600ff0000001a000f424058204308353dd4074dfb79dc1905e6b8de23843d3dfc4f9d9641fa35104746f7f7e59f581c33333333333333333333333333333333333333333333333333333333581c44444444444444444444444444444444444444444444444444444444ffd905019fd8799f019f581c55555555555555555555555555555555555555555555555555555555ffffffff"
  and {
    owners_hash(owners_2of3()) == expected_owners_hash,
    cbor.serialise(raw_st) == expected_state_cbor,
    cbor.serialise(raw_act) == expected_start_cbor,
    env.digest == expected_digest,
    cbor.serialise(raw_env) == expected_env_cbor,
  }
}
