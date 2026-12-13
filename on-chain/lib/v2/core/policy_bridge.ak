//// Bridge between WarpPact V2 core types and v2/policy/{eval,time}.
////
//// Enforces the v2/policy rules directly on core records. Translating every
//// record into v2/policy/types inside the script cost about 6 KB, which kept
//// v2/core above the 16384 byte transaction limit. The `to_policy_*`
//// converters below are used by tests only: they compare this module with the
//// reference evaluator in v2/policy/eval.

use aiken/cbor
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/primitive/bytearray
use cardano/address.{Address}
use cardano/assets.{PolicyId}
use contracts_library/smart_wallet/checks
use v2/core/types.{
  AssetId, AssetThreshold, Counter, Fee, Grant, HourSpan, Merchant, Owners, Rule,
  Settings, VaultState, Window, compare_counter_key, is_positive_uint,
  is_valid_grants, is_valid_settings, kind_day, kind_life, kind_month, kind_week,
}
use v2/policy/time
use v2/policy/types as pt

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

pub fn to_policy_grant(g: Grant) -> pt.Grant {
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

pub fn to_policy_counter(c: Counter) -> pt.Counter {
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

/// Period index of `t_ms` under a window admitted by `is_valid_settings` or
/// `is_valid_grants`, so kind and length are already known to be in range.
fn period_of(w: Window, t_ms: Int) -> Int {
  if w.kind == kind_day {
    time.day_index(t_ms)
  } else if w.kind == kind_week {
    time.week_index(t_ms)
  } else if w.kind == kind_month {
    time.month_index(t_ms)
  } else {
    ( t_ms - w.anchor_ms ) / w.length_ms
  }
}

/// True when `limit` is absent or `n` does not exceed it.
fn within(n: Int, limit: Option<Int>) -> Bool {
  when limit is {
    None -> True
    Some(lim) -> n <= lim
  }
}

/// One pending counter update together with the limits it must respect.
type Charge {
  scope: Int,
  id: ByteArray,
  kind: Int,
  index: Int,
  cap: Option<Int>,
  uses: Option<Int>,
}

/// Every update one rule asks for: the lifetime counter, then one per window.
/// Windows are stored in strictly ascending kind order, so the result is
/// already in canonical counter order. Fails when a window boundary falls
/// inside [lower, upper) or the single-payment limit or UTC hours forbid it.
fn charges_of(
  scope: Int,
  id: ByteArray,
  r: Rule,
  debit: Int,
  lower: Int,
  upper: Int,
  rest: List<Charge>,
) -> List<Charge> {
  expect within(debit, r.single)
  expect
    r.hours == [] || list.all(
      [lower, upper - 1],
      fn(t) {
        let hour = time.hour_of(t)
        list.any(r.hours, fn(h) { hour >= h.start && hour < h.end })
      },
    )
  [
    Charge { scope, id, kind: kind_life, index: 0, cap: r.total, uses: r.count },
    ..list.foldr(
      r.windows,
      rest,
      fn(w, acc) {
        let index = period_of(w, lower)
        expect lower >= w.anchor_ms && index == period_of(w, upper - 1)
        [
          Charge { scope, id, kind: w.kind, index, cap: w.cap, uses: w.count },
          ..acc
        ]
      },
    )
  ]
}

/// Apply ordered charges to ordered counters in one pass. A counter from an
/// older period restarts at zero; an index moving backwards fails.
fn charge_counters(
  counters: List<Counter>,
  charges: List<Charge>,
  asset: AssetId,
  debit: Int,
) -> List<Counter> {
  when charges is {
    [] -> counters
    [x, ..xs] -> {
      let settle = fn(spent, count, rest) {
        let next_spent = spent + debit
        let next_count = count + 1
        expect and {
            is_positive_uint(next_spent),
            is_positive_uint(next_count),
            within(next_spent, x.cap),
            within(next_count, x.uses),
          }
        [
          Counter {
            scope: x.scope,
            id: x.id,
            asset,
            kind: x.kind,
            index: x.index,
            spent: next_spent,
            count: next_count,
          },
          ..charge_counters(rest, xs, asset, debit)
        ]
      }
      when counters is {
        [] -> settle(0, 0, [])
        [c, ..cs] ->
          when
            compare_counter_key(
              Counter { ..c, index: 0 },
              Counter {
                scope: x.scope,
                id: x.id,
                asset,
                kind: x.kind,
                index: 0,
                spent: 0,
                count: 0,
              },
            )
          is {
            Less -> [c, ..charge_counters(cs, charges, asset, debit)]
            Greater -> settle(0, 0, counters)
            Equal ->
              if x.index == c.index {
                settle(c.spent, c.count, cs)
              } else {
                expect x.index > c.index
                settle(0, 0, cs)
              }
          }
      }
    }
  }
}

fn min_int(a: Int, b: Int) -> Int {
  if a <= b {
    a
  } else {
    b
  }
}

fn rule_for(rules: List<Rule>, asset: AssetId) -> Rule {
  expect Some(r) = list.find(rules, fn(r) { r.asset == asset })
  r
}

/// Enforce grant, merchant, window, UTC hour, cap, approval and counter rules
/// for a Pay. Fails on any denial, otherwise returns
/// (merchant_address, fee, debit, max_network_fee, max_attachment, counters).
/// `policy_bridge.test.ak` checks it against v2/policy/eval.evaluate on random input.
pub fn authorize_pay(
  own_policy: PolicyId,
  current: VaultState,
  grant_id: ByteArray,
  merchant_id: ByteArray,
  asset: AssetId,
  q: Int,
  lower: Int,
  upper: Int,
  signers: List<VerificationKeyHash>,
) -> (Address, Int, Int, Int, Int, List<Counter>) {
  let settings = current.settings
  expect Some(g) = list.find(current.grants, fn(g) { g.id == grant_id })
  expect Some(m) = list.find(settings.merchants, fn(m) { m.id == merchant_id })
  let vr = rule_for(settings.vault_rules, asset)
  let gr = rule_for(g.rules, asset)
  let mr = rule_for(m.rules, asset)
  let fee = q * settings.fee.bps / 10000
  let debit = q + fee
  expect and {
      !current.paused,
      current.pending == None,
      time.is_bounded_pay_interval(lower, upper),
      g.active,
      lower >= g.start,
      upper <= g.end,
      list.has(signers, g.key),
      when g.session_key is {
        None -> True
        Some(sk) -> list.has(signers, sk)
      },
      gr.single != None,
      gr.total != None,
      !list.has(settings.denied_addresses, m.address_data),
      or {
        and {
          within(debit, vr.approval_above),
          within(debit, gr.approval_above),
          within(debit, mr.approval_above),
        },
        checks.members_signed(
          settings.approval_owners.keys,
          settings.approval_owners.threshold,
          signers,
        ),
      },
    }
  let charges = charges_of(
    0,
    bytearray.concat(own_policy, #"00000000"),
    vr,
    debit,
    lower,
    upper,
    charges_of(
      1,
      g.id,
      gr,
      debit,
      lower,
      upper,
      charges_of(2, m.id, mr, debit, lower, upper, []),
    ),
  )
  let counters = charge_counters(current.counters, charges, asset, debit)
  expect list.length(counters) <= 60
  (
    m.address_data,
    fee,
    debit,
    min_int(vr.max_network_fee, min_int(gr.max_network_fee, mr.max_network_fee)),
    min_int(vr.max_attachment, min_int(gr.max_attachment, mr.max_attachment)),
    counters,
  )
}

fn windows_frozen(prev: List<Window>, next: List<Window>) -> Bool {
  list.all(
    prev,
    fn(p) {
      list.any(
        next,
        fn(n) {
          n.kind == p.kind && n.anchor_ms == p.anchor_ms && n.length_ms == p.length_ms
        },
      )
    },
  )
}

fn rules_frozen(prev: List<Rule>, next: List<Rule>) -> Bool {
  list.all(
    prev,
    fn(p) {
      list.any(
        next,
        fn(n) { n.asset == p.asset && windows_frozen(p.windows, n.windows) },
      )
    },
  )
}

/// Configure invariants: the next settings and grants are valid, and nothing a
/// counter or an earlier commitment refers to is dropped or redefined.
pub fn validate_configure(
  prev: Settings,
  prev_grants: List<Grant>,
  next: Settings,
  next_grants: List<Grant>,
) -> Bool {
  and {
    is_valid_settings(next),
    is_valid_grants(next_grants),
    next.fee.bps == prev.fee.bps,
    next.fee.destination == prev.fee.destination,
    list.all(
      prev.fee.threshold_by_asset,
      fn(t) { list.has(next.fee.threshold_by_asset, t) },
    ),
    rules_frozen(prev.vault_rules, next.vault_rules),
    list.all(
      prev.merchants,
      fn(p) {
        list.any(
          next.merchants,
          fn(n) {
            n.id == p.id && n.address_data == p.address_data && rules_frozen(
              p.rules,
              n.rules,
            )
          },
        )
      },
    ),
    list.all(
      prev_grants,
      fn(p) {
        list.any(
          next_grants,
          fn(n) {
            and {
              n.id == p.id,
              p.active || !n.active && n.key == p.key && n.session_key == p.session_key,
              rules_frozen(p.rules, n.rules),
            }
          },
        )
      },
    ),
  }
}
