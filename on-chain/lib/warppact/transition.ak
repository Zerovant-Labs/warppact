//// WarpPact account spend transitions.
////
//// Canonical specification: planning/04-FINANCIAL-PROTOCOL.md, "Actions" and
//// "Accounting and ordering". Every action except Close consumes exactly one
//// authentic account input (the own input) and produces exactly one
//// same-address, same-marker inline successor without reference script, with
//// version preserved and seq incremented by exactly one. Every field not
//// named by an action's rule is copied verbatim. Other script inputs are
//// refused. Close retires the identity together with the Destroy mint.
////
//// Amounts are lovelace; principal P = account lovelace V - reserve R.

use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval.{Finite, Interval, IntervalBound}
use aiken/primitive/bytearray
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{Assets}
use cardano/transaction.{
  NoDatum, Output, OutputReference, Transaction, find_input,
}
use warppact/identity
use warppact/state.{
  AccountDatum, Close, Fund, Pay, Revoke, Set, SpendAction, Withdraw, is_uint,
}

/// Spend handler body for account instance parameterized by `owner`. The
/// account hash H is derived from the payment credential of the own input.
pub fn validate_spend(
  owner: VerificationKeyHash,
  datum: Option<AccountDatum>,
  action: SpendAction,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  expect Some(own_input) = find_input(tx.inputs, own_ref)
  expect Script(h) = own_input.output.address.payment_credential
  let current = identity.account_state(own_input.output, h)
  expect Some(witnessed) = datum
  expect witnessed == current
  let value = assets.lovelace_of(own_input.output.value)
  when action is {
    Close -> validate_close(owner, h, own_input.output.value, own_ref, tx)
    _ -> {
      expect identity.only_own_script_input(tx.inputs, own_ref)
      expect [successor] =
        list.filter(
          tx.outputs,
          fn(output) { identity.pays_to_script(output.address, h) },
        )
      let next = identity.account_state(successor, h)
      let next_value = assets.lovelace_of(successor.value)
      expect next.seq == current.seq + 1
      when action is {
        Fund { delta_principal, delta_reserve } ->
          validate_fund(
            owner,
            h,
            current,
            value,
            next,
            next_value,
            delta_principal,
            delta_reserve,
            tx,
          )
        Set { limit, delegate, cap, merchant, expiry_ms } ->
          validate_set(
            owner,
            h,
            current,
            value,
            next,
            next_value,
            limit,
            delegate,
            cap,
            merchant,
            expiry_ms,
            tx,
          )
        Pay { amount } ->
          validate_pay(h, own_ref, current, value, next, next_value, amount, tx)
        Revoke -> validate_revoke(owner, h, current, value, next, next_value, tx)
        Withdraw { amount } ->
          validate_withdraw(owner, h, current, value, next, next_value, amount, tx)
        Close -> fail @"unreachable"
      }
    }
  }
}

/// No token of this account's policy is minted or burned.
fn no_marker_mint(tx: Transaction, h: ByteArray) -> Bool {
  assets.tokens(tx.mint, h) == assets.tokens(assets.zero, h)
}

/// The successor of `current` with only seq advanced.
fn advanced(current: AccountDatum) -> AccountDatum {
  AccountDatum { ..current, seq: current.seq + 1 }
}

/// Principal P = V - R; fails when negative (inconsistent account).
fn principal(current: AccountDatum, value: Int) -> Int {
  let p = value - current.reserve
  expect p >= 0
  p
}

/// Owner-signed administrative action predicate shared by Fund, Set,
/// Revoke and Withdraw.
fn owner_signed(owner: VerificationKeyHash, tx: Transaction) -> Bool {
  list.has(tx.extra_signatories, owner)
}

/// 0 Fund(deltaPrincipal, deltaReserve): owner; non-negative deltas with a
/// positive sum; R' = R + deltaReserve; policy and spent unchanged;
/// V' = V + deltaPrincipal + deltaReserve.
pub fn validate_fund(
  owner: VerificationKeyHash,
  h: ByteArray,
  current: AccountDatum,
  value: Int,
  next: AccountDatum,
  next_value: Int,
  delta_principal: Int,
  delta_reserve: Int,
  tx: Transaction,
) -> Bool {
  let reserve = current.reserve + delta_reserve
  and {
    owner_signed(owner, tx)?,
    is_uint(delta_principal)?,
    is_uint(delta_reserve)?,
    (delta_principal + delta_reserve > 0)?,
    is_uint(reserve)?,
    (next == AccountDatum { ..advanced(current), reserve: reserve })?,
    (next_value == value + delta_principal + delta_reserve)?,
    is_uint(next_value)?,
    no_marker_mint(tx, h)?,
  }
}

/// 1 Set(limit, delegate, cap, merchant, expiryMs): owner. The first Set fixes
/// the lifetime ceiling; later limits are <= the previous ceiling and >= spent.
/// Delegate is a 28-byte key hash different from owner; merchant is a
/// key-controlled enterprise address whose 28-byte key differs from both. 0 < cap <= limit. Expiry is finite and
/// later than the finite upper bound of the validity interval. Spent and
/// reserve are preserved; V' = V.
pub fn validate_set(
  owner: VerificationKeyHash,
  h: ByteArray,
  current: AccountDatum,
  value: Int,
  next: AccountDatum,
  next_value: Int,
  limit: Int,
  delegate: VerificationKeyHash,
  cap: Int,
  merchant: Address,
  expiry_ms: Int,
  tx: Transaction,
) -> Bool {
  let limit_ok =
    when current.ceiling is {
      None -> True
      Some(ceiling) -> limit <= ceiling
    }
  let merchant_key_ok =
    when merchant is {
      Address {
        payment_credential: VerificationKey(key),
        stake_credential: None,
      } -> is_key_hash(key) && key != owner && key != delegate
      _ -> False
    }
  let expiry_ok =
    when tx.validity_range.upper_bound.bound_type is {
      Finite(upper) -> expiry_ms > upper
      _ -> False
    }
  and {
    owner_signed(owner, tx)?,
    is_uint(limit)?,
    limit_ok?,
    (limit >= current.spent)?,
    is_key_hash(delegate)?,
    (delegate != owner)?,
    merchant_key_ok?,
    (cap > 0)?,
    (cap <= limit)?,
    is_uint(expiry_ms)?,
    expiry_ok?,
    (next == AccountDatum {
      ..advanced(current),
      ceiling: Some(limit),
      enabled: 1,
      delegate: Some(delegate),
      cap: cap,
      merchant: Some(merchant),
      expiry_ms: expiry_ms,
    })?,
    (next_value == value)?,
    no_marker_mint(tx, h)?,
  }
}

/// True when every instant of the validity interval is strictly before
/// `expiry_ms`, and both bounds are finite.
pub fn before_expiry(range: Interval, expiry_ms: Int) -> Bool {
  let lower_finite =
    when range.lower_bound.bound_type is {
      Finite(_) -> True
      _ -> False
    }
  let upper_ok =
    when range.upper_bound is {
      IntervalBound { bound_type: Finite(upper), is_inclusive: True } ->
        upper < expiry_ms
      IntervalBound { bound_type: Finite(upper), is_inclusive: False } ->
        upper <= expiry_ms
      _ -> False
    }
  lower_finite && upper_ok
}

/// 2 Pay(amount): current delegate signs; enabled mandate with all fields
/// present; 0 < a <= cap, spent + a <= ceiling, a <= P; finite validity
/// interval strictly before expiry. spent' = spent + a, V' = V - a, R' = R.
/// Exactly one merchant output of exactly `a` lovelace and nothing else;
/// other outputs are the successor and at most one ADA-only change output to
/// the delegate enterprise address. Extra inputs are ADA-only key inputs of
/// the delegate. No mint, certificate, withdrawal, vote, proposal or donation.
pub fn validate_pay(
  h: ByteArray,
  own_ref: OutputReference,
  current: AccountDatum,
  value: Int,
  next: AccountDatum,
  next_value: Int,
  amount: Int,
  tx: Transaction,
) -> Bool {
  expect Some(delegate) = current.delegate
  expect Some(merchant) = current.merchant
  expect Some(ceiling) = current.ceiling
  let change_address = identity.owner_address(delegate)
  let merchant_outputs =
    list.filter(tx.outputs, fn(output) { output.address == merchant })
  let change_outputs =
    list.filter(tx.outputs, fn(output) { output.address == change_address })
  let outputs_shape =
    list.all(
      tx.outputs,
      fn(output) {
        output.address == merchant || output.address == change_address || identity.pays_to_script(
          output.address,
          h,
        )
      },
    )
  let fee_inputs_ok =
    list.all(
      tx.inputs,
      fn(input) {
        input.output_reference == own_ref || and {
          input.output.address.payment_credential == VerificationKey(delegate),
          ada_only(input.output.value),
        }
      },
    )
  and {
    list.has(tx.extra_signatories, delegate)?,
    (current.enabled == 1)?,
    (amount > 0)?,
    (amount <= current.cap)?,
    (current.spent + amount <= ceiling)?,
    (amount <= principal(current, value))?,
    before_expiry(tx.validity_range, current.expiry_ms)?,
    (merchant != change_address)?,
    when merchant_outputs is {
      [paid] -> and {
          paid.value == assets.from_lovelace(amount),
          paid.reference_script == None,
        }
      _ -> False
    }?,
    when change_outputs is {
      [] -> True
      [change] -> and {
          ada_only(change.value),
          change.datum == NoDatum,
          change.reference_script == None,
        }
      _ -> False
    }?,
    outputs_shape?,
    fee_inputs_ok?,
    (next == AccountDatum { ..advanced(current), spent: current.spent + amount })?,
    (next_value == value - amount)?,
    (tx.mint == assets.zero)?,
    (tx.certificates == [])?,
    (tx.withdrawals == [])?,
    (tx.votes == [])?,
    (tx.proposal_procedures == [])?,
    (tx.treasury_donation == None)?,
  }
}

/// 3 Revoke: owner; enabled=0, delegate/merchant cleared, cap and expiry
/// zeroed; ceiling, spent and reserve preserved; V' = V.
pub fn validate_revoke(
  owner: VerificationKeyHash,
  h: ByteArray,
  current: AccountDatum,
  value: Int,
  next: AccountDatum,
  next_value: Int,
  tx: Transaction,
) -> Bool {
  and {
    owner_signed(owner, tx)?,
    (next == AccountDatum {
      ..advanced(current),
      enabled: 0,
      delegate: None,
      cap: 0,
      merchant: None,
      expiry_ms: 0,
    })?,
    (next_value == value)?,
    no_marker_mint(tx, h)?,
  }
}

/// 4 Withdraw(amount): owner; 0 < a <= P; policy, ceiling, spent and R
/// preserved; V' = V - a; a designated output pays exactly `a` lovelace and
/// nothing else to the owner enterprise address, without datum or reference
/// script.
pub fn validate_withdraw(
  owner: VerificationKeyHash,
  h: ByteArray,
  current: AccountDatum,
  value: Int,
  next: AccountDatum,
  next_value: Int,
  amount: Int,
  tx: Transaction,
) -> Bool {
  let payout =
    list.any(
      tx.outputs,
      fn(output) {
        and {
          output.address == identity.owner_address(owner),
          output.value == assets.from_lovelace(amount),
          output.datum == NoDatum,
          output.reference_script == None,
        }
      },
    )
  and {
    owner_signed(owner, tx)?,
    (amount > 0)?,
    (amount <= principal(current, value))?,
    (next == advanced(current))?,
    (next_value == value - amount)?,
    payout?,
    no_marker_mint(tx, h)?,
  }
}

/// Close: owner signature, same-instance Destroy (exactly -1 marker, nothing
/// else minted), no successor at the account payment credential, no other
/// script input, and a designated owner payout at the owner enterprise key
/// address, without datum or reference script, of at least the full account
/// lovelace V. Allowed in any policy state; fees and collateral are external.
pub fn validate_close(
  owner: VerificationKeyHash,
  h: ByteArray,
  account_value: Assets,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  let full = assets.lovelace_of(account_value)
  let payout =
    list.any(
      tx.outputs,
      fn(output) {
        and {
          output.address == identity.owner_address(owner),
          output.datum == NoDatum,
          output.reference_script == None,
          assets.lovelace_of(output.value) >= full,
        }
      },
    )
  and {
    owner_signed(owner, tx)?,
    identity.mints_exactly(tx.mint, h, -1)?,
    identity.only_own_script_input(tx.inputs, own_ref)?,
    list.all(
      tx.outputs,
      fn(output) { !identity.pays_to_script(output.address, h) },
    )?,
    payout?,
  }
}

/// A Cardano payment key hash is exactly 28 bytes (Blake2b-224). Shorter or
/// longer byte strings could never match a witness and would strand a grant.
fn is_key_hash(key: ByteArray) -> Bool {
  bytearray.length(key) == 28
}

fn ada_only(value: Assets) -> Bool {
  assets.without_lovelace(value) == assets.zero
}
