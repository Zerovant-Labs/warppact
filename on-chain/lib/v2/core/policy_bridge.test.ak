//// Compares the policy rules v2/core enforces with the reference evaluator in
//// v2/policy/eval, on random limits, windows, times and payment sequences.

use aiken/collection/list
use cardano/address.{Address, VerificationKey}
use v2/core/policy_bridge
use v2/core/types.{
  AssetId, Balance, Counter, Fee, Grant, HourSpan, Merchant, Owners, Rule,
  Settings, VaultState, Window, ada_asset, is_well_formed_grants,
  is_well_formed_settings,
}
use v2/policy/eval
use v2/policy/types as pt
use warppact/testkit.{and_then, constant, int_between, list_of, map}

const vault: ByteArray =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const vault_id: ByteArray =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa00000000"

const owner: ByteArray =
  #"01010101010101010101010101010101010101010101010101010101"

const agent: ByteArray =
  #"02020202020202020202020202020202020202020202020202020202"

const session: ByteArray =
  #"03030303030303030303030303030303030303030303030303030303"

const grant_id: ByteArray =
  #"1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a"

const merchant_id: ByteArray =
  #"2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b"

// 2024-03-01T00:00:00Z, the start of a UTC day and month.
const t0: Int = 1709251200000

const hour_ms: Int = 3600000

type Step {
  /// Milliseconds since the previous payment.
  wait: Int,
  length: Int,
  q: Int,
}

type Scenario {
  state: VaultState,
  signers: List<ByteArray>,
  steps: List<Step>,
}

fn addr(key: ByteArray) -> Address {
  Address { payment_credential: VerificationKey(key), stake_credential: None }
}

fn pick(first: a, others: List<a>) -> Fuzzer<a> {
  let i <- map(int_between(0, list.length(others)))
  when list.at([first, ..others], i) is {
    Some(x) -> x
    None -> first
  }
}

fn window(kind: Int) -> Fuzzer<Window> {
  let cap <- and_then(pick(None, [Some(3000), Some(6000)]))
  let count <- and_then(pick(None, [Some(2), Some(3)]))
  let length <- map(pick(hour_ms, [5 * hour_ms, 100 * hour_ms]))
  let length_ms = if kind == 4 {
    length
  } else {
    0
  }
  Window { kind, anchor_ms: t0 - 7 * hour_ms, length_ms, cap, count }
}

fn rule(asset: AssetId) -> Fuzzer<Rule> {
  let single <- and_then(pick(Some(5000), [Some(2000), Some(1000)]))
  let total <- and_then(pick(Some(100000), [Some(5000)]))
  let count <- and_then(pick(None, [None, Some(2)]))
  let kinds <- and_then(
    pick([], [[1], [2], [3], [4], [1, 4], [2, 3], [1, 2, 3, 4]]),
  )
  let all_windows <- and_then(windows_of(kinds))
  let hours <- and_then(
    pick(
      [],
      [
        [],
        [HourSpan { start: 0, end: 12 }],
        [HourSpan { start: 2, end: 4 }, HourSpan { start: 9, end: 24 }],
      ],
    ),
  )
  let approval_above <- map(pick(None, [None, Some(1500)]))
  Rule {
    asset,
    single,
    total,
    count,
    windows: all_windows,
    hours,
    approval_above,
    max_network_fee: 1000000,
    max_attachment: 2000000,
    max_collateral: 5000000,
  }
}

fn windows_of(kinds: List<Int>) -> Fuzzer<List<Window>> {
  when kinds is {
    [] -> constant([])
    [k, ..rest] -> {
      let w <- and_then(window(k))
      let ws <- map(windows_of(rest))
      [w, ..ws]
    }
  }
}

fn step() -> Fuzzer<Step> {
  let wait <- and_then(
    pick(
      0,
      [
        hour_ms,
        5 * hour_ms,
        24 * hour_ms,
        170 * hour_ms,
        1234567,
        hour_ms - 1,
        12 * hour_ms - 1,
        17 * hour_ms - 30000,
        -24 * hour_ms,
      ],
    ),
  )
  let length <- and_then(pick(60000, [1, 120000]))
  let amount <- and_then(int_between(1, 2500))
  let q <- map(pick(amount, [amount, 1000, 1001, 1500, 1501, 2000, 2001]))
  Step { wait, length, q }
}

fn state(vr: Rule, gr: Rule, mr: Rule, bps: Int, start: Int) -> VaultState {
  let owners = Owners { threshold: 1, keys: [owner] }
  VaultState {
    version: 1,
    nonce: 1,
    owners,
    recovery: None,
    paused: False,
    reserve: 3000000,
    balances: [Balance { asset: ada_asset, principal: 1000000000, accrued: 0 }],
    settings: Settings {
      vault_rules: [vr],
      merchants: [
        Merchant { id: merchant_id, address_data: addr(agent), rules: [mr] },
      ],
      denied_addresses: [],
      fee: Fee { bps, destination: addr(owner), threshold_by_asset: [] },
      approval_owners: owners,
    },
    grants: [
      Grant {
        id: grant_id,
        key: agent,
        session_key: Some(session),
        start,
        end: t0 + 800 * hour_ms,
        active: True,
        rules: [gr],
      },
    ],
    counters: [],
    pending: None,
  }
}

fn scenario() -> Fuzzer<Scenario> {
  let vr <- and_then(rule(ada_asset))
  let gr <- and_then(rule(ada_asset))
  let mr <- and_then(rule(ada_asset))
  let bps <- and_then(pick(0, [0, 25, 100]))
  let start <- and_then(pick(t0, [t0, t0, t0 + hour_ms]))
  let signers <- and_then(
    pick(
      [agent, owner, session],
      [
        [agent, owner, session], [agent, session], [agent, session],
        [owner, agent], [owner, session],
      ],
    ),
  )
  let steps <- map(list_of(step(), 3))
  Scenario { state: state(vr, gr, mr, bps, start), signers, steps }
}

fn to_policy_state(s: VaultState) -> pt.State {
  pt.State {
    version: s.version,
    nonce: s.nonce,
    owners: policy_bridge.to_policy_owners(s.owners),
    recovery: None,
    paused: s.paused,
    reserve: s.reserve,
    balances: list.map(
      s.balances,
      fn(b) {
        pt.Balance {
          asset: policy_bridge.to_policy_asset(b.asset),
          principal: b.principal,
          accrued: b.accrued,
        }
      },
    ),
    settings: policy_bridge.to_policy_settings(s.settings),
    grants: list.map(s.grants, policy_bridge.to_policy_grant),
    counters: list.map(s.counters, policy_bridge.to_policy_counter),
    pending: None,
  }
}

/// What the reference evaluator and its authority check decide for one payment.
fn reference(
  s: VaultState,
  signers: List<ByteArray>,
  q: Int,
  lower: Int,
  upper: Int,
) -> Option<List<pt.Counter>> {
  let action = pt.Pay {
    grant: grant_id,
    merchant: merchant_id,
    asset: pt.ada_asset(),
    q,
    intent: grant_id,
  }
  let policy_state = to_policy_state(s)
  if eval.verify_authority(policy_state, action, signers) {
    when eval.evaluate(vault_id, policy_state, action, lower, upper) is {
      Some(next) -> Some(next.counters)
      None -> None
    }
  } else {
    None
  }
}

fn core_counters(
  s: VaultState,
  signers: List<ByteArray>,
  q: Int,
  lower: Int,
  upper: Int,
) -> List<Counter> {
  policy_bridge.authorize_pay(
    vault,
    s,
    grant_id,
    merchant_id,
    ada_asset,
    q,
    lower,
    upper,
    signers,
  ).6th
}

/// Walk the payments. While the reference allows them, core must return the
/// same counters. Returns the first payment the reference denies, if any.
fn run(
  s: VaultState,
  signers: List<ByteArray>,
  steps: List<Step>,
  now: Int,
) -> Option<(VaultState, Step, Int)> {
  when steps is {
    [] -> None
    [x, ..rest] -> {
      let lower = now + x.wait
      when reference(s, signers, x.q, lower, lower + x.length) is {
        None -> Some((s, x, lower))
        Some(expected) -> {
          let counters = core_counters(s, signers, x.q, lower, lower + x.length)
          expect list.map(counters, policy_bridge.to_policy_counter) == expected
          run(VaultState { ..s, counters }, signers, rest, lower)
        }
      }
    }
  }
}

test allowed_payments_match_reference(x via scenario()) {
  let Scenario { state, signers, steps } = x
  when run(state, signers, steps, t0) is {
    None -> True
    Some((_, denied, _)) -> denied.q > 0
  }
}

test payments_denied_by_reference_fail_in_core(x via scenario()) fail {
  let Scenario { state, signers, steps } = x
  expect Some((s, denied, lower)) = run(state, signers, steps, t0)
  core_counters(s, signers, denied.q, lower, lower + denied.length) != []
}

// --------------------------------------------------------------- configure ---

fn edit_rule(r: Rule) -> Fuzzer<Rule> {
  let other <- and_then(rule(r.asset))
  let hour <- and_then(int_between(0, 25))
  pick(
    r,
    [
      r,
      r,
      other,
      Rule { ..r, windows: other.windows },
      Rule { ..r, windows: [] },
      Rule { ..r, single: None },
      Rule { ..r, total: None },
      Rule { ..r, total: Some(7) },
      Rule { ..r, hours: [HourSpan { start: hour, end: 25 - hour }] },
      Rule {
        ..r,
        windows: [
          Window {
            kind: 4,
            anchor_ms: 0,
            length_ms: 3599999,
            cap: None,
            count: None,
          },
        ],
      },
      Rule {
        ..r,
        windows: [
          Window { kind: 1, anchor_ms: 0, length_ms: 5, cap: None, count: None },
        ],
      },
    ],
  )
}

fn edit_settings(s: Settings, vr: Rule, mr: Rule) -> Fuzzer<Settings> {
  expect [m] = s.merchants
  let base = Settings {
    ..s,
    vault_rules: [vr],
    merchants: [Merchant { ..m, rules: [mr] }],
  }
  let twin = Merchant { ..m, id: grant_id }
  pick(
    base,
    [
      base,
      base,
      base,
      Settings { ..base, merchants: [] },
      Settings { ..base, vault_rules: [] },
      Settings { ..base, merchants: [twin, ..base.merchants] },
      Settings {
        ..base,
        merchants: [
          Merchant { ..twin, address_data: addr(session) },
          ..base.merchants
        ],
      },
      Settings {
        ..base,
        merchants: [Merchant { ..m, address_data: addr(session) }],
      },
      Settings { ..base, fee: Fee { ..s.fee, bps: s.fee.bps + 1 } },
      Settings { ..base, fee: Fee { ..s.fee, destination: addr(session) } },
      Settings { ..base, denied_addresses: [addr(session)] },
    ],
  )
}

fn edit_grants(g: Grant, gr: Rule) -> Fuzzer<List<Grant>> {
  let base = Grant { ..g, rules: [gr] }
  pick(
    [base],
    [
      [base],
      [base],
      [],
      [Grant { ..base, active: False }],
      [Grant { ..base, active: True }],
      [Grant { ..base, key: owner }],
      [Grant { ..base, session_key: None }],
      [Grant { ..base, end: base.start }],
      [Grant { ..base, active: False, end: base.start }],
      [base, Grant { ..base, id: merchant_id }],
      [base, base],
    ],
  )
}

fn configuration() -> Fuzzer<(VaultState, Settings, List<Grant>)> {
  let x <- and_then(scenario())
  let active <- and_then(pick(True, [False]))
  expect [g0] = x.state.grants
  expect [vr] = x.state.settings.vault_rules
  expect [m] = x.state.settings.merchants
  expect [mr] = m.rules
  expect [gr] = g0.rules
  let g = Grant { ..g0, active }
  let vr2 <- and_then(edit_rule(vr))
  let mr2 <- and_then(edit_rule(mr))
  let gr2 <- and_then(edit_rule(gr))
  let settings <- and_then(edit_settings(x.state.settings, vr2, mr2))
  let grants <- map(edit_grants(g, gr2))
  (VaultState { ..x.state, grants: [g] }, settings, grants)
}

test configure_decisions_match_reference(x via configuration()) {
  let (s, settings, grants) = x
  let expected = and {
    is_well_formed_settings(settings),
    is_well_formed_grants(grants),
    eval.check_configure(
      to_policy_state(s),
      policy_bridge.to_policy_settings(settings),
      list.map(grants, policy_bridge.to_policy_grant),
    ),
  }
  policy_bridge.validate_configure(s.settings, s.grants, settings, grants) == expected
}
