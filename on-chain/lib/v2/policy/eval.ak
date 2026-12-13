//// WarpPact V2 pure policy evaluator, authority verifier, and continuation checker.

use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/primitive/bytearray
use aiken/primitive/int
use v2/policy/time
use v2/policy/types.{
  Action, Allocate, Asset, AssetThreshold, Balance, Cancel, Close, Configure,
  Counter, Create, Envelope, Fee, Finish, Fund, Grant, HourSpan, Merchant, Owners, Pay,
  Pending, Recovery, Rotate, Rule, Settings, Start, State, Sweep, Window,
  Withdraw, ada_asset, all_unique, all_unique_by, is_address_bytes, is_hash32,
  is_key_hash, is_opt_uint, is_pos_uint, is_uint, kind_custom, kind_day,
  kind_life, kind_month, kind_week, max_balances, max_counters, max_custom_ms,
  max_denied, max_fee_bps, max_grants, max_hours, max_merchants, max_owners,
  max_rules, max_uint, max_windows, min_custom_ms, scope_grant, scope_merchant,
  scope_vault, day_ms, week_ms,
}

// --------------------------------------------------------------- helpers ---

pub fn min_int(a: Int, b: Int) -> Int {
  if a <= b {
    a
  } else {
    b
  }
}

pub fn max_int(a: Int, b: Int) -> Int {
  if a >= b {
    a
  } else {
    b
  }
}

fn min_opt_int(a: Option<Int>, b: Option<Int>) -> Option<Int> {
  when (a, b) is {
    (None, x) -> x
    (x, None) -> x
    (Some(x), Some(y)) -> Some(min_int(x, y))
  }
}

pub fn compare_asset(a: Asset, b: Asset) -> Ordering {
  when bytearray.compare(a.policy, b.policy) is {
    Equal -> bytearray.compare(a.name, b.name)
    ord -> ord
  }
}

pub fn compare_counter(a: Counter, b: Counter) -> Ordering {
  when int.compare(a.scope, b.scope) is {
    Equal ->
      when bytearray.compare(a.id, b.id) is {
        Equal ->
          when compare_asset(a.asset, b.asset) is {
            Equal -> int.compare(a.kind, b.kind)
            ord -> ord
          }
        ord -> ord
      }
    ord -> ord
  }
}

pub fn sort_counters(cs: List<Counter>) -> List<Counter> {
  list.sort(cs, compare_counter)
}

// ------------------------------------------------------------ validation ---

pub fn is_valid_owners(o: Owners) -> Bool {
  let n = list.length(o.keys)
  and {
    n >= 1,
    n <= max_owners,
    o.threshold >= 1,
    o.threshold <= n,
    list.all(o.keys, is_key_hash),
    all_unique(o.keys),
  }
}

pub fn is_valid_recovery(r: Option<Recovery>) -> Bool {
  when r is {
    None -> True
    Some(rec) -> is_valid_owners(rec.owners) && is_pos_uint(rec.delay_ms)
  }
}

pub fn is_valid_hour_spans(hours: List<HourSpan>) -> Bool {
  and {
    list.length(hours) <= max_hours,
    list.all(
      hours,
      fn(h) { h.start >= 0 && h.start < h.end && h.end <= 24 },
    ),
  }
}

pub fn is_valid_window(w: Window) -> Bool {
  let kind_ok =
    if w.kind == kind_day {
      w.length_ms == 0 || w.length_ms == day_ms
    } else if w.kind == kind_week {
      w.length_ms == 0 || w.length_ms == week_ms
    } else if w.kind == kind_month {
      True
    } else if w.kind == kind_custom {
      w.length_ms >= min_custom_ms && w.length_ms <= max_custom_ms
    } else {
      False
    }
  and {
    kind_ok,
    is_uint(w.anchor_ms),
    is_uint(w.length_ms),
    is_opt_uint(w.cap),
    is_opt_uint(w.count),
  }
}

pub fn is_valid_windows(ws: List<Window>) -> Bool {
  and {
    list.length(ws) <= max_windows,
    list.all(ws, is_valid_window),
    all_unique_by(ws, fn(w) { w.kind }),
  }
}

pub fn is_valid_rule(r: Rule) -> Bool {
  and {
    types.is_valid_asset(r.asset),
    is_opt_uint(r.single),
    is_opt_uint(r.total),
    is_opt_uint(r.count),
    is_valid_windows(r.windows),
    is_valid_hour_spans(r.hours),
    is_opt_uint(r.approval_above),
    is_uint(r.max_network_fee),
    is_uint(r.max_attachment),
    is_uint(r.max_collateral),
  }
}

pub fn is_valid_rules(rs: List<Rule>, require_finite_grant: Bool) -> Bool {
  and {
    list.length(rs) <= max_rules,
    list.all(
      rs,
      fn(r) {
        is_valid_rule(r) && if require_finite_grant {
          r.single != None && r.total != None
        } else {
          True
        }
      },
    ),
    all_unique_by(rs, fn(r) { r.asset }),
  }
}

pub fn is_valid_merchant(m: Merchant) -> Bool {
  and {
    is_hash32(m.id),
    is_address_bytes(m.address_data),
    is_valid_rules(m.rules, False),
  }
}

pub fn is_valid_fee(f: Fee) -> Bool {
  and {
    f.bps >= 0,
    f.bps <= max_fee_bps,
    is_address_bytes(f.destination),
    list.length(f.threshold_by_asset) <= max_balances,
    list.all(
      f.threshold_by_asset,
      fn(t) { types.is_valid_asset(t.asset) && is_pos_uint(t.threshold) },
    ),
    all_unique_by(f.threshold_by_asset, fn(t) { t.asset }),
  }
}

pub fn is_valid_settings(s: Settings) -> Bool {
  and {
    is_valid_rules(s.vault_rules, False),
    list.length(s.merchants) <= max_merchants,
    list.all(s.merchants, is_valid_merchant),
    all_unique_by(s.merchants, fn(m) { m.id }),
    all_unique_by(s.merchants, fn(m) { m.address_data }),
    list.length(s.denied_addresses) <= max_denied,
    list.all(s.denied_addresses, is_address_bytes),
    all_unique(s.denied_addresses),
    is_valid_fee(s.fee),
    is_valid_owners(s.approval_owners),
  }
}

pub fn is_valid_grant(g: Grant, strict_active: Bool) -> Bool {
  let sk_ok =
    when g.session_key is {
      None -> True
      Some(sk) -> is_key_hash(sk)
    }
  let interval_ok =
    if strict_active && g.active {
      g.start < g.end
    } else {
      True
    }
  and {
    is_hash32(g.id),
    is_key_hash(g.key),
    sk_ok,
    is_uint(g.start),
    is_uint(g.end),
    interval_ok,
    is_valid_rules(g.rules, strict_active),
  }
}

pub fn is_valid_grants(gs: List<Grant>, strict_active: Bool) -> Bool {
  and {
    list.length(gs) <= max_grants,
    list.all(gs, fn(g) { is_valid_grant(g, strict_active) }),
    all_unique_by(gs, fn(g) { g.id }),
  }
}

pub fn is_valid_counter(vault_id: ByteArray, c: Counter) -> Bool {
  let scope_ok =
    if c.scope == scope_vault {
      c.id == vault_id
    } else {
      c.scope == scope_grant || c.scope == scope_merchant
    }
  let kind_ok =
    if c.kind == kind_life {
      c.index == 0
    } else {
      c.kind >= kind_day && c.kind <= kind_custom
    }
  and {
    scope_ok,
    is_hash32(c.id),
    types.is_valid_asset(c.asset),
    kind_ok,
    is_uint(c.index),
    is_uint(c.spent),
    is_uint(c.count),
  }
}

pub fn is_valid_counters(vault_id: ByteArray, cs: List<Counter>) -> Bool {
  and {
    list.length(cs) <= max_counters,
    list.all(cs, fn(c) { is_valid_counter(vault_id, c) }),
    all_unique_by(cs, fn(c) { (c.scope, c.id, c.asset, c.kind) }),
  }
}

pub fn is_valid_balances(bs: List<Balance>) -> Bool {
  let len = list.length(bs)
  and {
    len >= 1,
    len <= max_balances,
    list.all(
      bs,
      fn(b) {
        types.is_valid_asset(b.asset) && is_uint(b.principal) && is_uint(
          b.accrued,
        )
      },
    ),
    all_unique_by(bs, fn(b) { b.asset }),
  }
}

pub fn is_valid_state(vault_id: ByteArray, s: State) -> Bool {
  let pending_ok =
    when s.pending is {
      None -> True
      Some(p) ->
        s.recovery != None && is_valid_owners(p.new_owners) && is_uint(
          p.start_ms,
        )
    }
  and {
    is_hash32(vault_id),
    is_uint(s.version),
    is_uint(s.nonce),
    is_valid_owners(s.owners),
    is_valid_recovery(s.recovery),
    is_uint(s.reserve),
    is_valid_balances(s.balances),
    is_valid_settings(s.settings),
    is_valid_grants(s.grants, False),
    is_valid_counters(vault_id, s.counters),
    pending_ok,
  }
}

// --------------------------------------------------------------- lookups ---

pub fn find_rule(rules: List<Rule>, asset: Asset) -> Option<Rule> {
  list.find(rules, fn(r) { r.asset == asset })
}

pub fn find_grant(grants: List<Grant>, id: ByteArray) -> Option<Grant> {
  list.find(grants, fn(g) { g.id == id })
}

pub fn find_merchant(merchants: List<Merchant>, id: ByteArray) -> Option<Merchant> {
  list.find(merchants, fn(m) { m.id == id })
}

pub fn find_balance(balances: List<Balance>, asset: Asset) -> Option<Balance> {
  list.find(balances, fn(b) { b.asset == asset })
}

pub fn find_threshold(
  thresholds: List<AssetThreshold>,
  asset: Asset,
) -> Option<Int> {
  list.find(thresholds, fn(t) { t.asset == asset })
    |> option_map(fn(t) { t.threshold })
}

pub fn find_counter(
  counters: List<Counter>,
  scope: Int,
  id: ByteArray,
  asset: Asset,
  kind: Int,
) -> Option<Counter> {
  list.find(
    counters,
    fn(c) {
      c.scope == scope && c.id == id && c.asset == asset && c.kind == kind
    },
  )
}

fn option_map(o: Option<a>, f: fn(a) -> b) -> Option<b> {
  when o is {
    None -> None
    Some(x) -> Some(f(x))
  }
}

// ------------------------------------------------------- fee & ceilings ---

/// Compute floor(q * bps / 10000) and total debit = q + fee.
pub fn compute_fee(bps: Int, q: Int) -> Option<(Int, Int)> {
  if bps >= 0 && bps <= max_fee_bps && is_pos_uint(q) {
    let f = q * bps / 10000
    let debit = q + f
    if is_uint(debit) {
      Some((f, debit))
    } else {
      None
    }
  } else {
    None
  }
}

/// Intersect fee, attachment, collateral, and approval_above ceilings across all three scopes.
pub fn effective_ceilings(
  s: State,
  grant_id: ByteArray,
  merchant_id: ByteArray,
  asset: Asset,
) -> Option<(Int, Int, Int, Option<Int>)> {
  when
    (
      find_rule(s.settings.vault_rules, asset),
      find_grant(s.grants, grant_id),
      find_merchant(s.settings.merchants, merchant_id),
    )
  is {
    (Some(vr), Some(g), Some(m)) ->
      when (find_rule(g.rules, asset), find_rule(m.rules, asset)) is {
        (Some(gr), Some(mr)) -> {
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
          let max_col =
            min_int(
              vr.max_collateral,
              min_int(gr.max_collateral, mr.max_collateral),
            )
          let app_above =
            min_opt_int(
              vr.approval_above,
              min_opt_int(gr.approval_above, mr.approval_above),
            )
          Some((max_net, max_att, max_col, app_above))
        }
        _ -> None
      }
    _ -> None
  }
}

/// True when a Pay exceeds the tightest configured approval_above threshold.
pub fn requires_approval(s: State, action: Action) -> Option<Bool> {
  when action is {
    Pay { grant, merchant, asset, q, intent: _ } ->
      when
        (
          compute_fee(s.settings.fee.bps, q),
          effective_ceilings(s, grant, merchant, asset),
        )
      is {
        (Some((_, debit)), Some((_, _, _, app_above))) ->
          when app_above is {
            None -> Some(False)
            Some(threshold) -> Some(debit > threshold)
          }
        _ -> None
      }
    _ -> Some(False)
  }
}

// ------------------------------------------------------------- authority ---

fn count_matching_keys(
  keys: List<VerificationKeyHash>,
  signers: List<VerificationKeyHash>,
) -> Int {
  list.foldl(
    keys,
    0,
    fn(k, acc) {
      if list.has(signers, k) {
        acc + 1
      } else {
        acc
      }
    },
  )
}

pub fn has_threshold(
  owners: Owners,
  signers: List<VerificationKeyHash>,
) -> Bool {
  is_valid_owners(owners) && count_matching_keys(owners.keys, signers) >= owners.threshold
}

pub fn verify_authority(
  s: State,
  action: Action,
  signers: List<VerificationKeyHash>,
) -> Bool {
  when action is {
    Pay { grant, merchant: _, asset: _, q: _, intent: _ } ->
      when find_grant(s.grants, grant) is {
        None -> False
        Some(g) -> {
          let delegate_ok = list.has(signers, g.key)
          let session_ok =
            when g.session_key is {
              None -> True
              Some(sk) -> list.has(signers, sk)
            }
          let approval_ok =
            when requires_approval(s, action) is {
              Some(True) -> has_threshold(s.settings.approval_owners, signers)
              Some(False) -> True
              None -> False
            }
          g.active && delegate_ok && session_ok && approval_ok
        }
      }
    Start { new_owners } ->
      when s.recovery is {
        None -> False
        Some(rec) ->
          has_threshold(rec.owners, signers) && has_threshold(
            new_owners,
            signers,
          )
      }
    Finish ->
      when (s.recovery, s.pending) is {
        (Some(rec), Some(pend)) ->
          has_threshold(rec.owners, signers) && has_threshold(
            pend.new_owners,
            signers,
          )
        _ -> False
      }
    Rotate { owners, recovery } -> {
      let existing_recovery_ok =
        if recovery == s.recovery {
          True
        } else {
          when s.recovery is {
            None -> True
            Some(old_rec) -> has_threshold(old_rec.owners, signers)
          }
        }
      has_threshold(s.owners, signers) && has_threshold(owners, signers) && existing_recovery_ok
    }
    _ -> has_threshold(s.owners, signers)
  }
}

// ------------------------------------------------------ counter updates ---

fn upsert_counter(
  counters: List<Counter>,
  updated: Counter,
) -> List<Counter> {
  let rest =
    list.filter(
      counters,
      fn(c) {
        !(c.scope == updated.scope && c.id == updated.id && c.asset == updated.asset && c.kind == updated.kind)
      },
    )
  [updated, ..rest]
}

fn check_single_cap(rule: Rule, debit: Int) -> Bool {
  when rule.single is {
    None -> True
    Some(cap) -> debit <= cap
  }
}

fn apply_lifetime_counter(
  counters: List<Counter>,
  scope: Int,
  id: ByteArray,
  rule: Rule,
  debit: Int,
) -> Option<List<Counter>> {
  let existing = find_counter(counters, scope, id, rule.asset, kind_life)
  let (prev_spent, prev_count) =
    when existing is {
      None -> (0, 0)
      Some(c) -> (c.spent, c.count)
    }
  let next_spent = prev_spent + debit
  let next_count = prev_count + 1
  let total_ok =
    when rule.total is {
      None -> True
      Some(lim) -> next_spent <= lim
    }
  let count_ok =
    when rule.count is {
      None -> True
      Some(lim) -> next_count <= lim
    }
  if is_uint(next_spent) && is_uint(next_count) && total_ok && count_ok {
    let next_c =
      Counter {
        scope,
        id,
        asset: rule.asset,
        kind: kind_life,
        index: 0,
        spent: next_spent,
        count: next_count,
      }
    Some(upsert_counter(counters, next_c))
  } else {
    None
  }
}

fn apply_window_counter(
  counters: List<Counter>,
  scope: Int,
  id: ByteArray,
  asset: Asset,
  w: Window,
  debit: Int,
  lower: Int,
  upper: Int,
) -> Option<List<Counter>> {
  when time.window_period_index(w, lower, upper) is {
    None -> None
    Some(idx) -> {
      let existing = find_counter(counters, scope, id, asset, w.kind)
      let base =
        when existing is {
          None -> Some((0, 0))
          Some(c) ->
            if idx < c.index {
              None
            } else if idx == c.index {
              Some((c.spent, c.count))
            } else {
              Some((0, 0))
            }
        }
      when base is {
        None -> None
        Some((prev_spent, prev_count)) -> {
          let next_spent = prev_spent + debit
          let next_count = prev_count + 1
          let cap_ok =
            when w.cap is {
              None -> True
              Some(lim) -> next_spent <= lim
            }
          let count_ok =
            when w.count is {
              None -> True
              Some(lim) -> next_count <= lim
            }
          if is_uint(next_spent) && is_uint(next_count) && cap_ok && count_ok {
            let next_c =
              Counter {
                scope,
                id,
                asset,
                kind: w.kind,
                index: idx,
                spent: next_spent,
                count: next_count,
              }
            Some(upsert_counter(counters, next_c))
          } else {
            None
          }
        }
      }
    }
  }
}

fn apply_windows_list(
  counters: List<Counter>,
  scope: Int,
  id: ByteArray,
  asset: Asset,
  windows: List<Window>,
  debit: Int,
  lower: Int,
  upper: Int,
) -> Option<List<Counter>> {
  when windows is {
    [] -> Some(counters)
    [w, ..rest] ->
      when
        apply_window_counter(
          counters,
          scope,
          id,
          asset,
          w,
          debit,
          lower,
          upper,
        )
      is {
        None -> None
        Some(next_cs) ->
          apply_windows_list(
            next_cs,
            scope,
            id,
            asset,
            rest,
            debit,
            lower,
            upper,
          )
      }
  }
}

pub fn apply_scope_counters(
  counters: List<Counter>,
  scope: Int,
  id: ByteArray,
  rule: Rule,
  debit: Int,
  lower: Int,
  upper: Int,
) -> Option<List<Counter>> {
  when apply_lifetime_counter(counters, scope, id, rule, debit) is {
    None -> None
    Some(cs1) ->
      apply_windows_list(
        cs1,
        scope,
        id,
        rule.asset,
        rule.windows,
        debit,
        lower,
        upper,
      )
  }
}

// -------------------------------------------------- remaining / available ---

fn remaining_for_rule(
  counters: List<Counter>,
  scope: Int,
  id: ByteArray,
  rule: Rule,
  lower: Int,
  upper: Int,
) -> Option<Int> {
  let life_c = find_counter(counters, scope, id, rule.asset, kind_life)
  let (life_spent, life_count) =
    when life_c is {
      None -> (0, 0)
      Some(c) -> (c.spent, c.count)
    }
  let life_count_exhausted =
    when rule.count is {
      None -> False
      Some(lim) -> life_count >= lim
    }
  if life_count_exhausted {
    Some(0)
  } else {
    let base_cap =
      when (rule.single, rule.total) is {
        (None, None) -> Some(max_uint)
        (Some(s), None) -> Some(s)
        (None, Some(t)) -> Some(max_int(0, t - life_spent))
        (Some(s), Some(t)) -> Some(min_int(s, max_int(0, t - life_spent)))
      }
    when base_cap is {
      None -> None
      Some(init_cap) ->
        list.foldl(
          rule.windows,
          Some(init_cap),
          fn(w, acc) {
            when acc is {
              None -> None
              Some(cur_min) ->
                when time.window_period_index(w, lower, upper) is {
                  None -> None
                  Some(idx) -> {
                    let wc =
                      find_counter(counters, scope, id, rule.asset, w.kind)
                    let eff =
                      when wc is {
                        None -> Some((0, 0))
                        Some(c) ->
                          if idx < c.index {
                            None
                          } else if idx == c.index {
                            Some((c.spent, c.count))
                          } else {
                            Some((0, 0))
                          }
                      }
                    when eff is {
                      None -> None
                      Some((w_spent, w_count)) -> {
                        let cnt_exhausted =
                          when w.count is {
                            None -> False
                            Some(lim) -> w_count >= lim
                          }
                        if cnt_exhausted {
                          Some(0)
                        } else {
                          when w.cap is {
                            None -> Some(cur_min)
                            Some(lim) ->
                              Some(min_int(cur_min, max_int(0, lim - w_spent)))
                          }
                        }
                      }
                    }
                  }
                }
            }
          },
        )
    }
  }
}

/// Available debit capacity for a specific (grant, merchant, asset) across all three scopes.
pub fn available_for(
  vault_id: ByteArray,
  s: State,
  grant_id: ByteArray,
  merchant_id: ByteArray,
  asset: Asset,
  lower: Int,
  upper: Int,
) -> Option<Int> {
  if !is_valid_state(vault_id, s) || !time.is_bounded_pay_interval(
    lower,
    upper,
  ) {
    None
  } else if s.paused || s.pending != None {
    Some(0)
  } else {
    when
      (
        find_balance(s.balances, asset),
        find_rule(s.settings.vault_rules, asset),
        find_grant(s.grants, grant_id),
        find_merchant(s.settings.merchants, merchant_id),
      )
    is {
      (Some(bal), Some(vr), Some(g), Some(m)) ->
        when (find_rule(g.rules, asset), find_rule(m.rules, asset)) is {
          (Some(gr), Some(mr)) ->
            if !g.active || lower < g.start || upper > g.end || list.has(
              s.settings.denied_addresses,
              m.address_data,
            ) || gr.single == None || gr.total == None || !time.hours_allowed(
              vr.hours,
              lower,
              upper,
            ) || !time.hours_allowed(gr.hours, lower, upper) || !time.hours_allowed(
              mr.hours,
              lower,
              upper,
            ) {
              Some(0)
            } else {
              when
                (
                  remaining_for_rule(
                    s.counters,
                    scope_vault,
                    vault_id,
                    vr,
                    lower,
                    upper,
                  ),
                  remaining_for_rule(
                    s.counters,
                    scope_grant,
                    g.id,
                    gr,
                    lower,
                    upper,
                  ),
                  remaining_for_rule(
                    s.counters,
                    scope_merchant,
                    m.id,
                    mr,
                    lower,
                    upper,
                  ),
                )
              is {
                (Some(rv), Some(rg), Some(rm)) ->
                  Some(min_int(bal.principal, min_int(rv, min_int(rg, rm))))
                _ -> Some(0)
              }
            }
          _ -> Some(0)
        }
      _ -> Some(0)
    }
  }
}

// -------------------------------------------------- configure invariants ---

fn windows_frozen(prev_ws: List<Window>, next_ws: List<Window>) -> Bool {
  list.all(
    prev_ws,
    fn(pw) {
      list.any(
        next_ws,
        fn(nw) {
          nw.kind == pw.kind && nw.anchor_ms == pw.anchor_ms && nw.length_ms == pw.length_ms
        },
      )
    },
  )
}

fn rules_frozen(prev_rs: List<Rule>, next_rs: List<Rule>) -> Bool {
  list.all(
    prev_rs,
    fn(pr) {
      when find_rule(next_rs, pr.asset) is {
        None -> False
        Some(nr) -> windows_frozen(pr.windows, nr.windows)
      }
    },
  )
}

fn fee_immutable(prev_f: Fee, next_f: Fee) -> Bool {
  and {
    next_f.bps == prev_f.bps,
    next_f.destination == prev_f.destination,
    list.all(
      prev_f.threshold_by_asset,
      fn(pt) {
        list.any(
          next_f.threshold_by_asset,
          fn(nt) { nt.asset == pt.asset && nt.threshold == pt.threshold },
        )
      },
    ),
  }
}

pub fn check_configure(
  prev: State,
  next_settings: Settings,
  next_grants: List<Grant>,
) -> Bool {
  let merchants_ok =
    list.all(
      prev.settings.merchants,
      fn(pm) {
        when find_merchant(next_settings.merchants, pm.id) is {
          None -> False
          Some(nm) ->
            nm.address_data == pm.address_data && rules_frozen(
              pm.rules,
              nm.rules,
            )
        }
      },
    )
  let grants_ok =
    list.all(
      prev.grants,
      fn(pg) {
        when find_grant(next_grants, pg.id) is {
          None -> False
          Some(ng) -> {
            let tomb_ok =
              if !pg.active {
                !ng.active && ng.key == pg.key && ng.session_key == pg.session_key
              } else {
                True
              }
            tomb_ok && rules_frozen(pg.rules, ng.rules)
          }
        }
      },
    )
  and {
    is_valid_settings(next_settings),
    is_valid_grants(next_grants, True),
    fee_immutable(prev.settings.fee, next_settings.fee),
    rules_frozen(prev.settings.vault_rules, next_settings.vault_rules),
    merchants_ok,
    grants_ok,
  }
}

// ------------------------------------------------------ state evaluator ---

fn update_balance_fund(
  balances: List<Balance>,
  asset: Asset,
  q: Int,
) -> Option<List<Balance>> {
  when find_balance(balances, asset) is {
    Some(b) -> {
      let next_p = b.principal + q
      if is_uint(next_p) {
        Some(
          list.map(
            balances,
            fn(item) {
              if item.asset == asset {
                Balance { ..item, principal: next_p }
              } else {
                item
              }
            },
          ),
        )
      } else {
        None
      }
    }
    None ->
      if list.length(balances) >= max_balances {
        None
      } else {
        let inserted = [Balance { asset, principal: q, accrued: 0 }, ..balances]
        Some(list.sort(inserted, fn(a, b) { compare_asset(a.asset, b.asset) }))
      }
  }
}

fn debit_balance_principal(
  balances: List<Balance>,
  asset: Asset,
  debit: Int,
  fee: Int,
) -> Option<List<Balance>> {
  when find_balance(balances, asset) is {
    None -> None
    Some(b) -> {
      let next_p = b.principal - debit
      let next_a = b.accrued + fee
      if next_p >= 0 && is_uint(next_a) {
        Some(
          list.map(
            balances,
            fn(item) {
              if item.asset == asset {
                Balance { asset, principal: next_p, accrued: next_a }
              } else {
                item
              }
            },
          ),
        )
      } else {
        None
      }
    }
  }
}

fn eval_pay(
  vault_id: ByteArray,
  s: State,
  grant_id: ByteArray,
  merchant_id: ByteArray,
  asset: Asset,
  q: Int,
  lower: Int,
  upper: Int,
) -> Option<State> {
  let next_nonce = s.nonce + 1
  if s.paused || !time.is_bounded_pay_interval(lower, upper) || !is_uint(
    next_nonce,
  ) {
    None
  } else {
    when
      (
        find_grant(s.grants, grant_id),
        find_merchant(s.settings.merchants, merchant_id),
        find_rule(s.settings.vault_rules, asset),
        compute_fee(s.settings.fee.bps, q),
      )
    is {
      (Some(g), Some(m), Some(vr), Some((fee, debit))) -> {
        let denied = list.has(s.settings.denied_addresses, m.address_data)
        when (find_rule(g.rules, asset), find_rule(m.rules, asset)) is {
          (Some(gr), Some(mr)) ->
            if !g.active || lower < g.start || upper > g.end || denied || gr.single == None || gr.total == None || !time.hours_allowed(
              vr.hours,
              lower,
              upper,
            ) || !time.hours_allowed(gr.hours, lower, upper) || !time.hours_allowed(
              mr.hours,
              lower,
              upper,
            ) || !check_single_cap(vr, debit) || !check_single_cap(gr, debit) || !check_single_cap(
              mr,
              debit,
            ) {
              None
            } else {
              when
                debit_balance_principal(s.balances, asset, debit, fee)
              is {
                None -> None
                Some(next_balances) ->
                  when
                    apply_scope_counters(
                      s.counters,
                      scope_vault,
                      vault_id,
                      vr,
                      debit,
                      lower,
                      upper,
                    )
                  is {
                    None -> None
                    Some(cs1) ->
                      when
                        apply_scope_counters(
                          cs1,
                          scope_grant,
                          g.id,
                          gr,
                          debit,
                          lower,
                          upper,
                        )
                      is {
                        None -> None
                        Some(cs2) ->
                          when
                            apply_scope_counters(
                              cs2,
                              scope_merchant,
                              m.id,
                              mr,
                              debit,
                              lower,
                              upper,
                            )
                          is {
                            None -> None
                            Some(cs3) -> {
                              let sorted_cs = sort_counters(cs3)
                              if list.length(sorted_cs) <= max_counters {
                                Some(
                                  State {
                                    ..s,
                                    nonce: next_nonce,
                                    balances: next_balances,
                                    counters: sorted_cs,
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
          _ -> None
        }
      }
      _ -> None
    }
  }
}

/// Evaluate pure state transition for (vault_id, state, action, lower, upper).
pub fn evaluate(
  vault_id: ByteArray,
  s: State,
  action: Action,
  lower: Int,
  upper: Int,
) -> Option<State> {
  if !is_valid_state(vault_id, s) || !time.is_valid_interval(lower, upper) {
    None
  } else {
    when s.pending is {
      Some(pend) ->
        when action is {
          Cancel -> {
            let next_v = s.version + 1
            let next_n = s.nonce + 1
            if is_uint(next_v) && is_uint(next_n) {
              Some(
                State {
                  ..s,
                  version: next_v,
                  nonce: next_n,
                  paused: False,
                  pending: None,
                },
              )
            } else {
              None
            }
          }
          Finish ->
            when s.recovery is {
              None -> None
              Some(rec) -> {
                let unlock_ms = pend.start_ms + rec.delay_ms
                let next_v = s.version + 1
                let next_n = s.nonce + 1
                if is_uint(unlock_ms) && lower >= unlock_ms && is_uint(next_v) && is_uint(
                  next_n,
                ) {
                  Some(
                    State {
                      ..s,
                      version: next_v,
                      nonce: next_n,
                      owners: pend.new_owners,
                      paused: False,
                      grants: list.map(
                        s.grants,
                        fn(g) { Grant { ..g, active: False } },
                      ),
                      pending: None,
                    },
                  )
                } else {
                  None
                }
              }
            }
          _ -> None
        }
      None ->
        when action is {
          Create -> {
            let clean_balances =
              list.all(s.balances, fn(b) { b.accrued == 0 })
            let clean_counters =
              list.all(
                s.counters,
                fn(c) { c.spent == 0 && c.count == 0 && c.index == 0 },
              )
            if s.version == 0 && s.nonce == 0 && !s.paused && clean_balances && clean_counters && is_valid_grants(
              s.grants,
              True,
            ) {
              Some(s)
            } else {
              None
            }
          }
          Fund { asset, q } -> {
            let next_n = s.nonce + 1
            if types.is_valid_asset(asset) && is_pos_uint(q) && is_uint(next_n) {
              when update_balance_fund(s.balances, asset, q) is {
                None -> None
                Some(next_bs) ->
                  Some(State { ..s, nonce: next_n, balances: next_bs })
              }
            } else {
              None
            }
          }
          Configure { settings, grants, paused } -> {
            let next_v = s.version + 1
            let next_n = s.nonce + 1
            if is_uint(next_v) && is_uint(next_n) && check_configure(
              s,
              settings,
              grants,
            ) {
              Some(
                State {
                  ..s,
                  version: next_v,
                  nonce: next_n,
                  paused,
                  settings,
                  grants,
                },
              )
            } else {
              None
            }
          }
          Pay { grant, merchant, asset, q, intent } ->
            if is_hash32(grant) && is_hash32(merchant) && types.is_valid_asset(
              asset,
            ) && is_pos_uint(q) && is_hash32(intent) {
              eval_pay(vault_id, s, grant, merchant, asset, q, lower, upper)
            } else {
              None
            }
          Withdraw { asset, q } -> {
            let next_n = s.nonce + 1
            if types.is_valid_asset(asset) && is_pos_uint(q) && is_uint(next_n) {
              when debit_balance_principal(s.balances, asset, q, 0) is {
                None -> None
                Some(next_bs) ->
                  Some(State { ..s, nonce: next_n, balances: next_bs })
              }
            } else {
              None
            }
          }
          Sweep { asset } -> {
            let next_n = s.nonce + 1
            if types.is_valid_asset(asset) && is_uint(next_n) {
              when find_balance(s.balances, asset) is {
                None -> None
                Some(b) -> {
                  let threshold_ok =
                    when
                      find_threshold(s.settings.fee.threshold_by_asset, asset)
                    is {
                      None -> b.accrued > 0
                      Some(th) -> b.accrued >= th && b.accrued > 0
                    }
                  if threshold_ok {
                    let next_bs =
                      list.map(
                        s.balances,
                        fn(item) {
                          if item.asset == asset {
                            Balance { ..item, accrued: 0 }
                          } else {
                            item
                          }
                        },
                      )
                    Some(State { ..s, nonce: next_n, balances: next_bs })
                  } else {
                    None
                  }
                }
              }
            } else {
              None
            }
          }
          Close -> {
            let next_n = s.nonce + 1
            if is_uint(next_n) {
              Some(
                State {
                  ..s,
                  nonce: next_n,
                  reserve: 0,
                  balances: list.map(
                    s.balances,
                    fn(b) { Balance { ..b, principal: 0, accrued: 0 } },
                  ),
                  grants: list.map(
                    s.grants,
                    fn(g) { Grant { ..g, active: False } },
                  ),
                },
              )
            } else {
              None
            }
          }
          Rotate { owners, recovery } -> {
            let next_v = s.version + 1
            let next_n = s.nonce + 1
            if is_uint(next_v) && is_uint(next_n) && is_valid_owners(owners) && is_valid_recovery(
              recovery,
            ) {
              Some(
                State {
                  ..s,
                  version: next_v,
                  nonce: next_n,
                  owners,
                  recovery,
                },
              )
            } else {
              None
            }
          }
          Start { new_owners } ->
            when s.recovery is {
              None -> None
              Some(_) -> {
                let next_v = s.version + 1
                let next_n = s.nonce + 1
                if is_uint(next_v) && is_uint(next_n) && is_valid_owners(
                  new_owners,
                ) {
                  Some(
                    State {
                      ..s,
                      version: next_v,
                      nonce: next_n,
                      paused: True,
                      pending: Some(
                        Pending { new_owners, start_ms: upper },
                      ),
                    },
                  )
                } else {
                  None
                }
              }
            }
          Cancel -> None
          Finish -> None
          Allocate { target_address, datum_hash, asset, q } -> {
            let next_n = s.nonce + 1
            if is_address_bytes(target_address) && is_hash32(datum_hash) && types.is_valid_asset(
              asset,
            ) && is_pos_uint(q) && is_uint(next_n) {
              when debit_balance_principal(s.balances, asset, q, 0) is {
                None -> None
                Some(next_bs) ->
                  Some(State { ..s, nonce: next_n, balances: next_bs })
              }
            } else {
              None
            }
          }
        }
    }
  }
}

/// Verify envelope version/nonce, reserve delta, authority signers, and exact state continuation (INV-04).
pub fn validate_continuation(
  vault_id: ByteArray,
  prev: State,
  env: Envelope,
  next: State,
  lower: Int,
  upper: Int,
  signers: List<VerificationKeyHash>,
) -> Bool {
  let reserve_ok =
    when env.action is {
      Fund { asset, q: _ } ->
        if env.reserve_increase == 0 {
          True
        } else {
          is_uint(env.reserve_increase) && asset == ada_asset()
        }
      _ -> env.reserve_increase == 0
    }
  let next_reserve = prev.reserve + env.reserve_increase
  and {
    env.version == prev.version,
    env.nonce == prev.nonce,
    reserve_ok,
    is_uint(next_reserve),
    verify_authority(prev, env.action, signers),
    when evaluate(vault_id, prev, env.action, lower, upper) is {
      None -> False
      Some(expected) -> {
        let expected_with_reserve =
          when env.action is {
            Close -> expected
            _ -> State { ..expected, reserve: next_reserve }
          }
        next == expected_with_reserve
      }
    },
  }
}
