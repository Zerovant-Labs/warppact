//// WarpPact Protocol V2 spend transition shell.
////
//// Canonical specification: planning/v2/04-FINANCIAL-PROTOCOL.md and
//// planning/v2/05-POLICY-SYSTEM.md. Enforces envelope binding, owner threshold
//// administration (WP-01), recovery lifecycle freeze/delay, Settings allowlist
//// and fee cap composition (GAP-07), exact multiset value conservation, and
//// false marker/mint rejection (INV-01).

use aiken/cbor
use aiken/collection/list
use aiken/crypto.{blake2b_256}
use aiken/interval.{Finite, Interval, IntervalBound}
use cardano/address.{Address, Script}
use cardano/assets.{Assets, PolicyId}
use cardano/transaction.{
  DatumHash, InlineDatum, NoDatum, Output, OutputReference, Transaction,
  find_input,
}
use v2/core/composition
use v2/core/identity
use v2/core/types.{
  Allocate, AssetId, AssetThreshold, Balance, Cancel, Close, Configure,
  Create, Finish, Fund, Grant, Merchant, Owners, Pay, Pending, Recovery, Rotate,
  Rule, Settings, SpendEnvelope, Start, Sweep, VaultState, Withdraw, ada_asset,
  compare_asset, is_hash32, is_positive_uint, is_uint, is_valid_address,
  is_valid_asset, is_well_formed_grants, is_well_formed_owners,
  is_well_formed_recovery_opt, is_well_formed_settings,
}

/// Top-level spend validator body.
pub fn validate_spend(
  genesis32: ByteArray,
  datum: Option<VaultState>,
  envelope: SpendEnvelope,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  expect is_hash32(genesis32)
  expect Some(own_input) = find_input(tx.inputs, own_ref)
  expect Script(h) = own_input.output.address.payment_credential
  let current = identity.account_state(own_input.output, h)
  expect Some(witnessed) = datum
  expect witnessed == current
  let envelope_ok = and {
      envelope.ref == own_ref,
      envelope.version == current.version,
      envelope.nonce == current.nonce,
      is_uint(envelope.reserve_increase),
    }
  let reserve_delta_ok =
    when envelope.action is {
      Fund { .. } -> True
      _ -> envelope.reserve_increase == 0
    }
  let common_tx_ok = and {
      identity.only_own_script_input(tx.inputs, own_ref),
      composition.check_no_hidden_outflows(tx),
      tx.withdrawals == [],
      tx.votes == [],
    }
  expect envelope_ok && reserve_delta_ok && common_tx_ok
  when envelope.action is {
    Create -> False
    Close -> validate_close(h, current, tx)
    _ -> {
      expect [successor] =
        list.filter(
          tx.outputs,
          fn(output) { identity.pays_to_script(output.address, h) },
        )
      let next = identity.account_state(successor, h)
      expect is_uint(current.nonce + 1)
      expect next.nonce == current.nonce + 1
      let mint_ok =
        when envelope.action is {
          Allocate { .. } -> identity.no_marker_mint(tx.mint, h)
          _ -> tx.mint == assets.zero
        }
      expect mint_ok
      when envelope.action is {
        Fund { asset, q } ->
          validate_fund(h, current, next, envelope.reserve_increase, asset, q, tx)
        Configure { settings, grants, paused } ->
          validate_configure(h, current, next, settings, grants, paused, tx)
        Pay { grant, merchant, asset, q, intent } ->
          validate_pay_shell(
            h,
            own_ref,
            current,
            next,
            grant,
            merchant,
            asset,
            q,
            intent,
            tx,
          )
        Withdraw { asset, q } ->
          validate_withdraw(h, current, next, asset, q, tx)
        Sweep { asset } -> validate_sweep(h, current, next, asset, tx)
        Rotate { owners, recovery } ->
          validate_rotate(h, current, next, owners, recovery, tx)
        Start { new_owners } ->
          validate_start(h, current, next, new_owners, tx)
        Cancel -> validate_cancel(h, current, next, tx)
        Finish -> validate_finish(h, current, next, tx)
        Allocate { target_address, datum_hash, asset, q } ->
          validate_allocate(
            h,
            current,
            next,
            target_address,
            datum_hash,
            asset,
            q,
            tx,
          )
        Create -> fail @"unreachable"
        Close -> fail @"unreachable"
      }
    }
  }
}

/// First sorted owner's enterprise address (Withdraw / Close payout).
fn first_owner_address(owners: Owners) -> Address {
  expect [first, ..] = owners.keys
  identity.owner_address(first)
}

/// Insert or credit principal of `asset` by `q`, maintaining ascending sort and max 2 balances.
fn credit_principal(
  balances: List<Balance>,
  asset: AssetId,
  q: Int,
) -> List<Balance> {
  when balances is {
    [] -> [Balance { asset, principal: q, accrued: 0 }]
    [b, ..rest] ->
      when compare_asset(asset, b.asset) is {
        Less -> [Balance { asset, principal: q, accrued: 0 }, b, ..rest]
        Equal -> {
          expect is_uint(b.principal + q)
          [Balance { ..b, principal: b.principal + q }, ..rest]
        }
        Greater -> [b, ..credit_principal(rest, asset, q)]
      }
  }
}

/// Debit `principal` by `debit` and credit `accrued` by `fee_delta`.
fn apply_asset_spend(
  balances: List<Balance>,
  asset: AssetId,
  debit: Int,
  fee_delta: Int,
) -> List<Balance> {
  when balances is {
    [] -> fail @"missing asset balance"
    [b, ..rest] ->
      if b.asset == asset {
        expect b.principal >= debit
        expect is_uint(b.accrued + fee_delta)
        [
          Balance {
            ..b,
            principal: b.principal - debit,
            accrued: b.accrued + fee_delta,
          },
          ..rest
        ]
      } else {
        [b, ..apply_asset_spend(rest, asset, debit, fee_delta)]
      }
  }
}

/// Sweep full accrued fee of `asset`, returning (swept_amount, updated_balances).
fn sweep_accrued(
  balances: List<Balance>,
  asset: AssetId,
) -> (Int, List<Balance>) {
  when balances is {
    [] -> fail @"missing asset balance"
    [b, ..rest] ->
      if b.asset == asset {
        expect b.accrued > 0
        (b.accrued, [Balance { ..b, accrued: 0 }, ..rest])
      } else {
        let (swept, tail) = sweep_accrued(rest, asset)
        (swept, [b, ..tail])
      }
  }
}

/// Sum assets paid directly to `addr` across outputs with NoDatum and no ref script.
fn sum_direct_payout(outputs: List<Output>, addr: Address) -> Assets {
  list.foldl(
    outputs,
    assets.zero,
    fn(output, acc) {
      if output.address == addr && output.datum == NoDatum && output.reference_script == None {
        assets.merge(acc, output.value)
      } else {
        acc
      }
    },
  )
}

/// Output matches exact payout of `q` units of `asset` (no foreign assets).
fn payout_carries_exact(output: Output, asset: AssetId, q: Int) -> Bool {
  if asset == ada_asset {
    output.value == assets.from_lovelace(q)
  } else {
    assets.without_lovelace(output.value) == assets.from_asset(
      asset.policy,
      asset.name,
      q,
    )
  }
}

/// Lock output matches exact `q` units of `asset` plus any positive non-ADA lock creation mint.
fn allocate_carries_exact(
  output: Output,
  asset: AssetId,
  q: Int,
  mint: Assets,
) -> Bool {
  let mint_ok =
    list.all(
      assets.flatten(mint),
      fn(t) { t.1st != assets.ada_policy_id && t.3rd > 0 },
    )
  if !mint_ok {
    False
  } else if asset == ada_asset {
    output.value == assets.merge(assets.from_lovelace(q), mint)
  } else {
    assets.without_lovelace(output.value) == assets.merge(
      assets.from_asset(asset.policy, asset.name, q),
      mint,
    )
  }
}

fn find_rule(rules: List<Rule>, asset: AssetId) -> Option<Rule> {
  list.find(rules, fn(r) { r.asset == asset })
}

fn find_threshold(
  thresholds: List<AssetThreshold>,
  asset: AssetId,
) -> Option<Int> {
  when list.find(thresholds, fn(t) { t.asset == asset }) is {
    None -> None
    Some(t) -> Some(t.threshold)
  }
}

fn valid_grant_window(range: Interval, start: Int, end: Int) -> Bool {
  let lo_ok =
    when range.lower_bound.bound_type is {
      Finite(lo) -> lo >= start && lo < end
      _ -> False
    }
  let hi_ok =
    when (range.lower_bound.bound_type, range.upper_bound) is {
      (Finite(lo), IntervalBound { bound_type: Finite(hi), is_inclusive: True }) ->
        hi < end && hi >= lo && hi - lo <= 120000
      (
        Finite(lo),
        IntervalBound { bound_type: Finite(hi), is_inclusive: False },
      ) -> hi <= end && hi > lo && hi - lo <= 120000
      _ -> False
    }
  lo_ok && hi_ok
}

fn finish_delay_met(range: Interval, ready_at: Int) -> Bool {
  when range.lower_bound is {
    IntervalBound { bound_type: Finite(lo), is_inclusive: True } ->
      lo >= ready_at
    IntervalBound { bound_type: Finite(lo), is_inclusive: False } ->
      lo >= ready_at
    _ -> False
  }
}

/// Fund(1): owner threshold, non-pending, optional ADA-only reserve increase,
/// adds q to asset principal, preserves policy/counters/version.
pub fn validate_fund(
  h: PolicyId,
  current: VaultState,
  next: VaultState,
  reserve_increase: Int,
  asset: AssetId,
  q: Int,
  tx: Transaction,
) -> Bool {
  expect current.pending == None
  expect is_valid_asset(asset)
  expect is_positive_uint(q)
  expect asset == ada_asset || reserve_increase == 0
  expect is_uint(current.reserve + reserve_increase)
  let updated_balances = credit_principal(current.balances, asset, q)
  and {
    composition.threshold_signed(current.owners, tx)?,
    composition.check_no_denied(tx, h, current.settings.denied_addresses)?,
    (list.length(updated_balances) <= 2)?,
    (next == VaultState {
      ..current,
      nonce: current.nonce + 1,
      reserve: current.reserve + reserve_increase,
      balances: updated_balances,
    })?,
  }
}

/// Configure(2): owner threshold, non-pending, validates Settings and Grants,
/// keeps fee.bps immutable, increments version and nonce, preserves counters.
pub fn validate_configure(
  h: PolicyId,
  current: VaultState,
  next: VaultState,
  settings: Settings,
  grants: List<Grant>,
  paused: Bool,
  tx: Transaction,
) -> Bool {
  and {
    (current.pending == None)?,
    composition.threshold_signed(current.owners, tx)?,
    composition.check_no_denied(tx, h, current.settings.denied_addresses)?,
    composition.check_no_denied(tx, h, settings.denied_addresses)?,
    is_well_formed_settings(settings)?,
    is_well_formed_grants(grants)?,
    (settings.fee.bps == current.settings.fee.bps)?,
    is_uint(current.version + 1)?,
    (next == VaultState {
      ..current,
      version: current.version + 1,
      nonce: current.nonce + 1,
      paused: paused,
      settings: settings,
      grants: grants,
    })?,
  }
}

/// Pay(3) shell: grant + session signatures, unpaused, non-pending, finite
/// validity inside grant interval, merchant allowlist & denylist check,
/// ContractsLibrary fee_cap_logic + recipient allowlist/denylist composition,
/// exact bps fee accrual & balance conservation. Full period/counter checks
/// integrate with v2/policy in M04.
pub fn validate_pay_shell(
  h: PolicyId,
  own_ref: OutputReference,
  current: VaultState,
  next: VaultState,
  grant_id: ByteArray,
  merchant_id: ByteArray,
  asset: AssetId,
  q: Int,
  intent: ByteArray,
  tx: Transaction,
) -> Bool {
  expect current.pending == None
  expect !current.paused
  expect is_hash32(grant_id)
  expect is_hash32(merchant_id)
  expect is_valid_asset(asset)
  expect is_positive_uint(q)
  expect is_hash32(intent)
  expect Some(g) = list.find(current.grants, fn(x) { x.id == grant_id })
  expect g.active
  expect Some(m) =
    list.find(current.settings.merchants, fn(x) { x.id == merchant_id })
  expect Some(v_rule) = find_rule(current.settings.vault_rules, asset)
  expect Some(m_rule) = find_rule(m.rules, asset)
  expect Some(g_rule) = find_rule(g.rules, asset)

  let session_signed =
    when g.session_key is {
      None -> True
      Some(sk) -> list.has(tx.extra_signatories, sk)
    }

  let fee = q * current.settings.fee.bps / 10000
  let debit = q + fee
  expect is_uint(debit)

  let single_ok =
    when g_rule.single is {
      None -> True
      Some(s) -> debit <= s
    }

  let approval_ok =
    when g_rule.approval_above is {
      None -> True
      Some(th) ->
        if debit > th {
          composition.threshold_signed(current.settings.approval_owners, tx)
        } else {
          True
        }
    }

  let ext_inputs =
    list.filter(tx.inputs, fn(i) { i.output_reference != own_ref })
  let ext_addrs =
    list.unique(list.map(ext_inputs, fn(i) { i.output.address }))
  let ext_inputs_ada_only =
    list.all(
      ext_inputs,
      fn(i) { assets.without_lovelace(i.output.value) == assets.zero },
    )
  let allowed_payouts = [m.address_data, ..ext_addrs]

  expect [merchant_out] =
    list.filter(tx.outputs, fn(o) { o.address == m.address_data })
  let change_outputs =
    list.filter(
      tx.outputs,
      fn(o) {
        !identity.pays_to_script(o.address, h) && o.address != m.address_data
      },
    )
  let change_ok =
    list.all(
      change_outputs,
      fn(o) {
        and {
          list.has(ext_addrs, o.address),
          o.datum == NoDatum,
          o.reference_script == None,
          assets.without_lovelace(o.value) == assets.zero,
        }
      },
    )

  let updated_balances = apply_asset_spend(current.balances, asset, debit, fee)
  and {
    list.has(tx.extra_signatories, g.key)?,
    session_signed?,
    valid_grant_window(tx.validity_range, g.start, g.end)?,
    (m.address_data != identity.account_address(h))?,
    (!list.has(ext_addrs, m.address_data))?,
    ext_inputs_ada_only?,
    composition.settings_outputs_allowed(
      tx,
      h,
      current.settings,
      allowed_payouts,
      g_rule.max_network_fee,
    )?,
    composition.check_fee_cap(tx, v_rule.max_network_fee)?,
    composition.check_fee_cap(tx, m_rule.max_network_fee)?,
    single_ok?,
    approval_ok?,
    (merchant_out.reference_script == None)?,
    payout_carries_exact(merchant_out, asset, q)?,
    change_ok?,
    (next == VaultState {
      ..current,
      nonce: current.nonce + 1,
      balances: updated_balances,
      counters: next.counters,
    })?,
  }
}

/// Withdraw(4): owner threshold, non-pending, pays first sorted owner only.
pub fn validate_withdraw(
  h: PolicyId,
  current: VaultState,
  next: VaultState,
  asset: AssetId,
  q: Int,
  tx: Transaction,
) -> Bool {
  expect current.pending == None
  expect is_valid_asset(asset)
  expect is_positive_uint(q)
  let owner_addr = first_owner_address(current.owners)
  let updated_balances = apply_asset_spend(current.balances, asset, q, 0)
  let payout =
    list.any(
      tx.outputs,
      fn(output) {
        and {
          output.address == owner_addr,
          output.datum == NoDatum,
          output.reference_script == None,
          payout_carries_exact(output, asset, q),
        }
      },
    )
  and {
    composition.threshold_signed(current.owners, tx)?,
    composition.check_no_denied(tx, h, current.settings.denied_addresses)?,
    payout?,
    (next == VaultState {
      ..current,
      nonce: current.nonce + 1,
      balances: updated_balances,
    })?,
  }
}

/// Sweep(5): owner threshold, non-pending, sweeps full accrued fee at threshold
/// to settings.fee.destination.
pub fn validate_sweep(
  h: PolicyId,
  current: VaultState,
  next: VaultState,
  asset: AssetId,
  tx: Transaction,
) -> Bool {
  expect current.pending == None
  expect is_valid_asset(asset)
  let (swept, updated_balances) = sweep_accrued(current.balances, asset)
  let threshold_ok =
    when find_threshold(current.settings.fee.threshold_by_asset, asset) is {
      None -> True
      Some(th) -> swept >= th
    }
  let payout =
    list.any(
      tx.outputs,
      fn(output) {
        and {
          output.address == current.settings.fee.destination,
          output.datum == NoDatum,
          output.reference_script == None,
          payout_carries_exact(output, asset, swept),
        }
      },
    )
  and {
    composition.threshold_signed(current.owners, tx)?,
    composition.check_no_denied(tx, h, current.settings.denied_addresses)?,
    threshold_ok?,
    payout?,
    (next == VaultState {
      ..current,
      nonce: current.nonce + 1,
      balances: updated_balances,
    })?,
  }
}

/// Close(6): owner threshold, non-pending, burns -1 marker, no successor,
/// pays principal + reserve to first sorted owner and settles accrued fees
/// to settings.fee.destination.
pub fn validate_close(h: PolicyId, current: VaultState, tx: Transaction) -> Bool {
  expect current.pending == None
  let owner_addr = first_owner_address(current.owners)
  let fee_dest = current.settings.fee.destination
  let owner_paid = sum_direct_payout(tx.outputs, owner_addr)
  let fee_paid = sum_direct_payout(tx.outputs, fee_dest)

  let payouts_ok =
    if owner_addr == fee_dest {
      let expected =
        list.foldl(
          current.balances,
          assets.from_lovelace(current.reserve),
          fn(b, acc) {
            assets.add(
              acc,
              b.asset.policy,
              b.asset.name,
              b.principal + b.accrued,
            )
          },
        )
      assets.match(owner_paid, expected, >=)
    } else {
      let expected_owner =
        list.foldl(
          current.balances,
          assets.from_lovelace(current.reserve),
          fn(b, acc) {
            assets.add(acc, b.asset.policy, b.asset.name, b.principal)
          },
        )
      let expected_fee =
        list.foldl(
          current.balances,
          assets.zero,
          fn(b, acc) { assets.add(acc, b.asset.policy, b.asset.name, b.accrued) },
        )
      assets.match(owner_paid, expected_owner, >=) && assets.match(
        fee_paid,
        expected_fee,
        >=,
      )
    }

  and {
    composition.threshold_signed(current.owners, tx)?,
    identity.mints_exactly(tx.mint, h, -1)?,
    list.all(tx.outputs, fn(o) { !identity.pays_to_script(o.address, h) })?,
    composition.check_no_denied(tx, h, current.settings.denied_addresses)?,
    payouts_ok?,
  }
}

/// Rotate(7): current owners + incoming owners consent (+ existing recovery
/// consent if replacing recovery), increments version and nonce, preserves counters.
pub fn validate_rotate(
  h: PolicyId,
  current: VaultState,
  next: VaultState,
  owners: Owners,
  recovery: Option<Recovery>,
  tx: Transaction,
) -> Bool {
  let recovery_consent_ok =
    if recovery == current.recovery {
      True
    } else {
      when current.recovery is {
        None -> True
        Some(existing) -> composition.threshold_signed(existing.owners, tx)
      }
    }
  and {
    (current.pending == None)?,
    is_well_formed_owners(owners)?,
    is_well_formed_recovery_opt(recovery)?,
    composition.threshold_signed(current.owners, tx)?,
    composition.threshold_signed(owners, tx)?,
    recovery_consent_ok?,
    composition.check_no_denied(tx, h, current.settings.denied_addresses)?,
    is_uint(current.version + 1)?,
    (next == VaultState {
      ..current,
      version: current.version + 1,
      nonce: current.nonce + 1,
      owners: owners,
      recovery: recovery,
    })?,
  }
}

/// Start(8): recovery threshold + incoming owners threshold, records Pending
/// startMs from finite validity upper bound, freezes vault until Cancel or Finish.
pub fn validate_start(
  h: PolicyId,
  current: VaultState,
  next: VaultState,
  new_owners: Owners,
  tx: Transaction,
) -> Bool {
  expect current.pending == None
  expect Some(rec) = current.recovery
  expect Finite(upper) = tx.validity_range.upper_bound.bound_type
  expect is_uint(upper)
  and {
    is_well_formed_owners(new_owners)?,
    composition.threshold_signed(rec.owners, tx)?,
    composition.threshold_signed(new_owners, tx)?,
    composition.check_no_denied(tx, h, current.settings.denied_addresses)?,
    (next == VaultState {
      ..current,
      nonce: current.nonce + 1,
      pending: Some(Pending { new_owners, start_ms: upper }),
    })?,
  }
}

/// Cancel(9): current owners threshold cancels pending recovery.
pub fn validate_cancel(
  h: PolicyId,
  current: VaultState,
  next: VaultState,
  tx: Transaction,
) -> Bool {
  expect Some(_) = current.pending
  and {
    composition.threshold_signed(current.owners, tx)?,
    composition.check_no_denied(tx, h, current.settings.denied_addresses)?,
    (next == VaultState {
      ..current,
      nonce: current.nonce + 1,
      pending: None,
    })?,
  }
}

/// Finish(10): after recovery delay, initiating recovery threshold + new owners
/// threshold replace owners, suspend grants, clear pending, bump version and nonce.
pub fn validate_finish(
  h: PolicyId,
  current: VaultState,
  next: VaultState,
  tx: Transaction,
) -> Bool {
  expect Some(p) = current.pending
  expect Some(rec) = current.recovery
  let ready_at = p.start_ms + rec.delay_ms
  let suspended_grants =
    list.map(current.grants, fn(g) { Grant { ..g, active: False } })
  and {
    is_uint(ready_at)?,
    finish_delay_met(tx.validity_range, ready_at)?,
    composition.threshold_signed(rec.owners, tx)?,
    composition.threshold_signed(p.new_owners, tx)?,
    composition.check_no_denied(tx, h, current.settings.denied_addresses)?,
    is_uint(current.version + 1)?,
    (next == VaultState {
      ..current,
      version: current.version + 1,
      nonce: current.nonce + 1,
      owners: p.new_owners,
      grants: suspended_grants,
      pending: None,
    })?,
  }
}

/// Allocate(11): owner threshold, non-pending, binds target_address, datum_hash,
/// and exact asset allocation q; admits optional authorized lock/pool creation mint.
pub fn validate_allocate(
  h: PolicyId,
  current: VaultState,
  next: VaultState,
  target_address: Address,
  datum_hash: ByteArray,
  asset: AssetId,
  q: Int,
  tx: Transaction,
) -> Bool {
  expect current.pending == None
  expect is_valid_address(target_address)
  expect is_hash32(datum_hash)
  expect is_valid_asset(asset)
  expect is_positive_uint(q)
  let updated_balances = apply_asset_spend(current.balances, asset, q, 0)
  let lock_output_ok =
    list.any(
      tx.outputs,
      fn(output) {
        let datum_ok =
          when output.datum is {
            DatumHash(dh) -> dh == datum_hash
            InlineDatum(raw) -> blake2b_256(cbor.serialise(raw)) == datum_hash
            NoDatum -> False
          }
        and {
          output.address == target_address,
          output.reference_script == None,
          datum_ok,
          allocate_carries_exact(output, asset, q, tx.mint),
        }
      },
    )
  and {
    composition.threshold_signed(current.owners, tx)?,
    composition.check_no_denied(tx, h, current.settings.denied_addresses)?,
    (target_address != identity.account_address(h))?,
    lock_output_ok?,
    (next == VaultState {
      ..current,
      nonce: current.nonce + 1,
      balances: updated_balances,
    })?,
  }
}
