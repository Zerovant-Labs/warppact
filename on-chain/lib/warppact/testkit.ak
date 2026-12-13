//// Test-only transaction fixtures for WarpPact team Aiken tests.
////
//// Never import this module from validators/ or from the protocol modules
//// (state, identity, transition); verification/E01 checks that it does not
//// reach the compiled scripts. Values follow the public V1 fixture hashes in
//// planning/05-INTERFACES.md (owner=11.., delegate=22.., merchant=33..,
//// seed body 44.. index 0). Policy hashes are synthetic.

use aiken/builtin
use aiken/crypto.{VerificationKeyHash}
use aiken/interval.{Finite, Interval, IntervalBound}
use aiken/primitive/bytearray
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{Assets, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Redeemer, ScriptPurpose,
  Spend, Transaction, placeholder,
}
use warppact/identity.{marker_name}
use warppact/state.{AccountDatum, SpendAction}

pub const owner: VerificationKeyHash =
  #"11111111111111111111111111111111111111111111111111111111"

pub const delegate: VerificationKeyHash =
  #"22222222222222222222222222222222222222222222222222222222"

pub const merchant_key: VerificationKeyHash =
  #"33333333333333333333333333333333333333333333333333333333"

pub const other_owner: VerificationKeyHash =
  #"66666666666666666666666666666666666666666666666666666666"

/// Account instance A (owner, seed_a) and B (other_owner, seed_b).
pub const policy_a: PolicyId =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

pub const policy_b: PolicyId =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

pub const foreign_script: PolicyId =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

pub const ada = 1000000

pub fn seed_a() -> OutputReference {
  OutputReference {
    transaction_id: #"4444444444444444444444444444444444444444444444444444444444444444",
    output_index: 0,
  }
}

pub fn seed_b() -> OutputReference {
  OutputReference {
    transaction_id: #"4444444444444444444444444444444444444444444444444444444444444444",
    output_index: 1,
  }
}

pub fn account_ref(index: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"7777777777777777777777777777777777777777777777777777777777777777",
    output_index: index,
  }
}

pub fn wallet_ref(index: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"8888888888888888888888888888888888888888888888888888888888888888",
    output_index: index,
  }
}

pub fn key_address(key: VerificationKeyHash) -> Address {
  Address { payment_credential: VerificationKey(key), stake_credential: None }
}

pub fn merchant() -> Address {
  key_address(merchant_key)
}

pub fn marker(h: PolicyId, quantity: Int) -> Assets {
  assets.from_asset(h, marker_name, quantity)
}

/// Lovelace plus one marker of `h`.
pub fn account_value(h: PolicyId, lovelace: Int) -> Assets {
  assets.from_lovelace(lovelace) |> assets.merge(marker(h, 1))
}

pub fn account_output(h: PolicyId, lovelace: Int, d: AccountDatum) -> Output {
  Output {
    address: identity.account_address(h),
    value: account_value(h, lovelace),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

pub fn account_input(
  ref: OutputReference,
  h: PolicyId,
  lovelace: Int,
  d: AccountDatum,
) -> Input {
  Input { output_reference: ref, output: account_output(h, lovelace, d) }
}

pub fn key_output(key: VerificationKeyHash, lovelace: Int) -> Output {
  Output {
    address: key_address(key),
    value: assets.from_lovelace(lovelace),
    datum: NoDatum,
    reference_script: None,
  }
}

pub fn wallet_input(
  ref: OutputReference,
  key: VerificationKeyHash,
  lovelace: Int,
) -> Input {
  Input { output_reference: ref, output: key_output(key, lovelace) }
}

/// An input locked by some unrelated script.
pub fn script_input(ref: OutputReference, h: PolicyId, lovelace: Int) -> Input {
  Input {
    output_reference: ref,
    output: Output {
      address: Address { payment_credential: Script(h), stake_credential: None },
      value: assets.from_lovelace(lovelace),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

pub fn spend_redeemer(
  ref: OutputReference,
  action: SpendAction,
) -> Pair<ScriptPurpose, Redeemer> {
  let raw: Data = action
  Pair(Spend(ref), raw)
}

pub fn tx(
  inputs: List<Input>,
  outputs: List<Output>,
  mint: Assets,
  signers: List<VerificationKeyHash>,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: inputs,
    outputs: outputs,
    mint: mint,
    extra_signatories: signers,
  }
}

// ------------------------------------------------- continuing actions ---

/// Mandate expiry used by the V1 fixtures (2026-12-13T00:00:00Z... in ms).
pub const expiry = 1797163200000

/// Validity window ending one hour before `expiry`, both bounds inclusive.
pub const window_lo = 1797150000000

pub const window_hi = 1797159600000

pub fn range(lo: Int, hi: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound { bound_type: Finite(lo), is_inclusive: True },
    upper_bound: IntervalBound { bound_type: Finite(hi), is_inclusive: True },
  }
}

/// Granted state of the V1 example: ceiling 25 ADA, cap 5 ADA, reserve 5 ADA.
pub fn active(spent: Int) -> AccountDatum {
  AccountDatum {
    version: 1,
    seq: 5,
    reserve: 5 * ada,
    ceiling: Some(25 * ada),
    spent,
    enabled: 1,
    delegate: Some(delegate),
    cap: 5 * ada,
    merchant: Some(merchant()),
    expiry_ms: expiry,
  }
}

/// A continuing transaction of instance `h`: the account input (ref 0) with
/// `value` lovelace and state `current`, one ADA-only key input of `signer`,
/// the successor first, then `extra` outputs; signed by `signer` within the
/// standard validity window.
pub fn continuing(
  h: PolicyId,
  current: AccountDatum,
  value: Int,
  next: AccountDatum,
  next_value: Int,
  signer: VerificationKeyHash,
  extra: List<Output>,
) -> Transaction {
  Transaction {
    ..tx(
      [
        account_input(account_ref(0), h, value, current),
        wallet_input(wallet_ref(0), signer, 20 * ada),
      ],
      [account_output(h, next_value, next), ..extra],
      assets.zero,
      [signer],
    ),
    validity_range: range(window_lo, window_hi),
  }
}

// ------------------------------------------------------------ fuzzing ---
// Minimal property-test generators over the compiler's PRNG protocol, so the
// project needs no extra Aiken dependency (aiken.lock is manifest-pinned).

/// One pseudo-random byte (0..255).
pub fn byte() -> Fuzzer<Int> {
  fn(prng) {
    when prng is {
      Seeded { seed, choices } -> {
        let b = builtin.index_bytearray(seed, 0)
        Some(
          (
            Seeded {
              seed: crypto.blake2b_256(seed),
              choices: bytearray.push(choices, b),
            },
            b,
          ),
        )
      }
      Replayed { cursor, choices } ->
        if cursor >= 1 {
          Some(
            (
              Replayed { cursor: cursor - 1, choices },
              builtin.index_bytearray(choices, cursor - 1),
            ),
          )
        } else {
          None
        }
    }
  }
}

pub fn map(f: Fuzzer<a>, g: fn(a) -> b) -> Fuzzer<b> {
  fn(prng) {
    when f(prng) is {
      None -> None
      Some((next, a)) -> Some((next, g(a)))
    }
  }
}

pub fn and_then(f: Fuzzer<a>, g: fn(a) -> Fuzzer<b>) -> Fuzzer<b> {
  fn(prng) {
    when f(prng) is {
      None -> None
      Some((next, a)) -> g(a)(next)
    }
  }
}

pub fn constant(a: a) -> Fuzzer<a> {
  fn(prng) { Some((prng, a)) }
}

/// A uniform-ish integer in [lo, hi] (hi - lo < 2^32), from four bytes.
pub fn int_between(lo: Int, hi: Int) -> Fuzzer<Int> {
  let b0 <- and_then(byte())
  let b1 <- and_then(byte())
  let b2 <- and_then(byte())
  let b3 <- map(byte())
  let n = ( ( b0 * 256 + b1 ) * 256 + b2 ) * 256 + b3
  lo + n % ( hi - lo + 1 )
}

/// A list of exactly `n` values.
pub fn list_of(f: Fuzzer<a>, n: Int) -> Fuzzer<List<a>> {
  if n <= 0 {
    constant([])
  } else {
    let x <- and_then(f)
    let xs <- map(list_of(f, n - 1))
    [x, ..xs]
  }
}
