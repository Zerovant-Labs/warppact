//// WarpPact Protocol V2 spend transitions.
////
//// Canonical specification: planning/v2/04-FINANCIAL-PROTOCOL.md and
//// planning/v2/05-POLICY-SYSTEM.md. Composes identity/value authenticity,
//// ContractsLibrary allowlist/denylist/fee-cap/asset-movement/hidden-outflow
//// guards, and the policy rules in v2/core/policy_bridge.
////
//// `next_state` computes the only state an action may produce and fails on any
//// denial. The successor output must then carry exactly that state and value.

use aiken/cbor
use aiken/collection/list
use aiken/crypto.{blake2b_256}
use aiken/interval.{Finite, IntervalBound}
use cardano/address.{Address, Script}
use cardano/assets.{Assets, PolicyId}
use cardano/transaction.{
  DatumHash, InlineDatum, NoDatum, Output, OutputReference, Transaction,
  find_input,
}
use v2/core/composition
use v2/core/guard.{guarded}
use v2/core/identity
use v2/core/policy_bridge
use v2/core/types.{
  Action, Allocate, AssetId, Balance, Cancel, Close, Configure, Create, Finish,
  Fund, Grant, Owners, Pay, Pending, Rotate, SpendEnvelope, Start, Sweep,
  VaultState, Withdraw, ada_asset, compare_asset, is_hash32, is_positive_uint,
  is_uint, is_valid_asset, is_well_formed_recovery_opt,
}

/// Top-level spend validator body.
pub fn validate_spend(
  genesis32: ByteArray,
  datum: Option<VaultState>,
  envelope: SpendEnvelope,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  let SpendEnvelope { ref, version, nonce, reserve_increase, action } = envelope
  validate_action(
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

/// Every rule of a vault spend that does not depend on how the redeemer
/// carries the action. Shared by v2/core and v2/governance.
pub fn validate_action(
  genesis32: ByteArray,
  datum: Option<VaultState>,
  ref: OutputReference,
  version: Int,
  nonce: Int,
  reserve_increase: Int,
  action: Action,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  expect Some(own_input) = find_input(tx.inputs, own_ref)
  expect Script(h) = own_input.output.address.payment_credential
  expect Some(current) = datum
  expect and {
      is_hash32(genesis32),
      identity.check_successor_output(own_input.output, h, current),
      ref == own_ref,
      version == current.version,
      nonce == current.nonce,
      is_uint(reserve_increase),
      identity.only_own_script_input(tx.inputs, own_ref),
      composition.check_no_hidden_outflows(tx),
      when action is {
        Configure { .. } -> guarded(tx, h)
        _ -> tx.withdrawals == []
      },
      tx.votes == [],
      when action is {
        Fund { .. } -> True
        _ -> reserve_increase == 0
      },
      when action is {
        Cancel | Finish -> current.pending != None
        Pay { .. } -> True
        _ -> current.pending == None
      },
      when action is {
        Pay { .. } | Start { .. } | Finish -> True
        _ -> composition.threshold_signed(current.owners, tx)
      },
      when action is {
        Pay { .. } -> True
        _ ->
          composition.check_no_denied(tx, h, current.settings.denied_addresses)
      },
    }
  if action == Close {
    validate_close(h, current, tx)
  } else {
    expect [successor] = list.filter(
      tx.outputs,
      fn(output) { identity.pays_to_script(output.address, h) },
    )
    expect
      when action is {
        Allocate { .. } -> identity.no_marker_mint(tx.mint, h)
        _ -> tx.mint == assets.zero
      }
    identity.check_successor_output(
      successor,
      h,
      next_state(h, own_ref, current, reserve_increase, action, tx),
    )
  }
}

fn bound_lower(b: IntervalBound) -> Int {
  expect Finite(lo) = b.bound_type
  if b.is_inclusive {
    lo
  } else {
    lo + 1
  }
}

/// Exclusive upper end of a transaction's validity; fails when unbounded.
pub fn bound_upper(b: IntervalBound) -> Int {
  expect Finite(hi) = b.bound_type
  if b.is_inclusive {
    hi + 1
  } else {
    hi
  }
}

fn credit_principal(
  balances: List<Balance>,
  asset: AssetId,
  q: Int,
) -> List<Balance> {
  when balances is {
    [] -> [Balance { asset, principal: q, accrued: 0 }]
    [b, ..rest] ->
      when compare_asset(asset, b.asset) is {
        Less -> [Balance { asset, principal: q, accrued: 0 }, ..balances]
        Equal -> {
          let principal = b.principal + q
          expect is_uint(principal)
          [Balance { ..b, principal }, ..rest]
        }
        Greater -> [b, ..credit_principal(rest, asset, q)]
      }
  }
}

/// Move `debit` out of principal and `fee` into accrued for one asset.
/// Fails when the asset is absent or its principal is too small.
fn debit_principal(
  balances: List<Balance>,
  asset: AssetId,
  debit: Int,
  fee: Int,
) -> List<Balance> {
  expect [b, ..rest] = balances
  if b.asset == asset {
    let principal = b.principal - debit
    let accrued = b.accrued + fee
    expect principal >= 0 && is_uint(accrued)
    [Balance { asset, principal, accrued }, ..rest]
  } else {
    [b, ..debit_principal(rest, asset, debit, fee)]
  }
}

fn carries_exact(output: Output, asset: AssetId, q: Int, mint: Assets) -> Bool {
  let expected = assets.add(mint, asset.policy, asset.name, q)
  if asset == ada_asset {
    output.value == expected
  } else {
    assets.without_lovelace(output.value) == expected
  }
}

/// True when some output pays exactly (asset, q) to `addr` with no datum and
/// no reference script.
fn pays_exact(tx: Transaction, addr: Address, asset: AssetId, q: Int) -> Bool {
  list.any(
    tx.outputs,
    fn(o) {
      and {
        o.address == addr,
        o.datum == NoDatum,
        o.reference_script == None,
        carries_exact(o, asset, q, assets.zero),
      }
    },
  )
}

fn first_owner_address(owners: Owners) -> Address {
  expect [first, ..] = owners.keys
  identity.owner_address(first)
}

fn next_state(
  h: PolicyId,
  own_ref: OutputReference,
  current: VaultState,
  reserve_increase: Int,
  action: Action,
  tx: Transaction,
) -> VaultState {
  let next = VaultState { ..current, nonce: current.nonce + 1 }
  let bumped = fn() {
    expect is_uint(next.version + 1)
    VaultState { ..next, version: next.version + 1 }
  }
  expect is_uint(next.nonce)
  when action is {
    Fund { asset, q } -> {
      let reserve = current.reserve + reserve_increase
      let balances = credit_principal(current.balances, asset, q)
      expect and {
          is_valid_asset(asset),
          asset.policy != h,
          is_positive_uint(q),
          asset == ada_asset || reserve_increase == 0,
          is_uint(reserve),
          list.length(balances) <= 2,
        }
      VaultState { ..next, reserve, balances }
    }
    Pay { grant, merchant, asset, q, intent } -> {
      // Grant, merchant and asset have to match entries of a well-formed
      // state, so their own shape needs no separate check.
      expect is_positive_uint(q) && is_hash32(intent)
      let (merchant_addr, fee, debit, max_net, max_att, counters) = policy_bridge.authorize_pay(
        h,
        current,
        grant,
        merchant,
        asset,
        q,
        bound_lower(tx.validity_range.lower_bound),
        bound_upper(tx.validity_range.upper_bound),
        tx.extra_signatories,
      )
      expect
        pay_outputs_ok(
          h,
          own_ref,
          current,
          merchant_addr,
          asset,
          q,
          max_net,
          max_att,
          tx,
        )
      VaultState {
        ..next,
        balances: debit_principal(current.balances, asset, debit, fee),
        counters,
      }
    }
    Configure { settings, grants, paused } -> {
      expect composition.check_no_denied(tx, h, settings.denied_addresses)
      VaultState { ..bumped(), settings, grants, paused }
    }
    Withdraw { asset, q } -> {
      expect and {
          is_positive_uint(q),
          pays_exact(tx, first_owner_address(current.owners), asset, q),
        }
      VaultState {
        ..next,
        balances: debit_principal(current.balances, asset, q, 0),
      }
    }
    Sweep { asset } -> {
      expect Some(b) = list.find(current.balances, fn(b) { b.asset == asset })
      let fee = current.settings.fee
      expect and {
          b.accrued > 0,
          list.all(
            fee.threshold_by_asset,
            fn(t) { t.asset != asset || b.accrued >= t.threshold },
          ),
          pays_exact(tx, fee.destination, asset, b.accrued),
        }
      VaultState {
        ..next,
        balances: debit_principal(current.balances, asset, 0, -b.accrued),
      }
    }
    Rotate { owners, recovery } -> {
      expect and {
          is_well_formed_recovery_opt(recovery),
          composition.threshold_signed(owners, tx),
          or {
            recovery == current.recovery,
            when current.recovery is {
              None -> True
              Some(existing) ->
                composition.threshold_signed(existing.owners, tx)
            },
          },
        }
      VaultState { ..bumped(), owners, recovery }
    }
    Start { new_owners } -> {
      let start_ms = bound_upper(tx.validity_range.upper_bound)
      expect Some(rec) = current.recovery
      expect and {
          is_uint(start_ms),
          composition.threshold_signed(rec.owners, tx),
          composition.threshold_signed(new_owners, tx),
        }
      VaultState {
        ..bumped(),
        paused: True,
        pending: Some(Pending { new_owners, start_ms }),
      }
    }
    Cancel -> VaultState { ..bumped(), paused: False, pending: None }
    Finish -> {
      expect Some(p) = current.pending
      expect Some(rec) = current.recovery
      let ready_at = p.start_ms + rec.delay_ms
      expect and {
          bound_lower(tx.validity_range.lower_bound) >= ready_at,
          composition.threshold_signed(rec.owners, tx),
          composition.threshold_signed(p.new_owners, tx),
        }
      VaultState {
        ..bumped(),
        owners: p.new_owners,
        paused: False,
        grants: list.map(current.grants, fn(g) { Grant { ..g, active: False } }),
        pending: None,
      }
    }
    Allocate { target_address, datum_hash, asset, q } -> {
      expect and {
          is_positive_uint(q),
          target_address != identity.account_address(h),
          list.all(
            assets.flatten(tx.mint),
            fn(t) { t.1st != assets.ada_policy_id && t.3rd > 0 },
          ),
          list.any(
            tx.outputs,
            fn(o) {
              and {
                o.address == target_address,
                o.reference_script == None,
                when o.datum is {
                  DatumHash(dh) -> dh == datum_hash
                  InlineDatum(raw) ->
                    blake2b_256(cbor.serialise(raw)) == datum_hash
                  NoDatum -> False
                },
                carries_exact(o, asset, q, tx.mint),
              }
            },
          ),
        }
      VaultState {
        ..next,
        balances: debit_principal(current.balances, asset, q, 0),
      }
    }
    Create | Close -> fail
  }
}

/// Where a payment may send value: exactly one merchant output with the exact
/// amount, and plain ADA change back to the key addresses that paid the fee.
fn pay_outputs_ok(
  h: PolicyId,
  own_ref: OutputReference,
  current: VaultState,
  merchant_addr: Address,
  asset: AssetId,
  q: Int,
  max_net: Int,
  max_att: Int,
  tx: Transaction,
) -> Bool {
  let ext_inputs = list.filter(
    tx.inputs,
    fn(i) { i.output_reference != own_ref },
  )
  let ext_addrs = list.map(ext_inputs, fn(i) { i.output.address })
  expect [merchant_out] = list.filter(
    tx.outputs,
    fn(o) { o.address == merchant_addr },
  )
  let is_ada = asset == ada_asset
  and {
    merchant_addr != identity.account_address(h),
    !list.has(ext_addrs, merchant_addr),
    list.all(
      ext_inputs,
      fn(i) { assets.without_lovelace(i.output.value) == assets.zero },
    ),
    composition.settings_outputs_allowed(
      tx,
      h,
      current.settings,
      [merchant_addr, ..ext_addrs],
      max_net,
    ),
    composition.check_allowed_assets_moved(
      tx,
      h,
      if is_ada {
        []
      } else {
        [Pair(asset.policy, [asset.name])]
      },
    ),
    merchant_out.reference_script == None,
    carries_exact(merchant_out, asset, q, assets.zero),
    is_ada || assets.lovelace_of(merchant_out.value) <= max_att,
    list.all(
      tx.outputs,
      fn(o) {
        or {
          identity.pays_to_script(o.address, h),
          o.address == merchant_addr,
          and {
            o.datum == NoDatum,
            o.reference_script == None,
            assets.without_lovelace(o.value) == assets.zero,
          },
        }
      },
    ),
  }
}

/// Close(6): burns the -1 marker, leaves no successor, pays principal and
/// reserve to the first sorted owner and accrued fees to the fee destination.
fn validate_close(h: PolicyId, current: VaultState, tx: Transaction) -> Bool {
  let owner_addr = first_owner_address(current.owners)
  let fee_dest = current.settings.fee.destination
  let paid = fn(addr) {
    list.foldl(
      tx.outputs,
      assets.zero,
      fn(o, acc) {
        if o.address == addr && o.datum == NoDatum && o.reference_script == None {
          assets.merge(acc, o.value)
        } else {
          acc
        }
      },
    )
  }
  let owed = fn(base, amount_of: fn(Balance) -> Int) {
    list.foldl(
      current.balances,
      base,
      fn(b, acc) { assets.add(acc, b.asset.policy, b.asset.name, amount_of(b)) },
    )
  }
  let principal = owed(
    assets.from_lovelace(current.reserve),
    fn(b) { b.principal },
  )
  and {
    identity.mints_exactly(tx.mint, h, -1),
    list.all(tx.outputs, fn(o) { !identity.pays_to_script(o.address, h) }),
    if owner_addr == fee_dest {
      assets.match(paid(owner_addr), owed(principal, fn(b) { b.accrued }), >=)
    } else {
      assets.match(paid(owner_addr), principal, >=) && assets.match(
        paid(fee_dest),
        owed(assets.zero, fn(b) { b.accrued }),
        >=,
      )
    },
  }
}
