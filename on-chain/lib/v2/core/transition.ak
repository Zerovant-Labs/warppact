//// WarpPact Protocol V2 spend transitions wired to v2/policy/{eval,time}.
////
//// Canonical specification: planning/v2/04-FINANCIAL-PROTOCOL.md and
//// planning/v2/05-POLICY-SYSTEM.md. Composes identity/value authenticity,
//// ContractsLibrary allowlist/denylist/fee-cap/asset-movement/hidden-outflow
//// guards, and v2/policy/{eval,time} policy, period, cap, configure, and
//// counter validation.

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
use v2/core/policy_bridge
use v2/core/types.{
  Allocate, AssetId, AssetThreshold, Balance, Cancel, Close, Configure, Create,
  Finish, Fund, Grant, Owners, Pay, Pending, Recovery, Rotate, Settings,
  SpendEnvelope, Start, Sweep, VaultState, Withdraw, ada_asset, compare_asset,
  is_hash32, is_positive_uint, is_uint, is_valid_address, is_valid_asset,
  is_well_formed_grants, is_well_formed_owners, is_well_formed_recovery_opt,
  is_well_formed_settings,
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
  expect Some(current) = datum
  expect identity.check_account_output(own_input.output, h, current)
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
    Close ->
      composition.check_no_denied(tx, h, current.settings.denied_addresses) && validate_close(
        h,
        current,
        tx,
      )
    _ -> {
      expect [successor] =
        list.filter(
          tx.outputs,
          fn(output) { identity.pays_to_script(output.address, h) },
        )
      expect is_uint(current.nonce + 1)
      let mint_ok =
        when envelope.action is {
          Allocate { .. } -> identity.no_marker_mint(tx.mint, h)
          _ -> tx.mint == assets.zero
        }
      expect mint_ok
      let expected_opt =
        when envelope.action is {
          Pay { grant, merchant, asset, q, intent } ->
            derive_pay_next(
              h,
              own_ref,
              current,
              grant,
              merchant,
              asset,
              q,
              intent,
              tx,
            )
          _ ->
            if !composition.check_no_denied(
              tx,
              h,
              current.settings.denied_addresses,
            ) {
              None
            } else {
              when envelope.action is {
                Start { new_owners } ->
                  derive_start_next(current, new_owners, tx)
                Finish -> derive_finish_next(current, tx)
                _ ->
                  if !composition.threshold_signed(current.owners, tx) {
                    None
                  } else {
                    when envelope.action is {
                      Fund { asset, q } ->
                        derive_fund_next(
                          h,
                          current,
                          envelope.reserve_increase,
                          asset,
                          q,
                        )
                      Configure { settings, grants, paused } ->
                        derive_configure_next(
                          h,
                          current,
                          settings,
                          grants,
                          paused,
                          tx,
                        )
                      Withdraw { asset, q } ->
                        derive_withdraw_next(current, asset, q, tx)
                      Sweep { asset } -> derive_sweep_next(current, asset, tx)
                      Rotate { owners, recovery } ->
                        derive_rotate_next(current, owners, recovery, tx)
                      Cancel -> derive_cancel_next(current)
                      Allocate { target_address, datum_hash, asset, q } ->
                        derive_allocate_next(
                          h,
                          current,
                          target_address,
                          datum_hash,
                          asset,
                          q,
                          tx,
                        )
                      _ -> None
                    }
                  }
              }
            }
        }
      when expected_opt is {
        None -> False
        Some(expected) -> identity.check_successor_output(successor, h, expected)
      }
    }
  }
}

fn bound_lower(b: IntervalBound) -> Option<Int> {
  when b.bound_type is {
    Finite(lo) ->
      Some(
        if b.is_inclusive {
          lo
        } else {
          lo + 1
        },
      )
    _ -> None
  }
}

fn bound_upper(b: IntervalBound) -> Option<Int> {
  when b.bound_type is {
    Finite(hi) ->
      Some(
        if b.is_inclusive {
          hi + 1
        } else {
          hi
        },
      )
    _ -> None
  }
}

fn extract_pay_interval(range: Interval) -> Option<(Int, Int)> {
  when (bound_lower(range.lower_bound), bound_upper(range.upper_bound)) is {
    (Some(lo), Some(hi)) -> Some((lo, hi))
    _ -> None
  }
}

fn first_owner_address(owners: Owners) -> Address {
  expect [first, ..] = owners.keys
  identity.owner_address(first)
}

fn credit_principal(
  balances: List<Balance>,
  asset: AssetId,
  q: Int,
) -> Option<List<Balance>> {
  when balances is {
    [] -> Some([Balance { asset, principal: q, accrued: 0 }])
    [b, ..rest] ->
      when compare_asset(asset, b.asset) is {
        Less -> Some([Balance { asset, principal: q, accrued: 0 }, b, ..rest])
        Equal -> {
          let next_p = b.principal + q
          if is_uint(next_p) {
            Some([Balance { ..b, principal: next_p }, ..rest])
          } else {
            None
          }
        }
        Greater ->
          when credit_principal(rest, asset, q) is {
            None -> None
            Some(tail) -> Some([b, ..tail])
          }
      }
  }
}

fn apply_asset_spend(
  balances: List<Balance>,
  asset: AssetId,
  debit: Int,
  fee_delta: Int,
) -> Option<List<Balance>> {
  when balances is {
    [] -> None
    [b, ..rest] ->
      if b.asset == asset {
        let next_a = b.accrued + fee_delta
        if b.principal >= debit && is_uint(next_a) {
          Some(
            [
              Balance {
                ..b,
                principal: b.principal - debit,
                accrued: next_a,
              },
              ..rest
            ],
          )
        } else {
          None
        }
      } else {
        when apply_asset_spend(rest, asset, debit, fee_delta) is {
          None -> None
          Some(tail) -> Some([b, ..tail])
        }
      }
  }
}

fn sweep_accrued(
  balances: List<Balance>,
  asset: AssetId,
) -> Option<(Int, List<Balance>)> {
  when balances is {
    [] -> None
    [b, ..rest] ->
      if b.asset == asset {
        if b.accrued > 0 {
          Some((b.accrued, [Balance { ..b, accrued: 0 }, ..rest]))
        } else {
          None
        }
      } else {
        when sweep_accrued(rest, asset) is {
          None -> None
          Some((swept, tail)) -> Some((swept, [b, ..tail]))
        }
      }
  }
}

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

fn find_threshold(
  thresholds: List<AssetThreshold>,
  asset: AssetId,
) -> Option<Int> {
  when list.find(thresholds, fn(t) { t.asset == asset }) is {
    None -> None
    Some(t) -> Some(t.threshold)
  }
}

fn derive_fund_next(
  h: PolicyId,
  current: VaultState,
  reserve_increase: Int,
  asset: AssetId,
  q: Int,
) -> Option<VaultState> {
  let next_reserve = current.reserve + reserve_increase
  if current.pending != None || !is_valid_asset(asset) || asset.policy == h || !is_positive_uint(
    q,
  ) || !(asset == ada_asset || reserve_increase == 0) || !is_uint(next_reserve) {
    None
  } else {
    when credit_principal(current.balances, asset, q) is {
      None -> None
      Some(updated_balances) ->
        if list.length(updated_balances) <= 2 {
          Some(
            VaultState {
              ..current,
              nonce: current.nonce + 1,
              reserve: next_reserve,
              balances: updated_balances,
            },
          )
        } else {
          None
        }
    }
  }
}

fn derive_configure_next(
  h: PolicyId,
  current: VaultState,
  settings: Settings,
  grants: List<Grant>,
  paused: Bool,
  tx: Transaction,
) -> Option<VaultState> {
  if current.pending == None && is_uint(current.version + 1) && composition.check_no_denied(
    tx,
    h,
    settings.denied_addresses,
  ) && is_well_formed_settings(settings) && is_well_formed_grants(grants) && policy_bridge.validate_configure(
    current,
    settings,
    grants,
  ) {
    Some(
      VaultState {
        ..current,
        version: current.version + 1,
        nonce: current.nonce + 1,
        paused: paused,
        settings: settings,
        grants: grants,
      },
    )
  } else {
    None
  }
}

fn derive_pay_next(
  h: PolicyId,
  own_ref: OutputReference,
  current: VaultState,
  grant_id: ByteArray,
  merchant_id: ByteArray,
  asset: AssetId,
  q: Int,
  intent: ByteArray,
  tx: Transaction,
) -> Option<VaultState> {
  if !is_hash32(grant_id) || !is_hash32(merchant_id) || !is_valid_asset(asset) || !is_positive_uint(
    q,
  ) || !is_hash32(intent) {
    None
  } else {
    when extract_pay_interval(tx.validity_range) is {
      None -> None
      Some((lower, upper)) ->
        when
          policy_bridge.validate_pay_policy(
            h,
            current,
            grant_id,
            merchant_id,
            asset,
            q,
            lower,
            upper,
            tx.extra_signatories,
          )
        is {
          None -> None
          Some((fee, debit, max_net, max_att, updated_counters)) ->
            when apply_asset_spend(current.balances, asset, debit, fee) is {
              None -> None
              Some(updated_balances) -> {
                expect Some(m) =
                  list.find(
                    current.settings.merchants,
                    fn(x) { x.id == merchant_id },
                  )
                let ext_inputs =
                  list.filter(
                    tx.inputs,
                    fn(i) { i.output_reference != own_ref },
                  )
                let ext_addrs =
                  list.unique(
                    list.map(ext_inputs, fn(i) { i.output.address }),
                  )
                let ext_inputs_ada_only =
                  list.all(
                    ext_inputs,
                    fn(i) { assets.without_lovelace(i.output.value) == assets.zero },
                  )
                let allowed_payouts = [m.address_data, ..ext_addrs]
                expect [merchant_out] =
                  list.filter(
                    tx.outputs,
                    fn(o) { o.address == m.address_data },
                  )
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
                let attachment_ok =
                  if asset == ada_asset {
                    True
                  } else {
                    assets.lovelace_of(merchant_out.value) <= max_att
                  }
                let allowed_assets =
                  if asset == ada_asset {
                    []
                  } else {
                    [Pair(asset.policy, [asset.name])]
                  }
                if and {
                  m.address_data != identity.account_address(h),
                  !list.has(ext_addrs, m.address_data),
                  ext_inputs_ada_only,
                  composition.settings_outputs_allowed(
                    tx,
                    h,
                    current.settings,
                    allowed_payouts,
                    max_net,
                  ),
                  composition.check_allowed_assets_moved(
                    tx,
                    h,
                    allowed_assets,
                  ),
                  merchant_out.reference_script == None,
                  payout_carries_exact(merchant_out, asset, q),
                  attachment_ok,
                  change_ok,
                } {
                  Some(
                    VaultState {
                      ..current,
                      nonce: current.nonce + 1,
                      balances: updated_balances,
                      counters: updated_counters,
                    },
                  )
                } else {
                  None
                }
              }
            }
        }
    }
  }
}

fn derive_withdraw_next(
  current: VaultState,
  asset: AssetId,
  q: Int,
  tx: Transaction,
) -> Option<VaultState> {
  if current.pending != None || !is_valid_asset(asset) || !is_positive_uint(q) {
    None
  } else {
    when apply_asset_spend(current.balances, asset, q, 0) is {
      None -> None
      Some(updated_balances) -> {
        let owner_addr = first_owner_address(current.owners)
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
        if payout {
          Some(
            VaultState {
              ..current,
              nonce: current.nonce + 1,
              balances: updated_balances,
            },
          )
        } else {
          None
        }
      }
    }
  }
}

fn derive_sweep_next(
  current: VaultState,
  asset: AssetId,
  tx: Transaction,
) -> Option<VaultState> {
  if current.pending != None || !is_valid_asset(asset) {
    None
  } else {
    when sweep_accrued(current.balances, asset) is {
      None -> None
      Some((swept, updated_balances)) -> {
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
        if threshold_ok && payout {
          Some(
            VaultState {
              ..current,
              nonce: current.nonce + 1,
              balances: updated_balances,
            },
          )
        } else {
          None
        }
      }
    }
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
    payouts_ok?,
  }
}

fn derive_rotate_next(
  current: VaultState,
  owners: Owners,
  recovery: Option<Recovery>,
  tx: Transaction,
) -> Option<VaultState> {
  let recovery_consent_ok =
    if recovery == current.recovery {
      True
    } else {
      when current.recovery is {
        None -> True
        Some(existing) -> composition.threshold_signed(existing.owners, tx)
      }
    }
  if and {
    current.pending == None,
    is_well_formed_owners(owners),
    is_well_formed_recovery_opt(recovery),
    composition.threshold_signed(owners, tx),
    recovery_consent_ok,
    is_uint(current.version + 1),
  } {
    Some(
      VaultState {
        ..current,
        version: current.version + 1,
        nonce: current.nonce + 1,
        owners: owners,
        recovery: recovery,
      },
    )
  } else {
    None
  }
}

fn derive_start_next(
  current: VaultState,
  new_owners: Owners,
  tx: Transaction,
) -> Option<VaultState> {
  when
    (current.pending, current.recovery, bound_upper(tx.validity_range.upper_bound))
  is {
    (None, Some(rec), Some(upper)) ->
      if and {
        is_uint(upper),
        is_uint(current.version + 1),
        is_well_formed_owners(new_owners),
        composition.threshold_signed(rec.owners, tx),
        composition.threshold_signed(new_owners, tx),
      } {
        Some(
          VaultState {
            ..current,
            version: current.version + 1,
            nonce: current.nonce + 1,
            paused: True,
            pending: Some(Pending { new_owners, start_ms: upper }),
          },
        )
      } else {
        None
      }
    _ -> None
  }
}

fn derive_cancel_next(current: VaultState) -> Option<VaultState> {
  when current.pending is {
    None -> None
    Some(_) ->
      if is_uint(current.version + 1) {
        Some(
          VaultState {
            ..current,
            version: current.version + 1,
            nonce: current.nonce + 1,
            paused: False,
            pending: None,
          },
        )
      } else {
        None
      }
  }
}

fn derive_finish_next(current: VaultState, tx: Transaction) -> Option<VaultState> {
  when
    (current.pending, current.recovery, bound_lower(tx.validity_range.lower_bound))
  is {
    (Some(p), Some(rec), Some(lo)) -> {
      let ready_at = p.start_ms + rec.delay_ms
      if and {
        is_uint(ready_at),
        lo >= ready_at,
        is_uint(current.version + 1),
        composition.threshold_signed(rec.owners, tx),
        composition.threshold_signed(p.new_owners, tx),
      } {
        let suspended_grants =
          list.map(current.grants, fn(g) { Grant { ..g, active: False } })
        Some(
          VaultState {
            ..current,
            version: current.version + 1,
            nonce: current.nonce + 1,
            owners: p.new_owners,
            paused: False,
            grants: suspended_grants,
            pending: None,
          },
        )
      } else {
        None
      }
    }
    _ -> None
  }
}

fn derive_allocate_next(
  h: PolicyId,
  current: VaultState,
  target_address: Address,
  datum_hash: ByteArray,
  asset: AssetId,
  q: Int,
  tx: Transaction,
) -> Option<VaultState> {
  if current.pending != None || !is_valid_address(target_address) || !is_hash32(
    datum_hash,
  ) || !is_valid_asset(asset) || !is_positive_uint(q) {
    None
  } else {
    when apply_asset_spend(current.balances, asset, q, 0) is {
      None -> None
      Some(updated_balances) -> {
        let lock_output_ok =
          list.any(
            tx.outputs,
            fn(output) {
              let datum_ok =
                when output.datum is {
                  DatumHash(dh) -> dh == datum_hash
                  InlineDatum(raw) ->
                    blake2b_256(cbor.serialise(raw)) == datum_hash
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
        if target_address != identity.account_address(h) && lock_output_ok {
          Some(
            VaultState {
              ..current,
              nonce: current.nonce + 1,
              balances: updated_balances,
            },
          )
        } else {
          None
        }
      }
    }
  }
}
