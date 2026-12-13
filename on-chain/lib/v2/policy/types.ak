//// WarpPact V2 policy and state types matching shared/v2 and 04-FINANCIAL-PROTOCOL.

use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/primitive/bytearray
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference}

pub const max_uint: Int = 9223372036854775807

pub const max_interval_ms: Int = 120000

pub const day_ms: Int = 86400000

pub const week_ms: Int = 604800000

pub const week_monday_offset_ms: Int = 259200000

pub const min_custom_ms: Int = 3600000

pub const max_custom_ms: Int = 31622400000

pub const max_fee_bps: Int = 100

pub const max_owners: Int = 5

pub const max_balances: Int = 2

pub const max_rules: Int = 2

pub const max_windows: Int = 4

pub const max_hours: Int = 4

pub const max_merchants: Int = 3

pub const max_denied: Int = 8

pub const max_grants: Int = 2

pub const max_counters: Int = 60

pub const scope_vault: Int = 0

pub const scope_grant: Int = 1

pub const scope_merchant: Int = 2

pub const kind_life: Int = 0

pub const kind_day: Int = 1

pub const kind_week: Int = 2

pub const kind_month: Int = 3

pub const kind_custom: Int = 4

pub type Asset {
  policy: PolicyId,
  name: AssetName,
}

pub type Owners {
  threshold: Int,
  keys: List<VerificationKeyHash>,
}

pub type Recovery {
  owners: Owners,
  delay_ms: Int,
}

pub type Pending {
  new_owners: Owners,
  start_ms: Int,
}

pub type Balance {
  asset: Asset,
  principal: Int,
  accrued: Int,
}

pub type HourSpan {
  start: Int,
  end: Int,
}

pub type Window {
  kind: Int,
  anchor_ms: Int,
  length_ms: Int,
  cap: Option<Int>,
  count: Option<Int>,
}

pub type Rule {
  asset: Asset,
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

pub type Merchant {
  id: ByteArray,
  address_data: ByteArray,
  rules: List<Rule>,
}

pub type AssetThreshold {
  asset: Asset,
  threshold: Int,
}

pub type Fee {
  bps: Int,
  destination: ByteArray,
  threshold_by_asset: List<AssetThreshold>,
}

pub type Settings {
  vault_rules: List<Rule>,
  merchants: List<Merchant>,
  denied_addresses: List<ByteArray>,
  fee: Fee,
  approval_owners: Owners,
}

pub type Grant {
  id: ByteArray,
  key: VerificationKeyHash,
  session_key: Option<VerificationKeyHash>,
  start: Int,
  end: Int,
  active: Bool,
  rules: List<Rule>,
}

pub type Counter {
  scope: Int,
  id: ByteArray,
  asset: Asset,
  kind: Int,
  index: Int,
  spent: Int,
  count: Int,
}

pub type State {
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

pub type Action {
  Create
  Fund { asset: Asset, q: Int }
  Configure { settings: Settings, grants: List<Grant>, paused: Bool }
  Pay {
    grant: ByteArray,
    merchant: ByteArray,
    asset: Asset,
    q: Int,
    intent: ByteArray,
  }
  Withdraw { asset: Asset, q: Int }
  Sweep { asset: Asset }
  Close
  Rotate { owners: Owners, recovery: Option<Recovery> }
  Start { new_owners: Owners }
  Cancel
  Finish
  Allocate {
    target_address: ByteArray,
    datum_hash: ByteArray,
    asset: Asset,
    q: Int,
  }
}

pub type Envelope {
  ref: OutputReference,
  version: Int,
  nonce: Int,
  reserve_increase: Int,
  action: Action,
}

pub fn ada_asset() -> Asset {
  Asset { policy: #"", name: #"" }
}

pub fn vault_id_from_policy(policy: PolicyId) -> ByteArray {
  bytearray.concat(policy, #"00000000")
}

pub fn is_uint(n: Int) -> Bool {
  n >= 0 && n <= max_uint
}

pub fn is_pos_uint(n: Int) -> Bool {
  n >= 1 && n <= max_uint
}

pub fn is_opt_uint(v: Option<Int>) -> Bool {
  when v is {
    None -> True
    Some(n) -> is_uint(n)
  }
}

pub fn is_key_hash(k: ByteArray) -> Bool {
  bytearray.length(k) == 28
}

pub fn is_hash32(h: ByteArray) -> Bool {
  bytearray.length(h) == 32
}

pub fn is_address_bytes(a: ByteArray) -> Bool {
  let len = bytearray.length(a)
  len >= 29 && len <= 128
}

pub fn is_valid_asset(a: Asset) -> Bool {
  if a.policy == #"" {
    a.name == #""
  } else {
    bytearray.length(a.policy) == 28 && bytearray.length(a.name) <= 32
  }
}

pub fn all_unique(xs: List<a>) -> Bool {
  when xs is {
    [] -> True
    [head, ..tail] -> !list.has(tail, head) && all_unique(tail)
  }
}

pub fn all_unique_by(xs: List<a>, key_of: fn(a) -> k) -> Bool {
  when xs is {
    [] -> True
    [head, ..tail] -> {
      let k = key_of(head)
      !list.any(tail, fn(other) { key_of(other) == k }) && all_unique_by(
        tail,
        key_of,
      )
    }
  }
}
