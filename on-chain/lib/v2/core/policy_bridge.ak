//// Bridge between WarpPact V2 core types and v2/policy/{eval,time}.
////
//// Maps only the targeted records needed for Create, Configure, and Pay
//// validation into v2/policy/types so v2/core enforces exact v2/policy
//// windows, UTC hours, fee rounding, caps, configure immutability, and
//// counter updates while keeping execution units and script size bounded.

use aiken/cbor
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/primitive/bytearray
use cardano/address.{Address}
use cardano/assets.{PolicyId}
use v2/core/types.{
  AssetId, AssetThreshold, Counter, Fee, Grant, HourSpan, Merchant, Owners,
  Rule, Settings, VaultState, Window, compare_counter_key, is_positive_uint,
}
use v2/policy/eval
use v2/policy/time
use v2/policy/types as pt

/// 32-byte vault id: 28-byte marker policy right-padded with four zero bytes.
fn vault_id_bytes(own_policy: PolicyId) -> ByteArray {
  bytearray.concat(own_policy, #"00000000")
}

/// Canonical CBOR byte representation of a Plutus Address (40..76 bytes).
pub fn address_to_bytes(addr: Address) -> ByteArray {
  let raw: Data = addr
  cbor.serialise(raw)
}

pub fn to_policy_asset(a: AssetId) -> pt.Asset {
  pt.Asset { policy: a.policy, name: a.name }
}

pub fn to_policy_owners(o: Owners) -> pt.Owners {
  pt.Owners { threshold: o.threshold, keys: o.keys }
}

fn to_policy_window(w: Window) -> pt.Window {
  pt.Window {
    kind: w.kind,
    anchor_ms: w.anchor_ms,
    length_ms: w.length_ms,
    cap: w.cap,
    count: w.count,
  }
}

fn to_policy_hour(h: HourSpan) -> pt.HourSpan {
  pt.HourSpan { start: h.start, end: h.end }
}

fn to_policy_rule(r: Rule) -> pt.Rule {
  pt.Rule {
    asset: to_policy_asset(r.asset),
    single: r.single,
    total: r.total,
    count: r.count,
    windows: list.map(r.windows, to_policy_window),
    hours: list.map(r.hours, to_policy_hour),
    approval_above: r.approval_above,
    max_network_fee: r.max_network_fee,
    max_attachment: r.max_attachment,
    max_collateral: r.max_collateral,
  }
}

fn to_policy_merchant(m: Merchant) -> pt.Merchant {
  pt.Merchant {
    id: m.id,
    address_data: address_to_bytes(m.address_data),
    rules: list.map(m.rules, to_policy_rule),
  }
}

fn to_policy_threshold(t: AssetThreshold) -> pt.AssetThreshold {
  pt.AssetThreshold { asset: to_policy_asset(t.asset), threshold: t.threshold }
}

fn to_policy_fee(f: Fee) -> pt.Fee {
  pt.Fee {
    bps: f.bps,
    destination: address_to_bytes(f.destination),
    threshold_by_asset: list.map(f.threshold_by_asset, to_policy_threshold),
  }
}

pub fn to_policy_settings(s: Settings) -> pt.Settings {
  pt.Settings {
    vault_rules: list.map(s.vault_rules, to_policy_rule),
    merchants: list.map(s.merchants, to_policy_merchant),
    denied_addresses: list.map(s.denied_addresses, address_to_bytes),
    fee: to_policy_fee(s.fee),
    approval_owners: to_policy_owners(s.approval_owners),
  }
}

fn to_policy_grant(g: Grant) -> pt.Grant {
  pt.Grant {
    id: g.id,
    key: g.key,
    session_key: g.session_key,
    start: g.start,
    end: g.end,
    active: g.active,
    rules: list.map(g.rules, to_policy_rule),
  }
}

fn to_policy_counter(c: Counter) -> pt.Counter {
  pt.Counter {
    scope: c.scope,
    id: c.id,
    asset: to_policy_asset(c.asset),
    kind: c.kind,
    index: c.index,
    spent: c.spent,
    count: c.count,
  }
}

fn from_policy_counter(c: pt.Counter) -> Counter {
  Counter {
    scope: c.scope,
    id: c.id,
    asset: AssetId { policy: c.asset.policy, name: c.asset.name },
    kind: c.kind,
    index: c.index,
    spent: c.spent,
    count: c.count,
  }
}

/// Validate initial VaultState settings/recovery at Create against v2/policy/eval.
pub fn validate_create_state(d: VaultState) -> Bool {
  let rec_ok =
    when d.recovery is {
      None -> True
      Some(r) -> is_positive_uint(r.delay_ms)
    }
  rec_ok && eval.is_valid_settings(to_policy_settings(d.settings))
}

/// Validate Configure(settings, grants) against v2/policy/eval.check_configure.
pub fn validate_configure(
  current: VaultState,
  next_settings: Settings,
  next_grants: List<Grant>,
) -> Bool {
  let prev_p =
    pt.State {
      version: current.version,
      nonce: current.nonce,
      owners: to_policy_owners(current.owners),
      recovery: None,
      paused: current.paused,
      reserve: current.reserve,
      balances: [pt.Balance { asset: pt.ada_asset(), principal: 0, accrued: 0 }],
      settings: to_policy_settings(current.settings),
      grants: list.map(current.grants, to_policy_grant),
      counters: [],
      pending: None,
    }
  eval.check_configure(
    prev_p,
    to_policy_settings(next_settings),
    list.map(next_grants, to_policy_grant),
  )
}

fn min_int(a: Int, b: Int) -> Int {
  if a <= b {
    a
  } else {
    b
  }
}

fn min_opt(a: Option<Int>, b: Option<Int>) -> Option<Int> {
  when (a, b) is {
    (None, x) -> x
    (x, None) -> x
    (Some(x), Some(y)) -> Some(min_int(x, y))
  }
}

fn is_target_counter(
  c: Counter,
  vid: ByteArray,
  grant_id: ByteArray,
  merchant_id: ByteArray,
  asset: AssetId,
) -> Bool {
  c.asset == asset && if c.scope == 0 {
    c.id == vid
  } else if c.scope == 1 {
    c.id == grant_id
  } else {
    c.scope == 2 && c.id == merchant_id
  }
}

/// Partition sorted counters in one O(N) pass into (target_slice, untouched_sorted).
fn split_counters(
  counters: List<Counter>,
  vid: ByteArray,
  grant_id: ByteArray,
  merchant_id: ByteArray,
  asset: AssetId,
) -> (List<pt.Counter>, List<Counter>) {
  when counters is {
    [] -> ([], [])
    [c, ..rest] -> {
      let (rel, keep) =
        split_counters(rest, vid, grant_id, merchant_id, asset)
      if is_target_counter(c, vid, grant_id, merchant_id, asset) {
        ([to_policy_counter(c), ..rel], keep)
      } else {
        (rel, [c, ..keep])
      }
    }
  }
}

/// Merge two strictly ascending sorted Counter lists in O(N).
fn merge_sorted_counters(
  left: List<Counter>,
  right: List<Counter>,
) -> List<Counter> {
  when (left, right) is {
    ([], r) -> r
    (l, []) -> l
    ([l, ..ls], [r, ..rs]) ->
      when compare_counter_key(l, r) is {
        Less -> [l, ..merge_sorted_counters(ls, right)]
        _ -> [r, ..merge_sorted_counters(left, rs)]
      }
  }
}

/// Validate Pay policy, time window, UTC hour spans, bps fee, caps, approval
/// quorum, and counter updates via v2/policy/{eval,time}.
/// Returns Some((fee, debit, max_net, max_att, updated_counters)) on allow.
pub fn validate_pay_policy(
  own_policy: PolicyId,
  current: VaultState,
  grant_id: ByteArray,
  merchant_id: ByteArray,
  asset: AssetId,
  q: Int,
  lower: Int,
  upper: Int,
  signers: List<VerificationKeyHash>,
) -> Option<(Int, Int, Int, Int, List<Counter>)> {
  let vid = vault_id_bytes(own_policy)
  if current.paused || current.pending != None || !time.is_bounded_pay_interval(
    lower,
    upper,
  ) {
    None
  } else {
    when
      (
        list.find(current.grants, fn(g) { g.id == grant_id }),
        list.find(current.settings.merchants, fn(m) { m.id == merchant_id }),
        list.find(current.settings.vault_rules, fn(r) { r.asset == asset }),
        eval.compute_fee(current.settings.fee.bps, q),
      )
    is {
      (Some(g), Some(m), Some(vr), Some((fee, debit))) ->
        when
          (
            list.find(g.rules, fn(r) { r.asset == asset }),
            list.find(m.rules, fn(r) { r.asset == asset }),
          )
        is {
          (Some(gr), Some(mr)) -> {
            let p_vr_hours = list.map(vr.hours, to_policy_hour)
            let p_gr_hours = list.map(gr.hours, to_policy_hour)
            let p_mr_hours = list.map(mr.hours, to_policy_hour)
            let sk_ok =
              when g.session_key is {
                None -> True
                Some(sk) -> list.has(signers, sk)
              }
            let app_above =
              min_opt(
                vr.approval_above,
                min_opt(gr.approval_above, mr.approval_above),
              )
            let approval_ok =
              when app_above is {
                None -> True
                Some(th) ->
                  if debit > th {
                    eval.has_threshold(
                      to_policy_owners(current.settings.approval_owners),
                      signers,
                    )
                  } else {
                    True
                  }
              }
            let single_ok =
              when (vr.single, gr.single, mr.single) is {
                (sv, Some(sg), sm) -> {
                  let v_ok =
                    when sv is {
                      None -> True
                      Some(lim) -> debit <= lim
                    }
                  let m_ok =
                    when sm is {
                      None -> True
                      Some(lim) -> debit <= lim
                    }
                  v_ok && debit <= sg && m_ok
                }
                _ -> False
              }
            let denied =
              list.has(current.settings.denied_addresses, m.address_data)
            if !g.active || !list.has(signers, g.key) || !sk_ok || !approval_ok || lower < g.start || upper > g.end || denied || gr.total == None || !single_ok || !time.hours_allowed(
              p_vr_hours,
              lower,
              upper,
            ) || !time.hours_allowed(p_gr_hours, lower, upper) || !time.hours_allowed(
              p_mr_hours,
              lower,
              upper,
            ) {
              None
            } else {
              let (rel_cs, keep_cs) =
                split_counters(
                  current.counters,
                  vid,
                  g.id,
                  m.id,
                  asset,
                )
              let p_vr = to_policy_rule(vr)
              let p_gr = to_policy_rule(gr)
              let p_mr = to_policy_rule(mr)
              when
                eval.apply_scope_counters(
                  rel_cs,
                  0,
                  vid,
                  p_vr,
                  debit,
                  lower,
                  upper,
                )
              is {
                None -> None
                Some(cs1) ->
                  when
                    eval.apply_scope_counters(
                      cs1,
                      1,
                      g.id,
                      p_gr,
                      debit,
                      lower,
                      upper,
                    )
                  is {
                    None -> None
                    Some(cs2) ->
                      when
                        eval.apply_scope_counters(
                          cs2,
                          2,
                          m.id,
                          p_mr,
                          debit,
                          lower,
                          upper,
                        )
                      is {
                        None -> None
                        Some(cs3) -> {
                          let updated_rel =
                            list.map(eval.sort_counters(cs3), from_policy_counter)
                          let merged = merge_sorted_counters(keep_cs, updated_rel)
                          if list.length(merged) <= 60 {
                            let max_net =
                              min_int(
                                vr.max_network_fee,
                                min_int(gr.max_network_fee, mr.max_network_fee),
                              )
                            let max_att =
                              min_int(
                                vr.max_attachment,
                                min_int(gr.max_attachment, mr.max_attachment),
                              )
                            Some((fee, debit, max_net, max_att, merged))
                          } else {
                            None
                          }
                        }
                      }
                  }
              }
            }
          }
          _ -> None
        }
      _ -> None
    }
  }
}
