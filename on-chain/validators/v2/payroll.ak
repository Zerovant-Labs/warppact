//// WarpPact Protocol V2 payroll vesting lock validator (Plutus V3).
////
//// Specification: planning/v2/05-POLICY-SYSTEM.md and 02-REQUIREMENTS.md
//// (V2-11, BIZ-04, INV-11). Self-contained separate lock due to pinned
//// contracts_library/vesting incompatibility (Cancel/recovery_time grace seizure
//// of vested funds and missing cliff, installment steps, reserve, and NFT).
////
//// Composes non-conflicting ContractsLibrary v0.2.0 predicates:
////   - event_triggered/vault_nft.nft_of
////   - smart_wallet/checks.members_signed
////   - smart_wallet/mint.validate_burn
////   - smart_wallet/withdrawal_scripts/hidden_outflow_logic.no_hidden_outflows

use aiken/cbor
use aiken/collection/dict
use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{VerificationKeyHash}
use aiken/interval.{Finite, Interval, IntervalBound}
use aiken/primitive/bytearray
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/certificate.{RegisterCredential}
use cardano/governance.{NicePoll, ProposalProcedure}
use cardano/script_context.{Publishing, ScriptContext, Withdrawing}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, NoDatum, Output, OutputReference, Spend,
  Transaction, find_input, placeholder,
}
use contracts_library/event_triggered/vault_nft
use contracts_library/smart_wallet/checks as wallet_checks
use contracts_library/smart_wallet/mint as wallet_mint
use contracts_library/smart_wallet/withdrawal_scripts/hidden_outflow_logic

/// Singleton lock NFT asset name: "LOCK" (#"4c4f434b").
pub const lock_nft_name: AssetName = #"4c4f434b"

/// Upper bound for every unsigned V2 integer: 2^63 - 1.
pub const max_uint: Int = 9223372036854775807

/// Maximum number of installment steps per lock.
pub const max_steps: Int = 32

/// Owners(threshold, keys[1..5]).
pub type Owners {
  threshold: Int,
  keys: List<VerificationKeyHash>,
}

/// Asset(policy, name0..32); ADA is empty pair (#"", #"").
pub type AssetId {
  policy: PolicyId,
  name: AssetName,
}

/// Canonical ADA asset identifier.
pub const ada_asset: AssetId = AssetId { policy: #"", name: #"" }

/// Installment milestone (at POSIX ms, tranche quantity q > 0).
pub type Step {
  at: Int,
  q: Int,
}

/// Immutable payroll lock datum except advancing claimed:
/// Lock(id32, lockerOwners, beneficiaryKey, asset, total, claimed,
///      start, cliff, end, steps, reserve).
pub type Lock {
  id: ByteArray,
  locker_owners: Owners,
  beneficiary_key: VerificationKeyHash,
  asset: AssetId,
  total: Int,
  claimed: Int,
  start: Int,
  cliff: Int,
  end: Int,
  steps: List<Step>,
  reserve: Int,
}

/// Spend redeemer matching 05-POLICY-SYSTEM.md: Claim(q) = 0, Complete = 1.
pub type ClaimAction {
  Claim { q: Int }
  Complete
}

/// Mint redeemer: CreateLock = 0, BurnLock = 1.
pub type MintLockAction {
  CreateLock
  BurnLock
}

fn is_uint(n: Int) -> Bool {
  n >= 0 && n <= max_uint
}

fn is_positive_uint(n: Int) -> Bool {
  n > 0 && n <= max_uint
}

fn is_hash28(b: ByteArray) -> Bool {
  bytearray.length(b) == 28
}

fn is_hash32(b: ByteArray) -> Bool {
  bytearray.length(b) == 32
}

fn is_valid_asset(a: AssetId) -> Bool {
  if a.policy == #"" {
    a.name == #""
  } else {
    is_hash28(a.policy) && bytearray.length(a.name) <= 32
  }
}

fn is_unique_sorted_keys(xs: List<ByteArray>) -> Bool {
  when xs is {
    [] -> True
    [x] -> is_hash28(x)
    [x, y, ..rest] ->
      is_hash28(x) && bytearray.compare(x, y) == Less && is_unique_sorted_keys(
        [y, ..rest],
      )
  }
}

pub fn is_well_formed_owners(o: Owners) -> Bool {
  let len = list.length(o.keys)
  and {
    len >= 1,
    len <= 5,
    o.threshold >= 1,
    o.threshold <= len,
    is_unique_sorted_keys(o.keys),
  }
}

fn steps_sorted_and_sum(
  steps: List<Step>,
  cliff: Int,
  end: Int,
  prev_at: Int,
  has_prev: Bool,
  acc: Int,
) -> Option<Int> {
  when steps is {
    [] -> Some(acc)
    [s, ..rest] ->
      if !is_uint(s.at) || !is_positive_uint(s.q) {
        None
      } else if s.at < cliff || s.at > end {
        None
      } else if has_prev && s.at <= prev_at {
        None
      } else if !is_uint(acc + s.q) {
        None
      } else {
        steps_sorted_and_sum(rest, cliff, end, s.at, True, acc + s.q)
      }
  }
}

/// True when Lock obeys V2 bounds, sorted locker keys, valid schedule, and
/// either empty linear steps or sorted cumulative steps totaling `total` by `end`.
pub fn is_well_formed_lock(d: Lock) -> Bool {
  let base_ok = and {
      is_hash32(d.id),
      is_well_formed_owners(d.locker_owners),
      is_hash28(d.beneficiary_key),
      is_valid_asset(d.asset),
      is_positive_uint(d.total),
      is_uint(d.claimed),
      d.claimed <= d.total,
      is_uint(d.start),
      is_uint(d.cliff),
      is_uint(d.end),
      d.start <= d.cliff,
      d.cliff <= d.end,
      d.start < d.end,
      is_uint(d.reserve),
      list.length(d.steps) <= max_steps,
    }
  let ada_sum_ok =
    if d.asset == ada_asset {
      is_uint(d.total + d.reserve)
    } else {
      True
    }
  let steps_ok =
    when d.steps is {
      [] -> True
      _ -> steps_sorted_and_sum(d.steps, d.cliff, d.end, 0, False, 0) == Some(
        d.total,
      )
    }
  base_ok && ada_sum_ok && steps_ok
}

/// Cumulative vested grant quantity at timestamp `now` (POSIX ms).
/// Before cliff: 0. Linear when steps is empty, otherwise cumulative sum of
/// unlocked installments with step.at <= now.
pub fn vested_at(d: Lock, now: Int) -> Int {
  if now < d.cliff {
    0
  } else if d.steps == [] {
    if now <= d.start {
      0
    } else if now >= d.end {
      d.total
    } else {
      let elapsed = now - d.start
      let duration = d.end - d.start
      d.total * elapsed / duration
    }
  } else {
    list.foldl(
      d.steps,
      0,
      fn(s, acc) {
        if s.at <= now {
          acc + s.q
        } else {
          acc
        }
      },
    )
  }
}

/// Unstaked script address of lock policy `h`.
pub fn lock_address(h: PolicyId) -> Address {
  Address { payment_credential: Script(h), stake_credential: None }
}

/// Unstaked enterprise address for a 28-byte key hash.
pub fn key_address(k: VerificationKeyHash) -> Address {
  Address { payment_credential: VerificationKey(k), stake_credential: None }
}

/// First sorted locker owner's enterprise address for reserve return.
pub fn first_locker_address(owners: Owners) -> Address {
  expect [first, ..] = owners.keys
  key_address(first)
}

fn first_locker_key(owners: Owners) -> VerificationKeyHash {
  expect [first, ..] = owners.keys
  first
}

fn pays_to_script(address: Address, h: PolicyId) -> Bool {
  address.payment_credential == Script(h)
}

fn mints_exactly(mint: Assets, h: PolicyId, quantity: Int) -> Bool {
  when assets.to_pairs(mint) is {
    [Pair(policy, names)] ->
      policy == h && dict.to_pairs(names) == [Pair(lock_nft_name, quantity)]
    _ -> False
  }
}

fn only_own_script_input(inputs: List<Input>, own_ref: OutputReference) -> Bool {
  list.all(
    inputs,
    fn(input) {
      input.output_reference == own_ref || when
        input.output.address.payment_credential
      is {
        VerificationKey(_) -> True
        Script(_) -> False
      }
    },
  )
}

/// Exact expected value on lock UTxO:
/// reserve lovelace + 1 lock NFT + (total - claimed) of vested asset.
pub fn expected_lock_value(h: PolicyId, d: Lock) -> Assets {
  let remaining = d.total - d.claimed
  let base = assets.from_lovelace(d.reserve) |> assets.add(h, lock_nft_name, 1)
  assets.add(base, d.asset.policy, d.asset.name, remaining)
}

/// Authenticate a payroll lock UTxO under policy `h`.
pub fn lock_state(output: Output, h: PolicyId) -> Lock {
  expect output.address == lock_address(h)
  expect vault_nft.nft_of(output, h) == Some(lock_nft_name)
  expect None = output.reference_script
  expect InlineDatum(raw) = output.datum
  expect d: Lock = raw
  expect is_well_formed_lock(d)
  expect d.asset.policy != h
  expect output.value == expected_lock_value(h, d)
  d
}

fn extract_lower_bound(range: Interval) -> Int {
  expect Finite(lo) = range.lower_bound.bound_type
  expect is_uint(lo)
  let upper_ok =
    when range.upper_bound is {
      IntervalBound { bound_type: Finite(hi), is_inclusive: True } -> lo <= hi
      IntervalBound { bound_type: Finite(hi), is_inclusive: False } -> lo < hi
      _ -> True
    }
  expect upper_ok
  lo
}

fn sum_matching_outputs(
  outputs: List<Output>,
  pred: fn(Output) -> Bool,
) -> Assets {
  list.foldl(
    outputs,
    assets.zero,
    fn(output, acc) {
      if pred(output) {
        assets.merge(acc, output.value)
      } else {
        acc
      }
    },
  )
}

fn sum_input_lovelace(inputs: List<Input>) -> Int {
  list.foldl(
    inputs,
    0,
    fn(i, acc) { acc + assets.lovelace_of(i.output.value) },
  )
}

fn sum_output_lovelace(outputs: List<Output>) -> Int {
  list.foldl(outputs, 0, fn(o, acc) { acc + assets.lovelace_of(o.value) })
}

fn expected_non_ada_payout(asset: AssetId, q: Int) -> Assets {
  if q > 0 && asset != ada_asset {
    assets.from_asset(asset.policy, asset.name, q)
  } else {
    assets.zero
  }
}

fn validate_create_lock(
  genesis32: ByteArray,
  seed: OutputReference,
  own_policy: PolicyId,
  tx: Transaction,
) -> Bool {
  let params_ok = and {
      is_hash32(genesis32),
      is_hash32(seed.transaction_id),
      is_uint(seed.output_index),
    }
  let seed_spent =
    list.any(tx.inputs, fn(input) { input.output_reference == seed })
  expect [lock_out] =
    list.filter(
      tx.outputs,
      fn(output) { pays_to_script(output.address, own_policy) },
    )
  let d = lock_state(lock_out, own_policy)
  let locker_signed =
    wallet_checks.members_signed(
      d.locker_owners.keys,
      d.locker_owners.threshold,
      tx.extra_signatories,
    )
  and {
    params_ok?,
    seed_spent?,
    mints_exactly(tx.mint, own_policy, 1)?,
    (d.claimed == 0)?,
    locker_signed?,
    hidden_outflow_logic.no_hidden_outflows(tx)?,
    (tx.withdrawals == [])?,
    (tx.votes == [])?,
  }
}

fn validate_burn_lock(own_policy: PolicyId, tx: Transaction) -> Bool {
  let library_burn = wallet_mint.validate_burn(own_policy, tx)
  expect [lock_input] =
    list.filter(
      tx.inputs,
      fn(input) { pays_to_script(input.output.address, own_policy) },
    )
  let current = lock_state(lock_input.output, own_policy)
  expect Some(raw_redeemer) =
    pairs.get_first(tx.redeemers, Spend(lock_input.output_reference))
  expect act: ClaimAction = raw_redeemer
  let action_terminates =
    when act is {
      Claim { q } -> current.claimed + q == current.total
      Complete -> True
    }
  and {
    library_burn?,
    mints_exactly(tx.mint, own_policy, -1)?,
    action_terminates?,
    list.all(
      tx.outputs,
      fn(output) { !pays_to_script(output.address, own_policy) },
    )?,
  }
}

fn validate_spend_lock(
  genesis32: ByteArray,
  datum: Option<Lock>,
  redeemer: ClaimAction,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  expect is_hash32(genesis32)
  expect Some(own_input) = find_input(tx.inputs, own_ref)
  expect Script(h) = own_input.output.address.payment_credential
  let current = lock_state(own_input.output, h)
  expect Some(witnessed) = datum
  expect witnessed == current

  expect is_uint(tx.fee)
  expect only_own_script_input(tx.inputs, own_ref)
  expect hidden_outflow_logic.no_hidden_outflows(tx)
  expect tx.withdrawals == []
  expect tx.votes == []
  expect sum_input_lovelace(tx.inputs) >= sum_output_lovelace(tx.outputs) + tx.fee

  let now = extract_lower_bound(tx.validity_range)
  let vested = vested_at(current, now)
  let available = vested - current.claimed

  let (rem_claim, is_final) =
    when redeemer is {
      Claim { q } -> {
        expect is_positive_uint(q)
        expect q <= available
        let next_claimed = current.claimed + q
        expect next_claimed <= current.total
        (q, next_claimed == current.total)
      }
      Complete -> {
        expect vested == current.total
        (current.total - current.claimed, True)
      }
    }

  let beneficiary_signed = list.has(tx.extra_signatories, current.beneficiary_key)
  let locker_signed =
    wallet_checks.members_signed(
      current.locker_owners.keys,
      current.locker_owners.threshold,
      tx.extra_signatories,
    )
  let auth_ok =
    if rem_claim > 0 {
      beneficiary_signed
    } else {
      beneficiary_signed || locker_signed
    }
  expect auth_ok

  let ext_inputs =
    list.filter(tx.inputs, fn(i) { i.output_reference != own_ref })
  let ext_inputs_ada_only =
    list.all(
      ext_inputs,
      fn(i) { assets.without_lovelace(i.output.value) == assets.zero },
    )
  expect ext_inputs_ada_only
  let ext_addrs =
    list.unique(list.map(ext_inputs, fn(i) { i.output.address }))

  let ben_pred =
    fn(o: Output) {
      o.address.payment_credential == VerificationKey(current.beneficiary_key) && o.datum == NoDatum && o.reference_script == None
    }
  let locker_addr = first_locker_address(current.locker_owners)
  let locker_pred =
    fn(o: Output) {
      o.address == locker_addr && o.datum == NoDatum && o.reference_script == None
    }

  let ben_paid = sum_matching_outputs(tx.outputs, ben_pred)
  let locker_paid = sum_matching_outputs(tx.outputs, locker_pred)

  let other_outputs =
    list.filter(
      tx.outputs,
      fn(o) {
        !pays_to_script(o.address, h) && !ben_pred(o) && !(is_final && locker_pred(
          o,
        ))
      },
    )
  let change_ok =
    list.all(
      other_outputs,
      fn(o) {
        and {
          list.has(ext_addrs, o.address),
          o.datum == NoDatum,
          o.reference_script == None,
          assets.without_lovelace(o.value) == assets.zero,
        }
      },
    )
  expect change_ok

  let ben_has_ext =
    list.any(
      ext_addrs,
      fn(a) { a.payment_credential == VerificationKey(current.beneficiary_key) },
    )
  let locker_has_ext = list.has(ext_addrs, locker_addr)
  let same_key = first_locker_key(current.locker_owners) == current.beneficiary_key

  if !is_final {
    expect tx.mint == assets.zero
    expect [successor] =
      list.filter(tx.outputs, fn(o) { pays_to_script(o.address, h) })
    let next = lock_state(successor, h)
    let expected_next = Lock { ..current, claimed: current.claimed + rem_claim }
    let ben_payout_ok =
      if current.asset == ada_asset {
        let lovelace_ok =
          if ben_has_ext {
            assets.lovelace_of(ben_paid) >= rem_claim
          } else {
            assets.lovelace_of(ben_paid) == rem_claim
          }
        assets.without_lovelace(ben_paid) == assets.zero && lovelace_ok
      } else {
        assets.without_lovelace(ben_paid) == expected_non_ada_payout(
          current.asset,
          rem_claim,
        )
      }
    (next == expected_next)? && ben_payout_ok?
  } else {
    expect mints_exactly(tx.mint, h, -1)
    expect list.all(tx.outputs, fn(o) { !pays_to_script(o.address, h) })
    if same_key {
      if current.asset == ada_asset {
        let required_ada = rem_claim + current.reserve
        let lovelace_ok =
          if ben_has_ext {
            assets.lovelace_of(ben_paid) >= required_ada
          } else {
            assets.lovelace_of(ben_paid) == required_ada
          }
        assets.without_lovelace(ben_paid) == assets.zero && lovelace_ok
      } else {
        let lovelace_ok =
          if ben_has_ext {
            assets.lovelace_of(ben_paid) >= current.reserve
          } else {
            assets.lovelace_of(ben_paid) == current.reserve
          }
        assets.without_lovelace(ben_paid) == expected_non_ada_payout(
          current.asset,
          rem_claim,
        ) && lovelace_ok
      }
    } else {
      let locker_lovelace_ok =
        if locker_has_ext {
          assets.lovelace_of(locker_paid) >= current.reserve
        } else {
          assets.lovelace_of(locker_paid) == current.reserve
        }
      let locker_ok =
        assets.without_lovelace(locker_paid) == assets.zero && locker_lovelace_ok
      let ben_ok =
        if current.asset == ada_asset {
          let lovelace_ok =
            if ben_has_ext {
              assets.lovelace_of(ben_paid) >= rem_claim
            } else {
              assets.lovelace_of(ben_paid) == rem_claim
            }
          assets.without_lovelace(ben_paid) == assets.zero && lovelace_ok
        } else {
          assets.without_lovelace(ben_paid) == expected_non_ada_payout(
            current.asset,
            rem_claim,
          )
        }
      locker_ok? && ben_ok?
    }
  }
}

validator payroll(genesis32: ByteArray, seed: OutputReference) {
  mint(redeemer: MintLockAction, own_policy: PolicyId, tx: Transaction) {
    when redeemer is {
      CreateLock -> validate_create_lock(genesis32, seed, own_policy, tx)
      BurnLock -> validate_burn_lock(own_policy, tx)
    }
  }

  spend(
    datum: Option<Lock>,
    redeemer: ClaimAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    validate_spend_lock(genesis32, datum, redeemer, own_ref, tx)
  }

  else(_) {
    fail
  }
}

// ------------------------------------------------------------------ tests ---

const test_genesis: ByteArray =
  #"9999999999999999999999999999999999999999999999999999999999999999"

const locker_key_1: ByteArray =
  #"11111111111111111111111111111111111111111111111111111111"

const locker_key_2: ByteArray =
  #"22222222222222222222222222222222222222222222222222222222"

const alice_key: ByteArray =
  #"33333333333333333333333333333333333333333333333333333333"

const bob_key: ByteArray =
  #"44444444444444444444444444444444444444444444444444444444"

const attacker_key: ByteArray =
  #"55555555555555555555555555555555555555555555555555555555"

const policy_alice: ByteArray =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const policy_bob: ByteArray =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const usdm_policy: ByteArray =
  #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const usdm_name: ByteArray = #"5553444d"

const lock_id_a: ByteArray =
  #"1212121212121212121212121212121212121212121212121212121212121212"

const lock_id_b: ByteArray =
  #"3434343434343434343434343434343434343434343434343434343434343434"

const seed_tx_a: ByteArray =
  #"7777777777777777777777777777777777777777777777777777777777777777"

const own_tx_a: ByteArray =
  #"8888888888888888888888888888888888888888888888888888888888888888"

const ext_tx: ByteArray =
  #"6666666666666666666666666666666666666666666666666666666666666666"

const day_ms: Int = 86400000

fn seed_a() -> OutputReference {
  OutputReference { transaction_id: seed_tx_a, output_index: 0 }
}

fn seed_b() -> OutputReference {
  OutputReference { transaction_id: seed_tx_a, output_index: 1 }
}

fn own_ref_a() -> OutputReference {
  OutputReference { transaction_id: own_tx_a, output_index: 0 }
}

fn own_ref_b() -> OutputReference {
  OutputReference { transaction_id: own_tx_a, output_index: 1 }
}

fn ext_ref(idx: Int) -> OutputReference {
  OutputReference { transaction_id: ext_tx, output_index: idx }
}

fn locker_2of2() -> Owners {
  Owners { threshold: 2, keys: [locker_key_1, locker_key_2] }
}

fn locker_1of1() -> Owners {
  Owners { threshold: 1, keys: [locker_key_1] }
}

fn linear_lock(claimed: Int) -> Lock {
  Lock {
    id: lock_id_a,
    locker_owners: locker_2of2(),
    beneficiary_key: alice_key,
    asset: ada_asset,
    total: 10 * 1000000,
    claimed,
    start: 0,
    cliff: 2 * day_ms,
    end: 10 * day_ms,
    steps: [],
    reserve: 2 * 1000000,
  }
}

fn installment_lock(claimed: Int) -> Lock {
  Lock {
    id: lock_id_b,
    locker_owners: locker_1of1(),
    beneficiary_key: bob_key,
    asset: AssetId { policy: usdm_policy, name: usdm_name },
    total: 1000,
    claimed,
    start: 1000,
    cliff: 2000,
    end: 10000,
    steps: [
      Step { at: 2000, q: 250 },
      Step { at: 6000, q: 250 },
      Step { at: 10000, q: 500 },
    ],
    reserve: 2 * 1000000,
  }
}

fn lock_out(h: PolicyId, d: Lock) -> Output {
  let raw: Data = d
  Output {
    address: lock_address(h),
    value: expected_lock_value(h, d),
    datum: InlineDatum(raw),
    reference_script: None,
  }
}

fn lock_in(ref: OutputReference, h: PolicyId, d: Lock) -> Input {
  Input { output_reference: ref, output: lock_out(h, d) }
}

fn key_out_ada(k: ByteArray, lovelace: Int) -> Output {
  Output {
    address: key_address(k),
    value: assets.from_lovelace(lovelace),
    datum: NoDatum,
    reference_script: None,
  }
}

fn key_in_ada(ref: OutputReference, k: ByteArray, lovelace: Int) -> Input {
  Input { output_reference: ref, output: key_out_ada(k, lovelace) }
}

fn valid_from(lo: Int) -> Interval {
  interval.after(lo)
}

test c_v2_11_cbor_golden_parity() {
  let d = linear_lock(0)
  let di = installment_lock(0)
  let raw_lock: Data = d
  let raw_inst: Data = di
  let raw_claim: Data = Claim { q: 50 }
  let raw_complete: Data = Complete
  let expected_lock_cbor: ByteArray =
    #"d8799f58201212121212121212121212121212121212121212121212121212121212121212d8799f029f581c11111111111111111111111111111111111111111111111111111111581c22222222222222222222222222222222222222222222222222222222ffff581c33333333333333333333333333333333333333333333333333333333d8799f4040ff1a0098968000001a0a4cb8001a337f9800801a001e8480ff"
  let expected_inst_cbor: ByteArray =
    #"d8799f58203434343434343434343434343434343434343434343434343434343434343434d8799f019f581c11111111111111111111111111111111111111111111111111111111ffff581c44444444444444444444444444444444444444444444444444444444d8799f581cdddddddddddddddddddddddddddddddddddddddddddddddddddddddd445553444dff1903e8001903e81907d01927109fd8799f1907d018faffd8799f19177018faffd8799f1927101901f4ffff1a001e8480ff"
  and {
    cbor.serialise(raw_lock) == expected_lock_cbor,
    cbor.serialise(raw_inst) == expected_inst_cbor,
    cbor.serialise(raw_claim) == #"d8799f1832ff",
    cbor.serialise(raw_complete) == #"d87a80",
    is_well_formed_lock(d),
    is_well_formed_lock(di),
  }
}

test c_v2_11_101_over_ten_days_at_day_five_permits_50() {
  let d =
    Lock {
      ..linear_lock(0),
      total: 101,
      start: 0,
      cliff: 0,
      end: 10 * day_ms,
      steps: [],
      reserve: 2000000,
    }
  and {
    vested_at(d, 0) == 0,
    vested_at(d, 5 * day_ms) == 50,
    vested_at(d, 10 * day_ms) == 101,
    vested_at(d, 11 * day_ms) == 101,
  }
}

test c_biz_04_mint_partial_and_final_claim_linear_cliff_ok() {
  let d0 = linear_lock(0)
  let mint_tx =
    Transaction {
      ..placeholder,
      inputs: [key_in_ada(seed_a(), locker_key_1, 15 * 1000000)],
      outputs: [
        lock_out(policy_alice, d0),
        key_out_ada(locker_key_1, 2700000),
      ],
      fee: 300000,
      mint: assets.from_asset(policy_alice, lock_nft_name, 1),
      extra_signatories: [locker_key_1, locker_key_2],
    }

  let d1 = linear_lock(2 * 1000000)
  let partial_tx =
    Transaction {
      ..placeholder,
      inputs: [lock_in(own_ref_a(), policy_alice, d0)],
      outputs: [
        lock_out(policy_alice, d1),
        key_out_ada(alice_key, 2 * 1000000),
      ],
      validity_range: valid_from(2 * day_ms),
      extra_signatories: [alice_key],
    }

  let final_claim = Claim { q: 8 * 1000000 }
  let final_claim_raw: Data = final_claim
  let final_tx =
    Transaction {
      ..placeholder,
      inputs: [lock_in(own_ref_a(), policy_alice, d1)],
      outputs: [
        key_out_ada(alice_key, 8 * 1000000),
        key_out_ada(locker_key_1, 2 * 1000000),
      ],
      mint: assets.from_asset(policy_alice, lock_nft_name, -1),
      validity_range: valid_from(10 * day_ms),
      extra_signatories: [alice_key],
      redeemers: [Pair(Spend(own_ref_a()), final_claim_raw)],
    }

  and {
    payroll.mint(test_genesis, seed_a(), CreateLock, policy_alice, mint_tx),
    payroll.spend(
      test_genesis,
      seed_a(),
      Some(d0),
      Claim { q: 2 * 1000000 },
      own_ref_a(),
      partial_tx,
    ),
    payroll.spend(
      test_genesis,
      seed_a(),
      Some(d1),
      final_claim,
      own_ref_a(),
      final_tx,
    ),
    payroll.mint(test_genesis, seed_a(), BurnLock, policy_alice, final_tx),
  }
}

test c_biz_04_installments_and_complete_multi_beneficiary_ok() {
  let d_bob0 = installment_lock(0)
  let d_bob1 = installment_lock(250)
  let partial_bob_tx =
    Transaction {
      ..placeholder,
      inputs: [
        lock_in(own_ref_b(), policy_bob, d_bob0),
        key_in_ada(ext_ref(0), bob_key, 5 * 1000000),
      ],
      outputs: [
        lock_out(policy_bob, d_bob1),
        Output {
          address: key_address(bob_key),
          value: assets.from_lovelace(4700000)
            |> assets.add(usdm_policy, usdm_name, 250),
          datum: NoDatum,
          reference_script: None,
        },
      ],
      fee: 300000,
      validity_range: valid_from(5000),
      extra_signatories: [bob_key],
    }

  let complete_raw: Data = Complete
  let complete_bob_tx =
    Transaction {
      ..placeholder,
      inputs: [
        lock_in(own_ref_b(), policy_bob, d_bob1),
        key_in_ada(ext_ref(1), bob_key, 3 * 1000000),
      ],
      outputs: [
        Output {
          address: key_address(bob_key),
          value: assets.from_lovelace(2700000)
            |> assets.add(usdm_policy, usdm_name, 750),
          datum: NoDatum,
          reference_script: None,
        },
        key_out_ada(locker_key_1, 2 * 1000000),
      ],
      fee: 300000,
      mint: assets.from_asset(policy_bob, lock_nft_name, -1),
      validity_range: valid_from(10000),
      extra_signatories: [bob_key],
      redeemers: [Pair(Spend(own_ref_b()), complete_raw)],
    }

  and {
    payroll.spend(
      test_genesis,
      seed_b(),
      Some(d_bob0),
      Claim { q: 250 },
      own_ref_b(),
      partial_bob_tx,
    ),
    payroll.spend(
      test_genesis,
      seed_b(),
      Some(d_bob1),
      Complete,
      own_ref_b(),
      complete_bob_tx,
    ),
    payroll.mint(test_genesis, seed_b(), BurnLock, policy_bob, complete_bob_tx),
  }
}

test c_biz_04_rejects_wrong_beneficiary_across_locks() fail {
  let d_alice0 = linear_lock(0)
  let alice_wrong_lock =
    Transaction {
      ..placeholder,
      inputs: [lock_in(own_ref_a(), policy_alice, d_alice0)],
      outputs: [
        lock_out(policy_alice, linear_lock(2 * 1000000)),
        key_out_ada(alice_key, 2 * 1000000),
      ],
      validity_range: valid_from(2 * day_ms),
      extra_signatories: [bob_key],
    }
  payroll.spend(
    test_genesis,
    seed_a(),
    Some(d_alice0),
    Claim { q: 2 * 1000000 },
    own_ref_a(),
    alice_wrong_lock,
  )
}

test c_biz_04_mint_accepts_allocate_script_input() {
  let vault_ref = ext_ref(9)
  let vault_script =
    #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
  let vault_in =
    Input {
      output_reference: vault_ref,
      output: Output {
        address: Address {
          payment_credential: Script(vault_script),
          stake_credential: None,
        },
        value: assets.from_lovelace(20 * 1000000),
        datum: NoDatum,
        reference_script: None,
      },
    }
  let vault_cont =
    Output {
      address: Address {
        payment_credential: Script(vault_script),
        stake_credential: None,
      },
      value: assets.from_lovelace(8 * 1000000),
      datum: NoDatum,
      reference_script: None,
    }
  let d0 = linear_lock(0)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in, key_in_ada(seed_a(), locker_key_1, 3 * 1000000)],
      outputs: [
        vault_cont,
        lock_out(policy_alice, d0),
        key_out_ada(locker_key_1, 2700000),
      ],
      fee: 300000,
      mint: assets.from_asset(policy_alice, lock_nft_name, 1),
      extra_signatories: [locker_key_1, locker_key_2],
    }
  payroll.mint(test_genesis, seed_a(), CreateLock, policy_alice, tx)
}

test c_biz_04_complete_when_already_claimed_total_ok() {
  let d_done = linear_lock(10 * 1000000)
  let complete_raw: Data = Complete
  let tx =
    Transaction {
      ..placeholder,
      inputs: [lock_in(own_ref_a(), policy_alice, d_done)],
      outputs: [key_out_ada(locker_key_1, 2 * 1000000)],
      mint: assets.from_asset(policy_alice, lock_nft_name, -1),
      validity_range: valid_from(10 * day_ms),
      extra_signatories: [locker_key_1, locker_key_2],
      redeemers: [Pair(Spend(own_ref_a()), complete_raw)],
    }
  payroll.spend(
    test_genesis,
    seed_a(),
    Some(d_done),
    Complete,
    own_ref_a(),
    tx,
  ) && payroll.mint(test_genesis, seed_a(), BurnLock, policy_alice, tx)
}

test c_biz_04_same_beneficiary_and_locker_final_claim_ok() {
  let d = Lock { ..linear_lock(0), locker_owners: locker_1of1(), beneficiary_key: locker_key_1 }
  let act = Claim { q: 10 * 1000000 }
  let raw_act: Data = act
  let tx =
    Transaction {
      ..placeholder,
      inputs: [lock_in(own_ref_a(), policy_alice, d)],
      outputs: [key_out_ada(locker_key_1, 12 * 1000000)],
      mint: assets.from_asset(policy_alice, lock_nft_name, -1),
      validity_range: valid_from(10 * day_ms),
      extra_signatories: [locker_key_1],
      redeemers: [Pair(Spend(own_ref_a()), raw_act)],
    }
  payroll.spend(test_genesis, seed_a(), Some(d), act, own_ref_a(), tx) && payroll.mint(
    test_genesis,
    seed_a(),
    BurnLock,
    policy_alice,
    tx,
  )
}

test c_inv_11_rejects_early_complete_or_cancellation() fail {
  let d0 = linear_lock(0)
  let complete_raw: Data = Complete
  let tx =
    Transaction {
      ..placeholder,
      inputs: [lock_in(own_ref_a(), policy_alice, d0)],
      outputs: [key_out_ada(locker_key_1, 12 * 1000000)],
      mint: assets.from_asset(policy_alice, lock_nft_name, -1),
      validity_range: valid_from(10 * day_ms - 1),
      extra_signatories: [locker_key_1, locker_key_2, alice_key],
      redeemers: [Pair(Spend(own_ref_a()), complete_raw)],
    }
  payroll.spend(test_genesis, seed_a(), Some(d0), Complete, own_ref_a(), tx)
}

test c_inv_11_rejects_locker_complete_without_beneficiary_sig() fail {
  let d0 = linear_lock(0)
  let complete_raw: Data = Complete
  let tx =
    Transaction {
      ..placeholder,
      inputs: [lock_in(own_ref_a(), policy_alice, d0)],
      outputs: [
        key_out_ada(alice_key, 10 * 1000000),
        key_out_ada(locker_key_1, 2 * 1000000),
      ],
      mint: assets.from_asset(policy_alice, lock_nft_name, -1),
      validity_range: valid_from(10 * day_ms),
      extra_signatories: [locker_key_1, locker_key_2],
      redeemers: [Pair(Spend(own_ref_a()), complete_raw)],
    }
  payroll.spend(test_genesis, seed_a(), Some(d0), Complete, own_ref_a(), tx)
}

test c_inv_11_rejects_claim_before_cliff() fail {
  let d0 = linear_lock(0)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [lock_in(own_ref_a(), policy_alice, d0)],
      outputs: [
        lock_out(policy_alice, linear_lock(1)),
        key_out_ada(alice_key, 1),
      ],
      validity_range: valid_from(2 * day_ms - 1),
      extra_signatories: [alice_key],
    }
  payroll.spend(
    test_genesis,
    seed_a(),
    Some(d0),
    Claim { q: 1 },
    own_ref_a(),
    tx,
  )
}

test c_inv_11_rejects_overclaim_above_vested() fail {
  let d0 = linear_lock(0)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [lock_in(own_ref_a(), policy_alice, d0)],
      outputs: [
        lock_out(policy_alice, linear_lock(5 * 1000000 + 1)),
        key_out_ada(alice_key, 5 * 1000000 + 1),
      ],
      validity_range: valid_from(5 * day_ms),
      extra_signatories: [alice_key],
    }
  payroll.spend(
    test_genesis,
    seed_a(),
    Some(d0),
    Claim { q: 5 * 1000000 + 1 },
    own_ref_a(),
    tx,
  )
}

test c_inv_11_rejects_beneficiary_stealing_reserve_on_final_claim() fail {
  let d0 = linear_lock(0)
  let act = Claim { q: 10 * 1000000 }
  let raw_act: Data = act
  let tx =
    Transaction {
      ..placeholder,
      inputs: [lock_in(own_ref_a(), policy_alice, d0)],
      outputs: [key_out_ada(alice_key, 12 * 1000000)],
      mint: assets.from_asset(policy_alice, lock_nft_name, -1),
      validity_range: valid_from(10 * day_ms),
      extra_signatories: [alice_key],
      redeemers: [Pair(Spend(own_ref_a()), raw_act)],
    }
  payroll.spend(test_genesis, seed_a(), Some(d0), act, own_ref_a(), tx)
}

test c_inv_11_rejects_payout_to_non_beneficiary() fail {
  let d0 = linear_lock(0)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [lock_in(own_ref_a(), policy_alice, d0)],
      outputs: [
        lock_out(policy_alice, linear_lock(2 * 1000000)),
        key_out_ada(attacker_key, 2 * 1000000),
      ],
      validity_range: valid_from(2 * day_ms),
      extra_signatories: [alice_key],
    }
  payroll.spend(
    test_genesis,
    seed_a(),
    Some(d0),
    Claim { q: 2 * 1000000 },
    own_ref_a(),
    tx,
  )
}

test c_inv_11_rejects_immutable_term_mutation_on_continuation() {
  let d0 = linear_lock(0)
  let tampered = Lock { ..linear_lock(2 * 1000000), end: 3 * day_ms }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [lock_in(own_ref_a(), policy_alice, d0)],
      outputs: [
        lock_out(policy_alice, tampered),
        key_out_ada(alice_key, 2 * 1000000),
      ],
      validity_range: valid_from(2 * day_ms),
      extra_signatories: [alice_key],
    }
  !payroll.spend(
    test_genesis,
    seed_a(),
    Some(d0),
    Claim { q: 2 * 1000000 },
    own_ref_a(),
    tx,
  )
}

test c_inv_11_rejects_unbounded_lower_bound() fail {
  let d0 = linear_lock(0)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [lock_in(own_ref_a(), policy_alice, d0)],
      outputs: [
        lock_out(policy_alice, linear_lock(2 * 1000000)),
        key_out_ada(alice_key, 2 * 1000000),
      ],
      validity_range: interval.everything,
      extra_signatories: [alice_key],
    }
  payroll.spend(
    test_genesis,
    seed_a(),
    Some(d0),
    Claim { q: 2 * 1000000 },
    own_ref_a(),
    tx,
  )
}

test c_inv_11_rejects_hidden_outflows() fail {
  let d0 = linear_lock(0)
  let tx_hidden =
    Transaction {
      ..placeholder,
      inputs: [lock_in(own_ref_a(), policy_alice, d0)],
      outputs: [
        lock_out(policy_alice, linear_lock(2 * 1000000)),
        key_out_ada(alice_key, 2 * 1000000),
      ],
      validity_range: valid_from(2 * day_ms),
      extra_signatories: [alice_key],
      proposal_procedures: [
        ProposalProcedure {
          deposit: 1000000,
          return_address: VerificationKey(attacker_key),
          governance_action: NicePoll,
        },
      ],
    }
  payroll.spend(
    test_genesis,
    seed_a(),
    Some(d0),
    Claim { q: 2 * 1000000 },
    own_ref_a(),
    tx_hidden,
  )
}

test c_inv_11_rejects_datum_hash_input() fail {
  let d0 = linear_lock(0)
  let tx_hash_datum =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: own_ref_a(),
          output: Output {
            ..lock_out(policy_alice, d0),
            datum: DatumHash(lock_id_a),
          },
        },
      ],
      outputs: [
        lock_out(policy_alice, linear_lock(2 * 1000000)),
        key_out_ada(alice_key, 2 * 1000000),
      ],
      validity_range: valid_from(2 * day_ms),
      extra_signatories: [alice_key],
    }
  payroll.spend(
    test_genesis,
    seed_a(),
    Some(d0),
    Claim { q: 2 * 1000000 },
    own_ref_a(),
    tx_hash_datum,
  )
}

test c_inv_11_rejects_zero_claim_and_final_continuation() fail {
  let d0 = linear_lock(0)
  let tx_zero =
    Transaction {
      ..placeholder,
      inputs: [lock_in(own_ref_a(), policy_alice, d0)],
      outputs: [lock_out(policy_alice, d0)],
      validity_range: valid_from(2 * day_ms),
      extra_signatories: [alice_key],
    }
  payroll.spend(
    test_genesis,
    seed_a(),
    Some(d0),
    Claim { q: 0 },
    own_ref_a(),
    tx_zero,
  )
}

test c_inv_11_rejects_continuation_on_final_claim() fail {
  let d0 = linear_lock(0)
  let tx_cont =
    Transaction {
      ..placeholder,
      inputs: [lock_in(own_ref_a(), policy_alice, d0)],
      outputs: [
        lock_out(policy_alice, linear_lock(10 * 1000000)),
        key_out_ada(alice_key, 10 * 1000000),
      ],
      validity_range: valid_from(10 * day_ms),
      extra_signatories: [alice_key],
    }
  payroll.spend(
    test_genesis,
    seed_a(),
    Some(d0),
    Claim { q: 10 * 1000000 },
    own_ref_a(),
    tx_cont,
  )
}

test c_v2_11_rejects_malformed_installment_schedules() {
  let unsorted =
    Lock {
      ..installment_lock(0),
      steps: [Step { at: 6000, q: 500 }, Step { at: 2000, q: 500 }],
    }
  let wrong_sum =
    Lock {
      ..installment_lock(0),
      steps: [Step { at: 2000, q: 400 }, Step { at: 10000, q: 500 }],
    }
  let pre_cliff =
    Lock {
      ..installment_lock(0),
      steps: [Step { at: 1500, q: 500 }, Step { at: 10000, q: 500 }],
    }
  let post_end =
    Lock {
      ..installment_lock(0),
      steps: [Step { at: 2000, q: 500 }, Step { at: 11000, q: 500 }],
    }
  and {
    !is_well_formed_lock(unsorted),
    !is_well_formed_lock(wrong_sum),
    !is_well_formed_lock(pre_cliff),
    !is_well_formed_lock(post_end),
  }
}

test c_v2_11_mint_rejects_missing_seed_nonzero_claimed_and_double_nft() {
  let d0 = linear_lock(0)
  let no_seed_tx =
    Transaction {
      ..placeholder,
      inputs: [key_in_ada(ext_ref(0), locker_key_1, 15 * 1000000)],
      outputs: [lock_out(policy_alice, d0)],
      mint: assets.from_asset(policy_alice, lock_nft_name, 1),
      extra_signatories: [locker_key_1, locker_key_2],
    }
  let pre_claimed_tx =
    Transaction {
      ..placeholder,
      inputs: [key_in_ada(seed_a(), locker_key_1, 15 * 1000000)],
      outputs: [lock_out(policy_alice, linear_lock(1000000))],
      mint: assets.from_asset(policy_alice, lock_nft_name, 1),
      extra_signatories: [locker_key_1, locker_key_2],
    }
  let double_nft_tx =
    Transaction {
      ..placeholder,
      inputs: [key_in_ada(seed_a(), locker_key_1, 15 * 1000000)],
      outputs: [lock_out(policy_alice, d0)],
      mint: assets.from_asset(policy_alice, lock_nft_name, 2),
      extra_signatories: [locker_key_1, locker_key_2],
    }
  and {
    !payroll.mint(test_genesis, seed_a(), CreateLock, policy_alice, no_seed_tx),
    !payroll.mint(
      test_genesis,
      seed_a(),
      CreateLock,
      policy_alice,
      pre_claimed_tx,
    ),
    !payroll.mint(
      test_genesis,
      seed_a(),
      CreateLock,
      policy_alice,
      double_nft_tx,
    ),
  }
}

test c_v2_11_rejects_burn_on_partial_claim() fail {
  let partial_act = Claim { q: 2 * 1000000 }
  let partial_raw: Data = partial_act
  let bad_burn_tx =
    Transaction {
      ..placeholder,
      inputs: [lock_in(own_ref_a(), policy_alice, linear_lock(0))],
      outputs: [],
      mint: assets.from_asset(policy_alice, lock_nft_name, -1),
      redeemers: [Pair(Spend(own_ref_a()), partial_raw)],
    }
  payroll.mint(test_genesis, seed_a(), BurnLock, policy_alice, bad_burn_tx)
}

test c_v2_11_rejects_withdraw_purpose() fail {
  let raw: Data = Void
  payroll.else(
    test_genesis,
    seed_a(),
    ScriptContext {
      transaction: placeholder,
      redeemer: raw,
      info: Withdrawing(VerificationKey(alice_key)),
    },
  )
}

test c_v2_11_rejects_publish_purpose() fail {
  let raw: Data = Void
  payroll.else(
    test_genesis,
    seed_a(),
    ScriptContext {
      transaction: placeholder,
      redeemer: raw,
      info: Publishing {
        at: 0,
        certificate: RegisterCredential {
          credential: VerificationKey(alice_key),
          deposit: Never,
        },
      },
    },
  )
}
