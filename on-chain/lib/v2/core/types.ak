//// WarpPact Protocol V2 core types, canonical ordering, and field bounds.
////
//// Canonical specification: planning/v2/04-FINANCIAL-PROTOCOL.md and
//// blueprint/v2/registry.json. Record constructors are index 0 with fields in
//// listed order; Option uses Some=0, None=1; Bool uses False=0, True=1.

use aiken/cbor
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash, blake2b_256}
use aiken/primitive/bytearray
use cardano/address.{
  Address, Credential, Inline, Pointer, Script, StakeCredential, VerificationKey,
}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference}

/// Marker asset name: "WP2" (#"575032").
pub const marker_name: AssetName = #"575032"

/// Upper bound for every unsigned V2 integer: 2^63 - 1.
pub const max_uint: Int = 9223372036854775807

/// Maximum protocol fee basis points (opt-in 0..100).
pub const max_fee_bps: Int = 100

/// Seven days in milliseconds (default recovery delay reference).
pub const seven_days_ms: Int = 604800000

/// Counter scopes matching 04-FINANCIAL-PROTOCOL.md.
pub const scope_vault: Int = 0

pub const scope_grant: Int = 1

pub const scope_merchant: Int = 2

/// Counter and window kinds matching 04-FINANCIAL-PROTOCOL.md.
pub const kind_life: Int = 0

pub const kind_day: Int = 1

pub const kind_week: Int = 2

pub const kind_month: Int = 3

pub const kind_custom: Int = 4

/// Asset(policy, name0..32); ADA is empty pair (#"", #"").
pub type AssetId {
  policy: PolicyId,
  name: AssetName,
}

/// Canonical ADA asset identifier.
pub const ada_asset: AssetId = AssetId { policy: #"", name: #"" }

/// Owners(threshold, keys[1..5]).
pub type Owners {
  threshold: Int,
  keys: List<VerificationKeyHash>,
}

/// Recovery(owners, delayMs).
pub type Recovery {
  owners: Owners,
  delay_ms: Int,
}

/// Pending(newOwners, startMs).
pub type Pending {
  new_owners: Owners,
  start_ms: Int,
}

/// Balance(asset, principal, accrued).
pub type Balance {
  asset: AssetId,
  principal: Int,
  accrued: Int,
}

/// Window(kind, anchorMs, lengthMs, cap?, count?).
pub type Window {
  kind: Int,
  anchor_ms: Int,
  length_ms: Int,
  cap: Option<Int>,
  count: Option<Int>,
}

/// Ordered UTC hour span inside a Rule.
pub type HourSpan {
  start: Int,
  end: Int,
}

/// Rule(asset, single?, total?, count?, windows, hours, approvalAbove?,
/// maxNetworkFee, maxAttachment, maxCollateral).
pub type Rule {
  asset: AssetId,
  single: Option<Int>,
  total: Option<Int>,
  count: Option<Int>,
  windows: List<Window>,
  hours: List<HourSpan>,
  approval_above: Option<Int>,
  max_network_fee: Int,
  max_attachment: Int,
  max_collateral: Int,
}

/// Merchant(id32, addressData, rules).
pub type Merchant {
  id: ByteArray,
  address_data: Address,
  rules: List<Rule>,
}

/// Per-asset sweep threshold entry inside Fee.
pub type AssetThreshold {
  asset: AssetId,
  threshold: Int,
}

/// Fee(bps, destination, thresholdByAsset).
pub type Fee {
  bps: Int,
  destination: Address,
  threshold_by_asset: List<AssetThreshold>,
}

/// Settings(vaultRules, merchants, deniedAddresses, fee, approvalOwners).
pub type Settings {
  vault_rules: List<Rule>,
  merchants: List<Merchant>,
  denied_addresses: List<Address>,
  fee: Fee,
  approval_owners: Owners,
}

/// Grant(id32, key, sessionKey?, start, end, active, rules).
pub type Grant {
  id: ByteArray,
  key: VerificationKeyHash,
  session_key: Option<VerificationKeyHash>,
  start: Int,
  end: Int,
  active: Bool,
  rules: List<Rule>,
}

/// Counter(scope, id32, asset, kind, index, spent, count).
pub type Counter {
  scope: Int,
  id: ByteArray,
  asset: AssetId,
  kind: Int,
  index: Int,
  spent: Int,
  count: Int,
}

/// Inline vault datum: State(version, nonce, owners, recovery?, paused, reserve,
/// balances, settings, grants, counters, pending?).
pub type VaultState {
  version: Int,
  nonce: Int,
  owners: Owners,
  recovery: Option<Recovery>,
  paused: Bool,
  reserve: Int,
  balances: List<Balance>,
  settings: Settings,
  grants: List<Grant>,
  counters: List<Counter>,
  pending: Option<Pending>,
}

/// Protocol actions matching 04-FINANCIAL-PROTOCOL.md and
/// blueprint/v2/registry.json by exact zero-based constructor index:
/// Create(0), Fund(1), Configure(2), Pay(3), Withdraw(4), Sweep(5), Close(6),
/// Rotate(7), Start(8), Cancel(9), Finish(10), Allocate(11).
pub type Action {
  Create
  Fund { asset: AssetId, q: Int }
  Configure { settings: Settings, grants: List<Grant>, paused: Bool }
  Pay {
    grant: ByteArray,
    merchant: ByteArray,
    asset: AssetId,
    q: Int,
    intent: ByteArray,
  }
  Withdraw { asset: AssetId, q: Int }
  Sweep { asset: AssetId }
  Close
  Rotate { owners: Owners, recovery: Option<Recovery> }
  Start { new_owners: Owners }
  Cancel
  Finish
  Allocate {
    target_address: Address,
    datum_hash: ByteArray,
    asset: AssetId,
    q: Int,
  }
}

/// Spend envelope(ref, version, nonce, reserveIncrease, action).
pub type SpendEnvelope {
  ref: OutputReference,
  version: Int,
  nonce: Int,
  reserve_increase: Int,
  action: Action,
}

/// True when `n` is an unsigned integer in [0, 2^63 - 1].
pub fn is_uint(n: Int) -> Bool {
  n >= 0 && n <= max_uint
}

/// True when `n` is a positive unsigned integer in [1, 2^63 - 1].
pub fn is_positive_uint(n: Int) -> Bool {
  n > 0 && n <= max_uint
}

/// True when `opt` is None or Some(uint).
pub fn is_uint_opt(opt: Option<Int>) -> Bool {
  when opt is {
    None -> True
    Some(n) -> is_uint(n)
  }
}

/// True when `b` is a 28-byte verification key hash or policy id.
pub fn is_hash28(b: ByteArray) -> Bool {
  bytearray.length(b) == 28
}

/// True when `b` is a 32-byte digest / identifier.
pub fn is_hash32(b: ByteArray) -> Bool {
  bytearray.length(b) == 32
}

/// True when `a` is either ADA (#"", #"") or a 28-byte policy with <= 32-byte name.
pub fn is_valid_asset(a: AssetId) -> Bool {
  if a.policy == #"" {
    a.name == #""
  } else {
    is_hash28(a.policy) && bytearray.length(a.name) <= 32
  }
}

/// True when a Credential carries a valid 28-byte hash.
pub fn is_valid_credential(c: Credential) -> Bool {
  when c is {
    VerificationKey(k) -> is_hash28(k)
    Script(s) -> is_hash28(s)
  }
}

/// True when a StakeCredential is well-formed.
pub fn is_valid_stake_credential(sc: StakeCredential) -> Bool {
  when sc is {
    Inline(c) -> is_valid_credential(c)
    Pointer { slot_number, transaction_index, certificate_index } -> and {
        is_uint(slot_number),
        is_uint(transaction_index),
        is_uint(certificate_index),
      }
  }
}

/// True when an Address has valid payment and optional stake credentials.
pub fn is_valid_address(addr: Address) -> Bool {
  let stake_ok = when addr.stake_credential is {
    None -> True
    Some(sc) -> is_valid_stake_credential(sc)
  }
  is_valid_credential(addr.payment_credential) && stake_ok
}

/// Deterministic comparison of two Ints.
pub fn compare_int(a: Int, b: Int) -> Ordering {
  if a < b {
    Less
  } else if a > b {
    Greater
  } else {
    Equal
  }
}

/// Deterministic comparison of two AssetIds by (policy, name).
pub fn compare_asset(a: AssetId, b: AssetId) -> Ordering {
  when bytearray.compare(a.policy, b.policy) is {
    Equal -> bytearray.compare(a.name, b.name)
    ord -> ord
  }
}

/// Deterministic comparison of Credentials: VerificationKey < Script, then bytes.
pub fn compare_credential(a: Credential, b: Credential) -> Ordering {
  when (a, b) is {
    (VerificationKey(ka), VerificationKey(kb)) -> bytearray.compare(ka, kb)
    (VerificationKey(_), Script(_)) -> Less
    (Script(_), VerificationKey(_)) -> Greater
    (Script(sa), Script(sb)) -> bytearray.compare(sa, sb)
  }
}

fn compare_stake_credential(a: StakeCredential, b: StakeCredential) -> Ordering {
  when (a, b) is {
    (Inline(ca), Inline(cb)) -> compare_credential(ca, cb)
    (Inline(_), Pointer { .. }) -> Less
    (Pointer { .. }, Inline(_)) -> Greater
    (
      Pointer { slot_number: s1, transaction_index: t1, certificate_index: c1 },
      Pointer { slot_number: s2, transaction_index: t2, certificate_index: c2 },
    ) ->
      when compare_int(s1, s2) is {
        Equal ->
          when compare_int(t1, t2) is {
            Equal -> compare_int(c1, c2)
            ord -> ord
          }
        ord -> ord
      }
  }
}

fn compare_opt_stake(
  a: Option<StakeCredential>,
  b: Option<StakeCredential>,
) -> Ordering {
  when (a, b) is {
    (Some(sa), Some(sb)) -> compare_stake_credential(sa, sb)
    (Some(_), None) -> Less
    (None, Some(_)) -> Greater
    (None, None) -> Equal
  }
}

/// Deterministic comparison of two Addresses.
pub fn compare_address(a: Address, b: Address) -> Ordering {
  when compare_credential(a.payment_credential, b.payment_credential) is {
    Equal -> compare_opt_stake(a.stake_credential, b.stake_credential)
    ord -> ord
  }
}

/// Deterministic comparison of two Counter keys (scope, id, asset, kind, index).
pub fn compare_counter_key(a: Counter, b: Counter) -> Ordering {
  when compare_int(a.scope, b.scope) is {
    Equal ->
      when bytearray.compare(a.id, b.id) is {
        Equal ->
          when compare_asset(a.asset, b.asset) is {
            Equal ->
              when compare_int(a.kind, b.kind) is {
                Equal -> compare_int(a.index, b.index)
                ord -> ord
              }
            ord -> ord
          }
        ord -> ord
      }
    ord -> ord
  }
}

/// True when every element satisfies `valid` and consecutive elements satisfy `cmp(a, b) == Less`.
pub fn is_unique_sorted(
  xs: List<a>,
  valid: fn(a) -> Bool,
  cmp: fn(a, a) -> Ordering,
) -> Bool {
  when xs is {
    [] -> True
    [x] -> valid(x)
    [x, y, ..rest] ->
      valid(x) && cmp(x, y) == Less && is_unique_sorted([y, ..rest], valid, cmp)
  }
}

/// True when `o` has 1..5 unique sorted 28-byte keys and 1 <= threshold <= len(keys).
pub fn is_well_formed_owners(o: Owners) -> Bool {
  let len = list.length(o.keys)
  and {
    len >= 1,
    len <= 5,
    o.threshold >= 1,
    o.threshold <= len,
    is_unique_sorted(o.keys, is_hash28, bytearray.compare),
  }
}

/// Canonical Blake2b-256 digest of `Owners` encoded as Plutus Data CBOR.
pub fn owners_hash(o: Owners) -> ByteArray {
  let raw: Data = o
  blake2b_256(cbor.serialise(raw))
}

pub fn is_well_formed_recovery(r: Recovery) -> Bool {
  is_well_formed_owners(r.owners) && is_positive_uint(r.delay_ms)
}

pub fn is_well_formed_recovery_opt(opt: Option<Recovery>) -> Bool {
  when opt is {
    None -> True
    Some(r) -> is_well_formed_recovery(r)
  }
}

pub fn is_well_formed_pending(p: Pending) -> Bool {
  is_well_formed_owners(p.new_owners) && is_uint(p.start_ms)
}

pub fn is_well_formed_pending_opt(opt: Option<Pending>) -> Bool {
  when opt is {
    None -> True
    Some(p) -> is_well_formed_pending(p)
  }
}

pub fn is_well_formed_balance(b: Balance) -> Bool {
  and {
    is_valid_asset(b.asset),
    is_uint(b.principal),
    is_uint(b.accrued),
  }
}

pub fn is_well_formed_balances(bs: List<Balance>) -> Bool {
  let len = list.length(bs)
  and {
    len >= 1,
    len <= 2,
    is_unique_sorted(
      bs,
      is_well_formed_balance,
      fn(a, b) { compare_asset(a.asset, b.asset) },
    ),
  }
}

pub fn is_well_formed_window(w: Window) -> Bool {
  and {
    w.kind >= kind_day,
    w.kind <= kind_custom,
    is_uint(w.anchor_ms),
    is_uint(w.length_ms),
    is_uint_opt(w.cap),
    is_uint_opt(w.count),
  }
}

pub fn is_well_formed_hour_span(h: HourSpan) -> Bool {
  is_uint(h.start) && is_uint(h.end) && h.start <= h.end
}

pub fn is_well_formed_rule(r: Rule) -> Bool {
  and {
    is_valid_asset(r.asset),
    is_uint_opt(r.single),
    is_uint_opt(r.total),
    is_uint_opt(r.count),
    list.length(r.windows) <= 4,
    is_unique_sorted(
      r.windows,
      is_well_formed_window,
      fn(a, b) { compare_int(a.kind, b.kind) },
    ),
    list.length(r.hours) <= 4,
    is_unique_sorted(
      r.hours,
      is_well_formed_hour_span,
      fn(a, b) {
        when compare_int(a.start, b.start) is {
          Equal -> compare_int(a.end, b.end)
          ord -> ord
        }
      },
    ),
    is_uint_opt(r.approval_above),
    is_uint(r.max_network_fee),
    is_uint(r.max_attachment),
    is_uint(r.max_collateral),
  }
}

pub fn is_well_formed_rules(rs: List<Rule>) -> Bool {
  list.length(rs) <= 2 && is_unique_sorted(
    rs,
    is_well_formed_rule,
    fn(a, b) { compare_asset(a.asset, b.asset) },
  )
}

pub fn is_well_formed_merchant(m: Merchant) -> Bool {
  and {
    is_hash32(m.id),
    is_valid_address(m.address_data),
    is_well_formed_rules(m.rules),
  }
}

pub fn is_well_formed_threshold(t: AssetThreshold) -> Bool {
  is_valid_asset(t.asset) && is_positive_uint(t.threshold)
}

pub fn is_well_formed_fee(f: Fee) -> Bool {
  and {
    f.bps >= 0,
    f.bps <= max_fee_bps,
    is_valid_address(f.destination),
    list.length(f.threshold_by_asset) <= 2,
    is_unique_sorted(
      f.threshold_by_asset,
      is_well_formed_threshold,
      fn(a, b) { compare_asset(a.asset, b.asset) },
    ),
  }
}

pub fn is_well_formed_settings(s: Settings) -> Bool {
  and {
    is_well_formed_rules(s.vault_rules),
    list.length(s.merchants) <= 3,
    is_unique_sorted(
      s.merchants,
      is_well_formed_merchant,
      fn(a, b) { bytearray.compare(a.id, b.id) },
    ),
    list.length(s.denied_addresses) <= 8,
    is_unique_sorted(s.denied_addresses, is_valid_address, compare_address),
    is_well_formed_fee(s.fee),
    is_well_formed_owners(s.approval_owners),
  }
}

pub fn is_well_formed_grant(g: Grant) -> Bool {
  let session_ok = when g.session_key is {
    None -> True
    Some(k) -> is_hash28(k)
  }
  and {
    is_hash32(g.id),
    is_hash28(g.key),
    session_ok,
    is_uint(g.start),
    is_uint(g.end),
    g.start <= g.end,
    is_well_formed_rules(g.rules),
  }
}

pub fn is_well_formed_grants(gs: List<Grant>) -> Bool {
  list.length(gs) <= 2 && is_unique_sorted(
    gs,
    is_well_formed_grant,
    fn(a, b) { bytearray.compare(a.id, b.id) },
  )
}

pub fn is_well_formed_counter(c: Counter) -> Bool {
  and {
    c.scope >= scope_vault,
    c.scope <= scope_merchant,
    is_hash32(c.id),
    is_valid_asset(c.asset),
    c.kind >= kind_life,
    c.kind <= kind_custom,
    is_uint(c.index),
    is_uint(c.spent),
    is_uint(c.count),
  }
}

pub fn is_well_formed_counters(cs: List<Counter>) -> Bool {
  list.length(cs) <= 60 && is_unique_sorted(
    cs,
    is_well_formed_counter,
    compare_counter_key,
  )
}

/// True when every field of VaultState obeys V2 bounds and canonical sorting.
pub fn is_well_formed_state(s: VaultState) -> Bool {
  and {
    is_uint(s.version),
    is_uint(s.nonce),
    is_well_formed_owners(s.owners),
    is_well_formed_recovery_opt(s.recovery),
    is_uint(s.reserve),
    is_well_formed_balances(s.balances),
    is_well_formed_settings(s.settings),
    is_well_formed_grants(s.grants),
    is_well_formed_counters(s.counters),
    is_well_formed_pending_opt(s.pending),
  }
}

/// Rule bounds a vault accepts from its owners: hour spans are non-empty and
/// inside one UTC day, and window lengths fit their kind. Applied on top of
/// `is_well_formed_rules`.
fn rules_in_bounds(rs: List<Rule>) -> Bool {
  list.all(
    rs,
    fn(r) {
      list.all(r.hours, fn(h) { h.start < h.end && h.end <= 24 }) && list.all(
        r.windows,
        fn(w) {
          if w.kind == kind_day {
            w.length_ms == 0 || w.length_ms == 86400000
          } else if w.kind == kind_week {
            w.length_ms == 0 || w.length_ms == 604800000
          } else if w.kind == kind_month {
            True
          } else {
            w.length_ms >= 3600000 && w.length_ms <= 31622400000
          }
        },
      )
    },
  )
}

/// Settings accepted at Create and Configure.
pub fn is_valid_settings(s: Settings) -> Bool {
  and {
    is_well_formed_settings(s),
    rules_in_bounds(s.vault_rules),
    list.all(s.merchants, fn(m) { rules_in_bounds(m.rules) }),
    list.length(list.unique(list.map(s.merchants, fn(m) { m.address_data }))) == list.length(
      s.merchants,
    ),
  }
}

/// Grants accepted at Configure: every rule has finite single and lifetime
/// limits, and an active grant has a non-empty interval.
pub fn is_valid_grants(gs: List<Grant>) -> Bool {
  is_well_formed_grants(gs) && list.all(
    gs,
    fn(g) {
      and {
        !g.active || g.start < g.end,
        rules_in_bounds(g.rules),
        list.all(g.rules, fn(r) { r.single != None && r.total != None }),
      }
    },
  )
}
