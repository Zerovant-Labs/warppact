//// WarpPact Protocol V2 multisig/DAO governance and delayed recovery validator (Plutus V3).
////
//// Specification: planning/v2/04-FINANCIAL-PROTOCOL.md, 05-POLICY-SYSTEM.md,
//// 08-SECURITY-INVARIANTS.md, blueprint/v2/registry.json (C-V2-13, C-BIZ-07, C-INV-13).
////
//// Enforces:
////   - M-of-N owner and DAO approval_owners governance with distinct deduplicated signers
////   - Canonical Blake2b-256 proposal digest over [genesis32, ref, version, nonce, action, expiry]
////   - Bounded proposal expiry enforcement against transaction validity upper bound
////   - Rotation and Configure/Finish version bumps invalidating stale pending proposals
////   - Delayed owner recovery lifecycle (Start, Cancel, Finish) with vault freeze while pending
////   - ContractsLibrary v0.2.0 composition (vault_nft, checks, mint, recipient & outflow guards)

use aiken/builtin
use aiken/cbor
use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{VerificationKeyHash, blake2b_256}
use aiken/interval.{Finite, Interval, IntervalBound}
use aiken/primitive/bytearray
use cardano/address.{Address, Script, VerificationKey as KeyCredential}
use cardano/assets.{Assets, PolicyId, from_asset, from_lovelace}
use cardano/certificate.{RegisterCredential}
use cardano/script_context.{Publishing, ScriptContext, Withdrawing}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, NoDatum, Output, OutputReference, Spend,
  Transaction, find_input, placeholder,
}
use contracts_library/smart_wallet/checks as wallet_checks
use v2/core/composition
use v2/core/identity
use v2/core/types.{
  Action, Allocate, AssetId, AssetThreshold, Balance, Cancel, Close, Configure,
  Create, Fee, Finish, Fund, Grant, Merchant, Owners, Pay, Pending, Recovery,
  Rotate, Rule, Settings, Start, Sweep, VaultState, Withdraw, ada_asset,
  compare_asset, is_hash28, is_hash32, is_positive_uint, is_uint,
  is_valid_address, is_valid_asset, is_well_formed_grants,
  is_well_formed_owners, is_well_formed_recovery_opt, is_well_formed_settings,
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

/// True when `xs` contains no duplicate bytearrays.
pub fn no_duplicate_keys(xs: List<ByteArray>) -> Bool {
  when xs is {
    [] -> True
    [x, ..rest] -> !list.has(rest, x) && no_duplicate_keys(rest)
  }
}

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
  let items: List<Data> =
    [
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

/// Distinct M-of-N owner threshold verification:
/// - `owners` is well-formed (1..5 unique sorted 28-byte keys)
/// - `signers` is strictly unique sorted and within 1..5
/// - `tx.extra_signatories` contains no duplicate keys
/// - `len(signers) >= owners.threshold`
/// - every key in `signers` belongs to `owners.keys` and `extra_signatories`
/// - ContractsLibrary `members_signed` passes
pub fn distinct_threshold_signed(
  owners: Owners,
  signers: List<VerificationKeyHash>,
  extra_signatories: List<VerificationKeyHash>,
) -> Bool {
  let count = list.length(signers)
  and {
    is_well_formed_owners(owners),
    count >= 1,
    count <= 5,
    is_unique_sorted_keys(signers),
    no_duplicate_keys(extra_signatories),
    count >= owners.threshold,
    list.all(
      signers,
      fn(s) { list.has(owners.keys, s) && list.has(extra_signatories, s) },
    ),
    wallet_checks.members_signed(owners.keys, owners.threshold, extra_signatories),
  }
}

/// Distinct M-of-N verification against `extra_signatories` (for cosigning quorums).
pub fn distinct_members_signed(
  owners: Owners,
  extra_signatories: List<VerificationKeyHash>,
) -> Bool {
  and {
    is_well_formed_owners(owners),
    no_duplicate_keys(extra_signatories),
    wallet_checks.members_signed(owners.keys, owners.threshold, extra_signatories),
  }
}

/// Bounded finite transaction validity window strictly before proposal `expiry`:
/// requires 0 <= lo, non-empty [lo, hi) or [lo, hi], and upper <= expiry (exclusive)
/// or upper < expiry (inclusive).
pub fn valid_proposal_window(range: Interval, expiry: Int) -> Bool {
  let lo_ok =
    when range.lower_bound.bound_type is {
      Finite(lo) -> is_uint(lo)
      _ -> False
    }
  let hi_ok =
    when (range.lower_bound.bound_type, range.upper_bound) is {
      (
        Finite(lo),
        IntervalBound { bound_type: Finite(hi), is_inclusive: True },
      ) -> is_uint(hi) && hi >= lo && hi < expiry
      (
        Finite(lo),
        IntervalBound { bound_type: Finite(hi), is_inclusive: False },
      ) -> is_uint(hi) && hi > lo && hi <= expiry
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

fn params_valid(
  genesis32: ByteArray,
  seed: OutputReference,
  initial_owners_hash32: ByteArray,
) -> Bool {
  and {
    is_hash32(genesis32),
    is_hash32(seed.transaction_id),
    is_uint(seed.output_index),
    is_hash32(initial_owners_hash32),
  }
}

fn first_owner_address(owners: Owners) -> Address {
  expect [first, ..] = owners.keys
  identity.owner_address(first)
}

fn credit_principal_opt(
  balances: List<Balance>,
  asset: AssetId,
  q: Int,
) -> Option<List<Balance>> {
  when balances is {
    [] -> Some([Balance { asset, principal: q, accrued: 0 }])
    [b, ..rest] ->
      when compare_asset(asset, b.asset) is {
        Less -> Some([Balance { asset, principal: q, accrued: 0 }, b, ..rest])
        Equal ->
          if is_uint(b.principal + q) {
            Some([Balance { ..b, principal: b.principal + q }, ..rest])
          } else {
            None
          }
        Greater ->
          when credit_principal_opt(rest, asset, q) is {
            None -> None
            Some(tail) -> Some([b, ..tail])
          }
      }
  }
}

fn apply_asset_spend_opt(
  balances: List<Balance>,
  asset: AssetId,
  debit: Int,
  fee_delta: Int,
) -> Option<List<Balance>> {
  when balances is {
    [] -> None
    [b, ..rest] ->
      if b.asset == asset {
        if b.principal >= debit && is_uint(b.accrued + fee_delta) {
          Some(
            [
              Balance {
                ..b,
                principal: b.principal - debit,
                accrued: b.accrued + fee_delta,
              },
              ..rest
            ],
          )
        } else {
          None
        }
      } else {
        when apply_asset_spend_opt(rest, asset, debit, fee_delta) is {
          None -> None
          Some(tail) -> Some([b, ..tail])
        }
      }
  }
}

fn sweep_accrued_opt(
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
        when sweep_accrued_opt(rest, asset) is {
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
    output.value == from_lovelace(q)
  } else {
    assets.without_lovelace(output.value) == from_asset(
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
    output.value == assets.merge(from_lovelace(q), mint)
  } else {
    assets.without_lovelace(output.value) == assets.merge(
      from_asset(asset.policy, asset.name, q),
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

fn expected_delegate_signers(
  key: VerificationKeyHash,
  session_key: Option<VerificationKeyHash>,
) -> List<VerificationKeyHash> {
  when session_key is {
    None -> [key]
    Some(sk) ->
      when bytearray.compare(key, sk) is {
        Equal -> [key]
        Less -> [key, sk]
        Greater -> [sk, key]
      }
  }
}

fn single_cap_ok(rule: Rule, debit: Int) -> Bool {
  when rule.single is {
    None -> True
    Some(s) -> debit <= s
  }
}

fn requires_dao_approval(rule: Rule, debit: Int) -> Bool {
  when rule.approval_above is {
    None -> False
    Some(th) -> debit > th
  }
}

fn validate_mint_close(own_policy: PolicyId, tx: Transaction) -> Bool {
  let library_burn = composition.verify_marker_burn(own_policy, tx)
  when
    list.filter(
      tx.inputs,
      fn(input) { identity.pays_to_script(input.output.address, own_policy) },
    )
  is {
    [account_input] -> {
      let current = identity.account_state(account_input.output, own_policy)
      when pairs.get_first(tx.redeemers, Spend(account_input.output_reference)) is {
        Some(raw_redeemer) -> {
          expect env: GovernanceEnvelope = raw_redeemer
          and {
            library_burn?,
            identity.mints_exactly(tx.mint, own_policy, -1)?,
            distinct_threshold_signed(
              current.owners,
              env.signers,
              tx.extra_signatories,
            )?,
            (env.action == Close)?,
            list.all(
              tx.outputs,
              fn(output) { !identity.pays_to_script(output.address, own_policy) },
            )?,
          }
        }
        None -> False
      }
    }
    _ -> False
  }
}

fn validate_fund(
  h: PolicyId,
  current: VaultState,
  next: VaultState,
  signers: List<VerificationKeyHash>,
  reserve_increase: Int,
  asset: AssetId,
  q: Int,
  tx: Transaction,
) -> Bool {
  if !(current.pending == None && is_valid_asset(asset) && is_positive_uint(q) && (asset == ada_asset || reserve_increase == 0) && is_uint(
    current.reserve + reserve_increase,
  )) {
    False
  } else {
    when credit_principal_opt(current.balances, asset, q) is {
      None -> False
      Some(updated_balances) ->
        and {
          distinct_threshold_signed(
            current.owners,
            signers,
            tx.extra_signatories,
          )?,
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
  }
}

fn validate_configure(
  h: PolicyId,
  current: VaultState,
  next: VaultState,
  signers: List<VerificationKeyHash>,
  settings: Settings,
  grants: List<Grant>,
  paused: Bool,
  tx: Transaction,
) -> Bool {
  and {
    (current.pending == None)?,
    distinct_threshold_signed(current.owners, signers, tx.extra_signatories)?,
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

fn validate_pay(
  h: PolicyId,
  own_ref: OutputReference,
  current: VaultState,
  next: VaultState,
  signers: List<VerificationKeyHash>,
  grant_id: ByteArray,
  merchant_id: ByteArray,
  asset: AssetId,
  q: Int,
  intent: ByteArray,
  tx: Transaction,
) -> Bool {
  let prereq_ok = and {
      current.pending == None,
      !current.paused,
      is_hash32(grant_id),
      is_hash32(merchant_id),
      is_valid_asset(asset),
      is_positive_uint(q),
      is_hash32(intent),
    }
  if !prereq_ok {
    False
  } else {
    when
      (
        list.find(current.grants, fn(x) { x.id == grant_id }),
        list.find(current.settings.merchants, fn(x) { x.id == merchant_id }),
      )
    is {
      (Some(g), Some(m)) ->
        if !g.active {
          False
        } else {
          when
          (
            find_rule(current.settings.vault_rules, asset),
            find_rule(m.rules, asset),
            find_rule(g.rules, asset),
          )
        is {
          (Some(v_rule), Some(m_rule), Some(g_rule)) -> {
            let fee = q * current.settings.fee.bps / 10000
            let debit = q + fee
            if !is_uint(debit) {
              False
            } else {
              let session_signed =
                when g.session_key is {
                  None -> True
                  Some(sk) -> list.has(tx.extra_signatories, sk)
                }
              let single_ok = and {
                  single_cap_ok(v_rule, debit),
                  single_cap_ok(m_rule, debit),
                  single_cap_ok(g_rule, debit),
                }
              let needs_dao = or {
                  requires_dao_approval(v_rule, debit),
                  requires_dao_approval(m_rule, debit),
                  requires_dao_approval(g_rule, debit),
                }
              let signer_ok =
                if needs_dao {
                  distinct_threshold_signed(
                    current.settings.approval_owners,
                    signers,
                    tx.extra_signatories,
                  )
                } else {
                  signers == expected_delegate_signers(g.key, g.session_key)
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

              when
                (
                  list.filter(tx.outputs, fn(o) { o.address == m.address_data }),
                  apply_asset_spend_opt(current.balances, asset, debit, fee),
                )
              is {
                ([merchant_out], Some(updated_balances)) -> {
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
                    signer_ok?,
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
                _ -> False
              }
            }
          }
          _ -> False
        }
        }
      _ -> False
    }
  }
}

fn validate_withdraw(
  h: PolicyId,
  current: VaultState,
  next: VaultState,
  signers: List<VerificationKeyHash>,
  asset: AssetId,
  q: Int,
  tx: Transaction,
) -> Bool {
  if !(current.pending == None && is_valid_asset(asset) && is_positive_uint(q)) {
    False
  } else {
    when apply_asset_spend_opt(current.balances, asset, q, 0) is {
      None -> False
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
        and {
          distinct_threshold_signed(
            current.owners,
            signers,
            tx.extra_signatories,
          )?,
          composition.check_no_denied(tx, h, current.settings.denied_addresses)?,
          payout?,
          (next == VaultState {
            ..current,
            nonce: current.nonce + 1,
            balances: updated_balances,
          })?,
        }
      }
    }
  }
}

fn validate_sweep(
  h: PolicyId,
  current: VaultState,
  next: VaultState,
  signers: List<VerificationKeyHash>,
  asset: AssetId,
  tx: Transaction,
) -> Bool {
  if !(current.pending == None && is_valid_asset(asset)) {
    False
  } else {
    when sweep_accrued_opt(current.balances, asset) is {
      None -> False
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
        and {
          distinct_threshold_signed(
            current.owners,
            signers,
            tx.extra_signatories,
          )?,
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
    }
  }
}

fn validate_close(
  h: PolicyId,
  current: VaultState,
  signers: List<VerificationKeyHash>,
  tx: Transaction,
) -> Bool {
  if current.pending != None {
    False
  } else {
    let owner_addr = first_owner_address(current.owners)
    let fee_dest = current.settings.fee.destination
    let owner_paid = sum_direct_payout(tx.outputs, owner_addr)
    let fee_paid = sum_direct_payout(tx.outputs, fee_dest)

    let payouts_ok =
      if owner_addr == fee_dest {
        let expected =
          list.foldl(
            current.balances,
            from_lovelace(current.reserve),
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
            from_lovelace(current.reserve),
            fn(b, acc) {
              assets.add(acc, b.asset.policy, b.asset.name, b.principal)
            },
          )
        let expected_fee =
          list.foldl(
            current.balances,
            assets.zero,
            fn(b, acc) {
              assets.add(acc, b.asset.policy, b.asset.name, b.accrued)
            },
          )
        assets.match(owner_paid, expected_owner, >=) && assets.match(
          fee_paid,
          expected_fee,
          >=,
        )
      }

    and {
      distinct_threshold_signed(current.owners, signers, tx.extra_signatories)?,
      identity.mints_exactly(tx.mint, h, -1)?,
      list.all(tx.outputs, fn(o) { !identity.pays_to_script(o.address, h) })?,
      composition.check_no_denied(tx, h, current.settings.denied_addresses)?,
      payouts_ok?,
    }
  }
}

fn validate_rotate(
  h: PolicyId,
  current: VaultState,
  next: VaultState,
  signers: List<VerificationKeyHash>,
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
        Some(existing) ->
          distinct_members_signed(existing.owners, tx.extra_signatories)
      }
    }
  and {
    (current.pending == None)?,
    is_well_formed_owners(owners)?,
    is_well_formed_recovery_opt(recovery)?,
    distinct_threshold_signed(current.owners, signers, tx.extra_signatories)?,
    distinct_members_signed(owners, tx.extra_signatories)?,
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

fn validate_start(
  h: PolicyId,
  current: VaultState,
  next: VaultState,
  signers: List<VerificationKeyHash>,
  new_owners: Owners,
  tx: Transaction,
) -> Bool {
  when (current.pending, current.recovery, tx.validity_range.upper_bound.bound_type) is {
    (None, Some(rec), Finite(upper)) ->
      and {
        is_uint(upper)?,
        is_well_formed_owners(new_owners)?,
        distinct_threshold_signed(rec.owners, signers, tx.extra_signatories)?,
        distinct_members_signed(new_owners, tx.extra_signatories)?,
        composition.check_no_denied(tx, h, current.settings.denied_addresses)?,
        (next == VaultState {
          ..current,
          nonce: current.nonce + 1,
          pending: Some(Pending { new_owners, start_ms: upper }),
        })?,
      }
    _ -> False
  }
}

fn validate_cancel(
  h: PolicyId,
  current: VaultState,
  next: VaultState,
  signers: List<VerificationKeyHash>,
  tx: Transaction,
) -> Bool {
  when current.pending is {
    None -> False
    Some(_) ->
      and {
        distinct_threshold_signed(current.owners, signers, tx.extra_signatories)?,
        composition.check_no_denied(tx, h, current.settings.denied_addresses)?,
        (next == VaultState {
          ..current,
          nonce: current.nonce + 1,
          pending: None,
        })?,
      }
  }
}

fn validate_finish(
  h: PolicyId,
  current: VaultState,
  next: VaultState,
  signers: List<VerificationKeyHash>,
  tx: Transaction,
) -> Bool {
  when (current.pending, current.recovery) is {
    (Some(p), Some(rec)) -> {
      let ready_at = p.start_ms + rec.delay_ms
      let suspended_grants =
        list.map(current.grants, fn(g) { Grant { ..g, active: False } })
      and {
        is_uint(ready_at)?,
        finish_delay_met(tx.validity_range, ready_at)?,
        distinct_threshold_signed(rec.owners, signers, tx.extra_signatories)?,
        distinct_members_signed(p.new_owners, tx.extra_signatories)?,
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
    _ -> False
  }
}

fn validate_allocate(
  h: PolicyId,
  current: VaultState,
  next: VaultState,
  signers: List<VerificationKeyHash>,
  target_address: Address,
  datum_hash: ByteArray,
  asset: AssetId,
  q: Int,
  tx: Transaction,
) -> Bool {
  if !(current.pending == None && is_valid_address(target_address) && is_hash32(
    datum_hash,
  ) && is_valid_asset(asset) && is_positive_uint(q)) {
    False
  } else {
    when apply_asset_spend_opt(current.balances, asset, q, 0) is {
      None -> False
      Some(updated_balances) -> {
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
          distinct_threshold_signed(
            current.owners,
            signers,
            tx.extra_signatories,
          )?,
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
    }
  }
}

/// Top-level governance spend validator body.
pub fn validate_spend(
  genesis32: ByteArray,
  seed: OutputReference,
  initial_owners_hash32: ByteArray,
  datum: Option<VaultState>,
  envelope: GovernanceEnvelope,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  if !params_valid(genesis32, seed, initial_owners_hash32) {
    False
  } else {
    when (find_input(tx.inputs, own_ref), datum) is {
      (Some(own_input), Some(witnessed)) ->
        when own_input.output.address.payment_credential is {
          Script(h) -> {
            let current = identity.account_state(own_input.output, h)
            let common_ok = and {
                (witnessed == current)?,
                no_duplicate_keys(tx.extra_signatories)?,
                (envelope.ref == own_ref)?,
                (envelope.version == current.version)?,
                (envelope.nonce == current.nonce)?,
                is_uint(envelope.reserve_increase)?,
                is_uint(envelope.expiry)?,
                is_hash32(envelope.digest)?,
                (list.length(envelope.signers) >= 1)?,
                (list.length(envelope.signers) <= 5)?,
                is_unique_sorted_keys(envelope.signers)?,
                valid_proposal_window(tx.validity_range, envelope.expiry)?,
                (envelope.digest == proposal_digest(
                  genesis32,
                  envelope.ref,
                  envelope.version,
                  envelope.nonce,
                  envelope.action,
                  envelope.expiry,
                ))?,
                identity.only_own_script_input(tx.inputs, own_ref)?,
                composition.check_no_hidden_outflows(tx)?,
                (tx.withdrawals == [])?,
                (tx.votes == [])?,
              }
            let reserve_delta_ok =
              when envelope.action is {
                Fund { .. } -> True
                _ -> envelope.reserve_increase == 0
              }
            if !(common_ok && reserve_delta_ok) {
              False
            } else {
              when envelope.action is {
                Create -> False
                Close -> validate_close(h, current, envelope.signers, tx)
                _ ->
                  when
                    list.filter(
                      tx.outputs,
                      fn(output) { identity.pays_to_script(output.address, h) },
                    )
                  is {
                    [successor] -> {
                      let next = identity.account_state(successor, h)
                      let mint_ok =
                        when envelope.action is {
                          Allocate { .. } -> identity.no_marker_mint(tx.mint, h)
                          _ -> tx.mint == assets.zero
                        }
                      if !(is_uint(current.nonce + 1) && next.nonce == current.nonce + 1 && mint_ok) {
                        False
                      } else {
                        when envelope.action is {
                          Fund { asset, q } ->
                            validate_fund(
                              h,
                              current,
                              next,
                              envelope.signers,
                              envelope.reserve_increase,
                              asset,
                              q,
                              tx,
                            )
                          Configure { settings, grants, paused } ->
                            validate_configure(
                              h,
                              current,
                              next,
                              envelope.signers,
                              settings,
                              grants,
                              paused,
                              tx,
                            )
                          Pay { grant, merchant, asset, q, intent } ->
                            validate_pay(
                              h,
                              own_ref,
                              current,
                              next,
                              envelope.signers,
                              grant,
                              merchant,
                              asset,
                              q,
                              intent,
                              tx,
                            )
                          Withdraw { asset, q } ->
                            validate_withdraw(
                              h,
                              current,
                              next,
                              envelope.signers,
                              asset,
                              q,
                              tx,
                            )
                          Sweep { asset } ->
                            validate_sweep(
                              h,
                              current,
                              next,
                              envelope.signers,
                              asset,
                              tx,
                            )
                          Rotate { owners, recovery } ->
                            validate_rotate(
                              h,
                              current,
                              next,
                              envelope.signers,
                              owners,
                              recovery,
                              tx,
                            )
                          Start { new_owners } ->
                            validate_start(
                              h,
                              current,
                              next,
                              envelope.signers,
                              new_owners,
                              tx,
                            )
                          Cancel ->
                            validate_cancel(
                              h,
                              current,
                              next,
                              envelope.signers,
                              tx,
                            )
                          Finish ->
                            validate_finish(
                              h,
                              current,
                              next,
                              envelope.signers,
                              tx,
                            )
                          Allocate { target_address, datum_hash, asset, q } ->
                            validate_allocate(
                              h,
                              current,
                              next,
                              envelope.signers,
                              target_address,
                              datum_hash,
                              asset,
                              q,
                              tx,
                            )
                          Create -> False
                          Close -> False
                        }
                      }
                    }
                    _ -> False
                  }
              }
            }
          }
          _ -> False
        }
      _ -> False
    }
  }
}

validator governance(
  genesis32: ByteArray,
  seed: OutputReference,
  initial_owners_hash32: ByteArray,
) {
  mint(redeemer: Action, own_policy: PolicyId, tx: Transaction) {
    when redeemer is {
      Create ->
        and {
          no_duplicate_keys(tx.extra_signatories)?,
          (tx.votes == [])?,
          identity.validate_create(
            genesis32,
            seed,
            initial_owners_hash32,
            own_policy,
            tx,
          )?,
        }
      Close -> validate_mint_close(own_policy, tx)
      _ -> False
    }
  }

  spend(
    datum: Option<VaultState>,
    envelope: GovernanceEnvelope,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    validate_spend(
      genesis32,
      seed,
      initial_owners_hash32,
      datum,
      envelope,
      own_ref,
      tx,
    )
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
    fee: Fee {
      bps: 25,
      destination: addr_key(key1),
      threshold_by_asset: [],
    },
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
  let digest =
    proposal_digest(test_genesis, ref, st.version, st.nonce, action, expiry)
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

test gov_mint_create_1of1_and_2of3_and_configure_ok() {
  let c_st = create_state()
  let create_tx =
    Transaction {
      ..placeholder,
      inputs: [key_in(seed_ref(), key1, 20 * ada)],
      outputs: [vault_out(policy_h, c_st)],
      mint: from_asset(policy_h, marker_name, 1),
      extra_signatories: [key1, key2],
    }

  let st_1of1 = VaultState { ..create_state(), owners: owners_1of1() }
  let create_1of1_tx =
    Transaction {
      ..placeholder,
      inputs: [key_in(seed_ref(), key1, 20 * ada)],
      outputs: [vault_out(policy_h, st_1of1)],
      mint: from_asset(policy_h, marker_name, 1),
      extra_signatories: [key1],
    }

  let st0 = initial_state()
  let new_settings = Settings { ..base_settings(), denied_addresses: [] }
  let cfg_action =
    Configure { settings: new_settings, grants: [base_grant()], paused: True }
  let cfg_next =
    VaultState {
      ..st0,
      version: 1,
      nonce: 1,
      paused: True,
      settings: new_settings,
    }
  let cfg_env =
    make_envelope(own_ref(), st0, 0, 5000000, [key1, key2], cfg_action)
  let cfg_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st0)],
      outputs: [vault_out(policy_h, cfg_next)],
      validity_range: tx_window(1000000, 5000000),
      extra_signatories: [key1, key2],
    }

  and {
    governance.mint(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Create,
      policy_h,
      create_tx,
    ),
    governance.mint(
      test_genesis,
      seed_ref(),
      owners_hash(owners_1of1()),
      Create,
      policy_h,
      create_1of1_tx,
    ),
    governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(st0),
      cfg_env,
      own_ref(),
      cfg_tx,
    ),
  }
}

test gov_high_value_pay_and_allocate_and_close_ok() {
  let st0 = initial_state()
  let fee = 3 * ada * 25 / 10000
  let debit = 3 * ada + fee
  let pay_next =
    VaultState {
      ..st0,
      nonce: 1,
      balances: [
        Balance { asset: ada_asset, principal: 10 * ada - debit, accrued: fee },
      ],
    }
  let pay_action =
    Pay {
      grant: grant_id,
      merchant: merchant_id,
      asset: ada_asset,
      q: 3 * ada,
      intent: intent_id,
    }
  let pay_env =
    make_envelope(own_ref(), st0, 0, 5000000, [key1, key2], pay_action)
  let pay_tx =
    Transaction {
      ..placeholder,
      inputs: [
        vault_in(own_ref(), policy_h, st0),
        key_in(ext_ref(), key1, 5 * ada),
      ],
      outputs: [
        vault_out(policy_h, pay_next),
        key_out(key2, 3 * ada),
        key_out(key1, 4800000),
      ],
      fee: 200000,
      validity_range: tx_window(100000, 160000),
      extra_signatories: [key1, key2],
    }

  let alloc_target =
    Address { payment_credential: Script(foreign_policy), stake_credential: None }
  let alloc_action =
    Allocate {
      target_address: alloc_target,
      datum_hash: lock_datum_hash,
      asset: ada_asset,
      q: 2 * ada,
    }
  let alloc_next =
    VaultState {
      ..st0,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 8 * ada, accrued: 0 }],
    }
  let alloc_env =
    make_envelope(own_ref(), st0, 0, 5000000, [key2, key3], alloc_action)
  let alloc_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st0)],
      outputs: [
        vault_out(policy_h, alloc_next),
        Output {
          address: alloc_target,
          value: from_lovelace(2 * ada),
          datum: DatumHash(lock_datum_hash),
          reference_script: None,
        },
      ],
      validity_range: tx_window(100000, 200000),
      extra_signatories: [key2, key3],
    }

  let close_env =
    make_envelope(own_ref(), st0, 0, 5000000, [key1, key3], Close)
  let close_raw: Data = close_env
  let close_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st0)],
      outputs: [key_out(key1, 12 * ada)],
      mint: from_asset(policy_h, marker_name, -1),
      validity_range: tx_window(100000, 200000),
      extra_signatories: [key1, key3],
      redeemers: [Pair(Spend(own_ref()), close_raw)],
    }

  and {
    governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(st0),
      pay_env,
      own_ref(),
      pay_tx,
    ),
    governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(st0),
      alloc_env,
      own_ref(),
      alloc_tx,
    ),
    governance.mint(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Close,
      policy_h,
      close_tx,
    ),
    governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(st0),
      close_env,
      own_ref(),
      close_tx,
    ),
  }
}

test gov_below_threshold_denied() {
  let st0 = initial_state()
  let action = Withdraw { asset: ada_asset, q: 3 * ada }
  let w_next =
    VaultState {
      ..st0,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 7 * ada, accrued: 0 }],
    }
  let env = make_envelope(own_ref(), st0, 0, 5000000, [key1], action)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st0)],
      outputs: [vault_out(policy_h, w_next), key_out(key1, 3 * ada)],
      validity_range: tx_window(100000, 200000),
      extra_signatories: [key1],
    }
  !governance.spend(
    test_genesis,
    seed_ref(),
    owners_hash(owners_2of3()),
    Some(st0),
    env,
    own_ref(),
    tx,
  )
}

test gov_duplicate_signer_in_envelope_denied() {
  let st0 = initial_state()
  let action = Withdraw { asset: ada_asset, q: 3 * ada }
  let w_next =
    VaultState {
      ..st0,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 7 * ada, accrued: 0 }],
    }
  let env = make_envelope(own_ref(), st0, 0, 5000000, [key1, key1], action)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st0)],
      outputs: [vault_out(policy_h, w_next), key_out(key1, 3 * ada)],
      validity_range: tx_window(100000, 200000),
      extra_signatories: [key1],
    }
  !governance.spend(
    test_genesis,
    seed_ref(),
    owners_hash(owners_2of3()),
    Some(st0),
    env,
    own_ref(),
    tx,
  )
}

test gov_duplicate_extra_signatory_denied() {
  let st0 = initial_state()
  let action = Withdraw { asset: ada_asset, q: 3 * ada }
  let w_next =
    VaultState {
      ..st0,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 7 * ada, accrued: 0 }],
    }
  let env = make_envelope(own_ref(), st0, 0, 5000000, [key1, key2], action)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st0)],
      outputs: [vault_out(policy_h, w_next), key_out(key1, 3 * ada)],
      validity_range: tx_window(100000, 200000),
      extra_signatories: [key1, key1, key2],
    }
  !governance.spend(
    test_genesis,
    seed_ref(),
    owners_hash(owners_2of3()),
    Some(st0),
    env,
    own_ref(),
    tx,
  )
}

test gov_non_owner_signer_denied() {
  let st0 = initial_state()
  let action = Withdraw { asset: ada_asset, q: 3 * ada }
  let w_next =
    VaultState {
      ..st0,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 7 * ada, accrued: 0 }],
    }
  let env = make_envelope(own_ref(), st0, 0, 5000000, [key1, key4], action)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st0)],
      outputs: [vault_out(policy_h, w_next), key_out(key1, 3 * ada)],
      validity_range: tx_window(100000, 200000),
      extra_signatories: [key1, key4],
    }
  !governance.spend(
    test_genesis,
    seed_ref(),
    owners_hash(owners_2of3()),
    Some(st0),
    env,
    own_ref(),
    tx,
  )
}

test gov_expired_proposal_denied() {
  let st0 = initial_state()
  let action = Withdraw { asset: ada_asset, q: 3 * ada }
  let w_next =
    VaultState {
      ..st0,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 7 * ada, accrued: 0 }],
    }
  let env = make_envelope(own_ref(), st0, 0, 5000000, [key1, key2], action)
  let expired_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st0)],
      outputs: [vault_out(policy_h, w_next), key_out(key1, 3 * ada)],
      validity_range: tx_window(4900000, 5000001),
      extra_signatories: [key1, key2],
    }
  let unbounded_tx =
    Transaction { ..expired_tx, validity_range: interval.after(4900000) }
  and {
    !governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(st0),
      env,
      own_ref(),
      expired_tx,
    ),
    !governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(st0),
      env,
      own_ref(),
      unbounded_tx,
    ),
  }
}

test gov_wrong_digest_or_genesis_denied() {
  let st0 = initial_state()
  let action = Withdraw { asset: ada_asset, q: 3 * ada }
  let w_next =
    VaultState {
      ..st0,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 7 * ada, accrued: 0 }],
    }
  let env = make_envelope(own_ref(), st0, 0, 5000000, [key1, key2], action)
  let bad_digest_env =
    GovernanceEnvelope {
      ..env,
      digest: proposal_digest(
        other_genesis,
        own_ref(),
        st0.version,
        st0.nonce,
        action,
        5000000,
      ),
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st0)],
      outputs: [vault_out(policy_h, w_next), key_out(key1, 3 * ada)],
      validity_range: tx_window(100000, 200000),
      extra_signatories: [key1, key2],
    }
  and {
    !governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(st0),
      bad_digest_env,
      own_ref(),
      tx,
    ),
    !governance.spend(
      other_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(st0),
      env,
      own_ref(),
      tx,
    ),
  }
}

test gov_rotate_and_stale_version_invalidation() {
  let st0 = initial_state()
  let new_owners = Owners { threshold: 2, keys: [key2, key4, key5] }
  let rot_action = Rotate { owners: new_owners, recovery: st0.recovery }
  let rot_next = VaultState { ..st0, version: 1, nonce: 1, owners: new_owners }
  let rot_env =
    make_envelope(own_ref(), st0, 0, 5000000, [key1, key2], rot_action)
  let rot_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st0)],
      outputs: [vault_out(policy_h, rot_next)],
      validity_range: tx_window(100000, 200000),
      extra_signatories: [key1, key2, key4, key5],
    }

  let stale_action = Withdraw { asset: ada_asset, q: 3 * ada }
  let stale_env_v0 =
    make_envelope(next_ref(), st0, 0, 5000000, [key1, key2], stale_action)
  let stale_out =
    VaultState {
      ..rot_next,
      nonce: 2,
      balances: [Balance { asset: ada_asset, principal: 7 * ada, accrued: 0 }],
    }
  let stale_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(next_ref(), policy_h, rot_next)],
      outputs: [vault_out(policy_h, stale_out), key_out(key2, 3 * ada)],
      validity_range: tx_window(100000, 200000),
      extra_signatories: [key1, key2, key4],
    }

  let rewritten_env = GovernanceEnvelope { ..stale_env_v0, version: 1, nonce: 1 }

  and {
    governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(st0),
      rot_env,
      own_ref(),
      rot_tx,
    ),
    !governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(rot_next),
      stale_env_v0,
      next_ref(),
      stale_tx,
    ),
    !governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(rot_next),
      rewritten_env,
      next_ref(),
      stale_tx,
    ),
  }
}

test gov_rotate_recovery_change_requires_existing_recovery_consent() {
  let st0 = initial_state()
  let new_owners = Owners { threshold: 1, keys: [key5] }
  let new_rec =
    Some(
      Recovery {
        owners: Owners { threshold: 1, keys: [key2] },
        delay_ms: 86400000,
      },
    )
  let rot_action = Rotate { owners: new_owners, recovery: new_rec }
  let rot_next =
    VaultState {
      ..st0,
      version: 1,
      nonce: 1,
      owners: new_owners,
      recovery: new_rec,
    }
  let rot_env =
    make_envelope(own_ref(), st0, 0, 5000000, [key1, key2], rot_action)
  let missing_rec_consent_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st0)],
      outputs: [vault_out(policy_h, rot_next)],
      validity_range: tx_window(100000, 200000),
      extra_signatories: [key1, key2, key5],
    }
  let with_rec_consent_tx =
    Transaction {
      ..missing_rec_consent_tx,
      extra_signatories: [key1, key2, key3, key4, key5],
    }
  and {
    !governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(st0),
      rot_env,
      own_ref(),
      missing_rec_consent_tx,
    ),
    governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(st0),
      rot_env,
      own_ref(),
      with_rec_consent_tx,
    ),
  }
}

test gov_delayed_recovery_lifecycle_start_early_denied_and_finish_ok() {
  let st0 = initial_state()
  let recovered_owners = Owners { threshold: 1, keys: [key5] }
  let start_action = Start { new_owners: recovered_owners }
  let pending_st =
    VaultState {
      ..st0,
      nonce: 1,
      pending: Some(Pending { new_owners: recovered_owners, start_ms: 1000000 }),
    }
  let start_env =
    make_envelope(own_ref(), st0, 0, 1000000, [key3, key4], start_action)
  let start_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st0)],
      outputs: [vault_out(policy_h, pending_st)],
      validity_range: tx_window(900000, 1000000),
      extra_signatories: [key3, key4, key5],
    }

  let ready_at = 1000000 + default_recovery_delay_ms
  let finish_next =
    VaultState {
      ..pending_st,
      version: 1,
      nonce: 2,
      owners: recovered_owners,
      grants: [Grant { ..base_grant(), active: False }],
      pending: None,
    }
  let early_env =
    make_envelope(
      next_ref(),
      pending_st,
      0,
      ready_at + 60000,
      [key3, key4],
      Finish,
    )
  let early_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(next_ref(), policy_h, pending_st)],
      outputs: [vault_out(policy_h, finish_next)],
      validity_range: tx_window(ready_at - 1, ready_at + 60000),
      extra_signatories: [key3, key4, key5],
    }

  let freeze_action = Withdraw { asset: ada_asset, q: 1 * ada }
  let freeze_next =
    VaultState {
      ..pending_st,
      nonce: 2,
      balances: [Balance { asset: ada_asset, principal: 9 * ada, accrued: 0 }],
    }
  let freeze_env =
    make_envelope(
      next_ref(),
      pending_st,
      0,
      ready_at + 60000,
      [key1, key2],
      freeze_action,
    )
  let freeze_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(next_ref(), policy_h, pending_st)],
      outputs: [vault_out(policy_h, freeze_next), key_out(key1, 1 * ada)],
      validity_range: tx_window(1100000, 1200000),
      extra_signatories: [key1, key2],
    }

  let finish_env =
    make_envelope(
      next_ref(),
      pending_st,
      0,
      ready_at + 120000,
      [key3, key4],
      Finish,
    )
  let finish_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(next_ref(), policy_h, pending_st)],
      outputs: [vault_out(policy_h, finish_next)],
      validity_range: tx_window(ready_at, ready_at + 60000),
      extra_signatories: [key3, key4, key5],
    }

  and {
    governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(st0),
      start_env,
      own_ref(),
      start_tx,
    ),
    !governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(pending_st),
      early_env,
      next_ref(),
      early_tx,
    ),
    !governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(pending_st),
      freeze_env,
      next_ref(),
      freeze_tx,
    ),
    governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(pending_st),
      finish_env,
      next_ref(),
      finish_tx,
    ),
  }
}

test gov_cancel_by_authorized_owner_stops_finish() {
  let st0 = initial_state()
  let recovered_owners = Owners { threshold: 1, keys: [key5] }
  let pending_st =
    VaultState {
      ..st0,
      nonce: 1,
      pending: Some(Pending { new_owners: recovered_owners, start_ms: 1000000 }),
    }
  let cancelled_st = VaultState { ..pending_st, nonce: 2, pending: None }
  let cancel_env =
    make_envelope(own_ref(), pending_st, 0, 5000000, [key1, key2], Cancel)
  let cancel_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, pending_st)],
      outputs: [vault_out(policy_h, cancelled_st)],
      validity_range: tx_window(1100000, 1200000),
      extra_signatories: [key1, key2],
    }

  let unauth_cancel_env =
    make_envelope(own_ref(), pending_st, 0, 5000000, [key4, key5], Cancel)
  let unauth_cancel_tx =
    Transaction { ..cancel_tx, extra_signatories: [key4, key5] }

  let ready_at = 1000000 + default_recovery_delay_ms
  let finish_after_cancel_next =
    VaultState {
      ..cancelled_st,
      version: 1,
      nonce: 3,
      owners: recovered_owners,
      grants: [Grant { ..base_grant(), active: False }],
      pending: None,
    }
  let finish_env =
    make_envelope(
      next_ref(),
      cancelled_st,
      0,
      ready_at + 120000,
      [key3, key4],
      Finish,
    )
  let finish_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(next_ref(), policy_h, cancelled_st)],
      outputs: [vault_out(policy_h, finish_after_cancel_next)],
      validity_range: tx_window(ready_at, ready_at + 60000),
      extra_signatories: [key3, key4, key5],
    }

  and {
    !governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(pending_st),
      unauth_cancel_env,
      own_ref(),
      unauth_cancel_tx,
    ),
    governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(pending_st),
      cancel_env,
      own_ref(),
      cancel_tx,
    ),
    !governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(cancelled_st),
      finish_env,
      next_ref(),
      finish_tx,
    ),
  }
}

test gov_rejects_missing_datum_and_withdraw_purpose() {
  let st0 = initial_state()
  let env =
    make_envelope(
      own_ref(),
      st0,
      0,
      5000000,
      [key1, key2],
      Withdraw { asset: ada_asset, q: 1 * ada },
    )
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st0)],
      outputs: [
        vault_out(
          policy_h,
          VaultState {
            ..st0,
            nonce: 1,
            balances: [
              Balance { asset: ada_asset, principal: 9 * ada, accrued: 0 },
            ],
          },
        ),
        key_out(key1, 1 * ada),
      ],
      validity_range: tx_window(100000, 200000),
      extra_signatories: [key1, key2],
    }
  !governance.spend(
    test_genesis,
    seed_ref(),
    owners_hash(owners_2of3()),
    None,
    env,
    own_ref(),
    tx,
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
  let expected_owners_hash: ByteArray =
    #"0cf6cce71ac5f710677cbd9f40a113fe818acaf2e5d1ada42fd56dc8142709b4"
  let expected_state_cbor: ByteArray =
    #"d8799f0000d8799f029f581c11111111111111111111111111111111111111111111111111111111581c22222222222222222222222222222222222222222222222222222222581c33333333333333333333333333333333333333333333333333333333ffffd8799fd8799fd8799f029f581c33333333333333333333333333333333333333333333333333333333581c44444444444444444444444444444444444444444444444444444444581c55555555555555555555555555555555555555555555555555555555ffff1a240c8400ffffd879801a001e84809fd8799fd8799f4040ff1a0098968000ffffd8799f9fd8799fd8799f4040ffd8799f1a004c4b40ffd8799f1a017d7840ffd8799f0aff8080d8799f1a001e8480ff1a001e84801a001e84801a004c4b40ffff9fd8799f5820aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaad8799fd8799f581c22222222222222222222222222222222222222222222222222222222ffd87a80ff9fd8799fd8799f4040ffd8799f1a004c4b40ffd8799f1a017d7840ffd8799f0aff8080d8799f1a001e8480ff1a001e84801a001e84801a004c4b40ffffffff9fd8799fd8799f581c77777777777777777777777777777777777777777777777777777777ffd87a80ffffd8799f1819d8799fd8799f581c11111111111111111111111111111111111111111111111111111111ffd87a80ff80ffd8799f029f581c11111111111111111111111111111111111111111111111111111111581c22222222222222222222222222222222222222222222222222222222581c33333333333333333333333333333333333333333333333333333333ffffff9fd8799f5820bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb581c22222222222222222222222222222222222222222222222222222222d87a801903e81a055d4a80d87a809fd8799fd8799f4040ffd8799f1a004c4b40ffd8799f1a017d7840ffd8799f0aff8080d8799f1a001e8480ff1a001e84801a001e84801a004c4b40ffffffff80d87a80ff"
  let expected_start_cbor: ByteArray =
    #"d905019fd8799f019f581c55555555555555555555555555555555555555555555555555555555ffffff"
  let expected_digest: ByteArray =
    #"4308353dd4074dfb79dc1905e6b8de23843d3dfc4f9d9641fa35104746f7f7e5"
  let expected_env_cbor: ByteArray =
    #"d8799fd8799f5820666666666666666666666666666666666666666666666666666666666666666600ff0000001a000f424058204308353dd4074dfb79dc1905e6b8de23843d3dfc4f9d9641fa35104746f7f7e59f581c33333333333333333333333333333333333333333333333333333333581c44444444444444444444444444444444444444444444444444444444ffd905019fd8799f019f581c55555555555555555555555555555555555555555555555555555555ffffffff"
  and {
    owners_hash(owners_2of3()) == expected_owners_hash,
    cbor.serialise(raw_st) == expected_state_cbor,
    cbor.serialise(raw_act) == expected_start_cbor,
    env.digest == expected_digest,
    cbor.serialise(raw_env) == expected_env_cbor,
  }
}

test gov_fund_sweep_and_pay_approval_threshold_checks() {
  let st0 = initial_state()
  let fund_action = Fund { asset: ada_asset, q: 5 * ada }
  let fund_next =
    VaultState {
      ..st0,
      nonce: 1,
      reserve: 3 * ada,
      balances: [Balance { asset: ada_asset, principal: 15 * ada, accrued: 0 }],
    }
  let fund_env =
    make_envelope(own_ref(), st0, 1 * ada, 5000000, [key1, key2], fund_action)
  let fund_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, st0)],
      outputs: [vault_out(policy_h, fund_next)],
      validity_range: tx_window(100000, 200000),
      extra_signatories: [key1, key2],
    }

  let accrued_st =
    VaultState {
      ..st0,
      balances: [
        Balance { asset: ada_asset, principal: 8 * ada, accrued: 750000 },
      ],
    }
  let sweep_next =
    VaultState {
      ..accrued_st,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 8 * ada, accrued: 0 }],
    }
  let sweep_env =
    make_envelope(
      own_ref(),
      accrued_st,
      0,
      5000000,
      [key1, key3],
      Sweep { asset: ada_asset },
    )
  let sweep_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, accrued_st)],
      outputs: [vault_out(policy_h, sweep_next), key_out(key1, 750000)],
      validity_range: tx_window(100000, 200000),
      extra_signatories: [key1, key3],
    }

  // High-value Pay above 2 ADA with only delegate key2 (missing approval_owners threshold) must be denied.
  let fee = 3 * ada * 25 / 10000
  let debit = 3 * ada + fee
  let pay_next =
    VaultState {
      ..st0,
      nonce: 1,
      balances: [
        Balance { asset: ada_asset, principal: 10 * ada - debit, accrued: fee },
      ],
    }
  let high_pay_action =
    Pay {
      grant: grant_id,
      merchant: merchant_id,
      asset: ada_asset,
      q: 3 * ada,
      intent: intent_id,
    }
  let bad_pay_env =
    make_envelope(own_ref(), st0, 0, 5000000, [key2], high_pay_action)
  let bad_pay_tx =
    Transaction {
      ..placeholder,
      inputs: [
        vault_in(own_ref(), policy_h, st0),
        key_in(ext_ref(), key1, 5 * ada),
      ],
      outputs: [
        vault_out(policy_h, pay_next),
        key_out(key2, 3 * ada),
        key_out(key1, 4800000),
      ],
      fee: 200000,
      validity_range: tx_window(100000, 160000),
      extra_signatories: [key2],
    }

  and {
    governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(st0),
      fund_env,
      own_ref(),
      fund_tx,
    ),
    governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(accrued_st),
      sweep_env,
      own_ref(),
      sweep_tx,
    ),
    !governance.spend(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Some(st0),
      bad_pay_env,
      own_ref(),
      bad_pay_tx,
    ),
  }
}

test gov_create_rejects_duplicate_signatories_and_mint_rejects_bad_burn() {
  let c_st = create_state()
  let dup_create_tx =
    Transaction {
      ..placeholder,
      inputs: [key_in(seed_ref(), key1, 20 * ada)],
      outputs: [vault_out(policy_h, c_st)],
      mint: from_asset(policy_h, marker_name, 1),
      extra_signatories: [key1, key1],
    }
  let non_close_env =
    make_envelope(
      own_ref(),
      c_st,
      0,
      5000000,
      [key1, key2],
      Withdraw { asset: ada_asset, q: 1 * ada },
    )
  let non_close_raw: Data = non_close_env
  let bad_burn_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_in(own_ref(), policy_h, c_st)],
      outputs: [key_out(key1, 12 * ada)],
      mint: from_asset(policy_h, marker_name, -1),
      extra_signatories: [key1, key2],
      redeemers: [Pair(Spend(own_ref()), non_close_raw)],
    }

  and {
    !governance.mint(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Create,
      policy_h,
      dup_create_tx,
    ),
    !governance.mint(
      test_genesis,
      seed_ref(),
      owners_hash(owners_2of3()),
      Close,
      policy_h,
      bad_burn_tx,
    ),
  }
}
