//// WarpPact Protocol V2 core validator: one Plutus V3 multi-purpose script
//// per vault, parameterized in exact order by (genesis32, seed, initialOwnersHash32).
////
//// Mint redeemer uses Action indices Create(0) and Close(6).
//// Spend redeemer uses SpendEnvelope(ref, version, nonce, reserveIncrease, action).
//// All other script purposes are rejected.

use aiken/cbor
use aiken/collection/list
use aiken/interval.{Finite, Interval, IntervalBound}
use aiken/primitive/bytearray
use cardano/address.{Address, Script, VerificationKey as KeyCredential}
use cardano/assets.{PolicyId, from_asset, from_lovelace}
use cardano/certificate.{RegisterCredential}
use cardano/script_context.{Publishing, ScriptContext, Withdrawing}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Spend, Transaction,
  Withdraw, placeholder,
}
use v2/core/guard_hash.{guard_hash}
use v2/core/identity
use v2/core/transition
use v2/core/types.{
  Action, AssetId, Balance, Close, Counter, Create, Fee, Fund, Grant, HourSpan,
  Merchant, Owners, Pay, Rule, Settings, SpendEnvelope, VaultState, Window,
  ada_asset, marker_name, owners_hash,
}

validator core(
  genesis32: ByteArray,
  seed: OutputReference,
  initial_owners_hash32: ByteArray,
) {
  mint(redeemer: Action, own_policy: PolicyId, tx: Transaction) {
    when redeemer is {
      Create ->
        identity.validate_create(
          genesis32,
          seed,
          initial_owners_hash32,
          own_policy,
          tx,
        )
      Close -> identity.validate_destroy(own_policy, tx)
      _ -> False
    }
  }

  spend(
    datum: Option<VaultState>,
    envelope: SpendEnvelope,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    transition.validate_spend(genesis32, datum, envelope, own_ref, tx)
  }

  else(_) {
    fail
  }
}

// ------------------------------------------------ direct validator smoke ---

const test_genesis: ByteArray =
  #"9999999999999999999999999999999999999999999999999999999999999999"

const test_owner: ByteArray =
  #"11111111111111111111111111111111111111111111111111111111"

const test_policy: ByteArray =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const test_seed_tx: ByteArray =
  #"4444444444444444444444444444444444444444444444444444444444444444"

fn test_seed() -> OutputReference {
  OutputReference { transaction_id: test_seed_tx, output_index: 0 }
}

fn test_own_ref() -> OutputReference {
  OutputReference { transaction_id: test_genesis, output_index: 0 }
}

fn test_owners() -> Owners {
  Owners { threshold: 1, keys: [test_owner] }
}

fn test_state(nonce: Int, principal: Int) -> VaultState {
  let owner_addr = Address {
    payment_credential: KeyCredential(test_owner),
    stake_credential: None,
  }
  VaultState {
    version: 0,
    nonce,
    owners: test_owners(),
    recovery: None,
    paused: False,
    reserve: 2000000,
    balances: [Balance { asset: ada_asset, principal, accrued: 0 }],
    settings: Settings {
      vault_rules: [],
      merchants: [],
      denied_addresses: [],
      fee: Fee { bps: 0, destination: owner_addr, threshold_by_asset: [] },
      approval_owners: test_owners(),
    },
    grants: [],
    counters: [],
    pending: None,
  }
}

fn test_vault_out(st: VaultState) -> Output {
  let raw: Data = st
  Output {
    address: identity.account_address(test_policy),
    value: identity.expected_value(test_policy, st),
    datum: InlineDatum(raw),
    reference_script: None,
  }
}

test core_mint_create_ok() {
  let st = test_state(0, 10000000)
  let vault: Data = test_policy
  let tx = Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: test_seed(),
        output: Output {
          address: identity.owner_address(test_owner),
          value: from_lovelace(20000000),
          datum: NoDatum,
          reference_script: None,
        },
      },
    ],
    outputs: [test_vault_out(st)],
    mint: from_asset(test_policy, marker_name, 1),
    extra_signatories: [test_owner],
    withdrawals: [Pair(Script(guard_hash), 0)],
    redeemers: [Pair(Withdraw(Script(guard_hash)), vault)],
  }
  core.mint(
    test_genesis,
    test_seed(),
    owners_hash(test_owners()),
    Create,
    test_policy,
    tx,
  )
}

test core_mint_rejects_fund_action() {
  let tx = Transaction {
    ..placeholder,
    mint: from_asset(test_policy, marker_name, 1),
    extra_signatories: [test_owner],
  }
  !core.mint(
    test_genesis,
    test_seed(),
    owners_hash(test_owners()),
    Fund { asset: ada_asset, q: 1000000 },
    test_policy,
    tx,
  )
}

test core_spend_fund_ok() {
  let st0 = test_state(0, 10000000)
  let st1 = test_state(1, 15000000)
  let tx = Transaction {
    ..placeholder,
    inputs: [
      Input { output_reference: test_own_ref(), output: test_vault_out(st0) },
    ],
    outputs: [test_vault_out(st1)],
    extra_signatories: [test_owner],
  }
  let env = SpendEnvelope {
    ref: test_own_ref(),
    version: 0,
    nonce: 0,
    reserve_increase: 0,
    action: Fund { asset: ada_asset, q: 5000000 },
  }
  core.spend(
    test_genesis,
    test_seed(),
    owners_hash(test_owners()),
    Some(st0),
    env,
    test_own_ref(),
    tx,
  )
}

test core_mint_and_spend_close_ok() {
  let st0 = test_state(0, 10000000)
  let env = SpendEnvelope {
    ref: test_own_ref(),
    version: 0,
    nonce: 0,
    reserve_increase: 0,
    action: Close,
  }
  let env_raw: Data = env
  let tx = Transaction {
    ..placeholder,
    inputs: [
      Input { output_reference: test_own_ref(), output: test_vault_out(st0) },
    ],
    outputs: [
      Output {
        address: identity.owner_address(test_owner),
        value: from_lovelace(12000000),
        datum: NoDatum,
        reference_script: None,
      },
    ],
    mint: from_asset(test_policy, marker_name, -1),
    extra_signatories: [test_owner],
    redeemers: [Pair(Spend(test_own_ref()), env_raw)],
  }
  let oh = owners_hash(test_owners())
  core.mint(test_genesis, test_seed(), oh, Close, test_policy, tx) && core.spend(
    test_genesis,
    test_seed(),
    oh,
    Some(st0),
    env,
    test_own_ref(),
    tx,
  )
}

test core_spend_rejects_missing_datum() fail {
  let st0 = test_state(0, 10000000)
  let st1 = test_state(1, 15000000)
  let tx = Transaction {
    ..placeholder,
    inputs: [
      Input { output_reference: test_own_ref(), output: test_vault_out(st0) },
    ],
    outputs: [test_vault_out(st1)],
    extra_signatories: [test_owner],
  }
  let env = SpendEnvelope {
    ref: test_own_ref(),
    version: 0,
    nonce: 0,
    reserve_increase: 0,
    action: Fund { asset: ada_asset, q: 5000000 },
  }
  core.spend(
    test_genesis,
    test_seed(),
    owners_hash(test_owners()),
    None,
    env,
    test_own_ref(),
    tx,
  )
}

test core_rejects_withdraw_purpose() fail {
  let raw: Data = Void
  core.else(
    test_genesis,
    test_seed(),
    test_genesis,
    ScriptContext {
      transaction: placeholder,
      redeemer: raw,
      info: Withdrawing(KeyCredential(test_owner)),
    },
  )
}

test core_rejects_publish_purpose() fail {
  let raw: Data = Void
  core.else(
    test_genesis,
    test_seed(),
    test_genesis,
    ScriptContext {
      transaction: placeholder,
      redeemer: raw,
      info: Publishing {
        at: 0,
        certificate: RegisterCredential {
          credential: KeyCredential(test_owner),
          deposit: Never,
        },
      },
    },
  )
}

test m03b_core_spend_worst_admission_ok() {
  let k2: ByteArray = #"22222222222222222222222222222222222222222222222222222222"
  let k3: ByteArray = #"33333333333333333333333333333333333333333333333333333333"
  let k4: ByteArray = #"44444444444444444444444444444444444444444444444444444444"
  let fp: ByteArray = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  let usdm = AssetId { policy: fp, name: #"5553444d" }
  let g1: ByteArray = #"5151515151515151515151515151515151515151515151515151515151515151"
  let g2: ByteArray = #"5252525252525252525252525252525252525252525252525252525252525252"
  let m1: ByteArray = #"6161616161616161616161616161616161616161616161616161616161616161"
  let m2: ByteArray = #"6262626262626262626262626262626262626262626262626262626262626262"
  let m3: ByteArray = #"6363636363636363636363636363636363636363636363636363636363636363"
  let intent1: ByteArray = #"7171717171717171717171717171717171717171717171717171717171717171"
  let ka = fn(k) {
    Address { payment_credential: KeyCredential(k), stake_credential: None }
  }
  let wins = [
    Window {
      kind: 1,
      anchor_ms: 0,
      length_ms: 86400000,
      cap: Some(5000000),
      count: Some(5),
    },
    Window {
      kind: 2,
      anchor_ms: 0,
      length_ms: 604800000,
      cap: Some(20000000),
      count: Some(20),
    },
    Window {
      kind: 3,
      anchor_ms: 0,
      length_ms: 2592000000,
      cap: Some(50000000),
      count: Some(50),
    },
    Window {
      kind: 4,
      anchor_ms: 1700000000000,
      length_ms: 380000000,
      cap: Some(15000000),
      count: Some(15),
    },
  ]
  let hrs = [
    HourSpan { start: 0, end: 6 },
    HourSpan { start: 8, end: 12 },
    HourSpan { start: 13, end: 18 },
    HourSpan { start: 19, end: 24 },
  ]
  let mk_rule = fn(asset) {
    Rule {
      asset,
      single: Some(4000000),
      total: Some(80000000),
      count: Some(80),
      windows: wins,
      hours: hrs,
      approval_above: Some(5000000),
      max_network_fee: 1000000,
      max_attachment: 2000000,
      max_collateral: 5000000,
    }
  }
  let rules = [mk_rule(ada_asset), mk_rule(usdm)]
  let vid = identity.vault_id(test_policy)
  let mk_sc = fn(sc, id, asset, sp, cnt) {
    [
      Counter { scope: sc, id, asset, kind: 0, index: 0, spent: sp, count: cnt },
      Counter {
        scope: sc,
        id,
        asset,
        kind: 1,
        index: 19783,
        spent: sp,
        count: cnt,
      },
      Counter {
        scope: sc,
        id,
        asset,
        kind: 2,
        index: 2826,
        spent: sp,
        count: cnt,
      },
      Counter {
        scope: sc,
        id,
        asset,
        kind: 3,
        index: 24290,
        spent: sp,
        count: cnt,
      },
      Counter {
        scope: sc,
        id,
        asset,
        kind: 4,
        index: 24,
        spent: sp,
        count: cnt,
      },
    ]
  }
  let mk_pair = fn(sc, id, sp_ada, cnt_ada) {
    list.concat(
      mk_sc(sc, id, ada_asset, sp_ada, cnt_ada),
      mk_sc(sc, id, usdm, 1000, 1),
    )
  }
  let pre_c = list.concat(
    mk_pair(0, vid, 1000, 1),
    list.concat(
      mk_pair(1, g1, 1000, 1),
      list.concat(
        mk_pair(1, g2, 1000, 1),
        list.concat(
          mk_pair(2, m1, 1000, 1),
          list.concat(mk_pair(2, m2, 1000, 1), mk_pair(2, m3, 1000, 1)),
        ),
      ),
    ),
  )
  let post_c = list.concat(
    mk_pair(0, vid, 2006000, 2),
    list.concat(
      mk_pair(1, g1, 2006000, 2),
      list.concat(
        mk_pair(1, g2, 1000, 1),
        list.concat(
          mk_pair(2, m1, 2006000, 2),
          list.concat(mk_pair(2, m2, 1000, 1), mk_pair(2, m3, 1000, 1)),
        ),
      ),
    ),
  )
  let base_owners = test_owners()
  let settings = Settings {
    vault_rules: rules,
    merchants: [
      Merchant { id: m1, address_data: ka(k2), rules },
      Merchant { id: m2, address_data: ka(k3), rules },
      Merchant { id: m3, address_data: ka(k4), rules },
    ],
    denied_addresses: [
      ka(#"deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef"),
    ],
    fee: Fee { bps: 25, destination: ka(test_owner), threshold_by_asset: [] },
    approval_owners: base_owners,
  }
  let grants = [
    Grant {
      id: g1,
      key: k2,
      session_key: Some(k3),
      start: 1700000000000,
      end: 1800000000000,
      active: True,
      rules,
    },
    Grant {
      id: g2,
      key: k4,
      session_key: None,
      start: 1700000000000,
      end: 1800000000000,
      active: True,
      rules,
    },
  ]
  let st0 = VaultState {
    version: 1,
    nonce: 10,
    owners: base_owners,
    recovery: None,
    paused: False,
    reserve: 3000000,
    balances: [
      Balance { asset: ada_asset, principal: 100000000, accrued: 5000 },
      Balance { asset: usdm, principal: 50000000, accrued: 1000 },
    ],
    settings,
    grants,
    counters: pre_c,
    pending: None,
  }
  let st1 = VaultState {
    ..st0,
    nonce: 11,
    balances: [
      Balance {
        asset: ada_asset,
        principal: 100000000 - 2005000,
        accrued: 10000,
      },
      Balance { asset: usdm, principal: 50000000, accrued: 1000 },
    ],
    counters: post_c,
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [
      Input { output_reference: test_own_ref(), output: test_vault_out(st0) },
      Input {
        output_reference: OutputReference {
          transaction_id: test_seed_tx,
          output_index: 1,
        },
        output: Output {
          address: ka(k4),
          value: from_lovelace(5000000),
          datum: NoDatum,
          reference_script: None,
        },
      },
    ],
    outputs: [
      test_vault_out(st1),
      Output {
        address: ka(k2),
        value: from_lovelace(2000000),
        datum: NoDatum,
        reference_script: None,
      },
      Output {
        address: ka(k4),
        value: from_lovelace(4700000),
        datum: NoDatum,
        reference_script: None,
      },
    ],
    fee: 300000,
    validity_range: Interval {
      lower_bound: IntervalBound {
        bound_type: Finite(1709251200000),
        is_inclusive: True,
      },
      upper_bound: IntervalBound {
        bound_type: Finite(1709251260000),
        is_inclusive: True,
      },
    },
    extra_signatories: [k2, k3],
  }
  let env = SpendEnvelope {
    ref: test_own_ref(),
    version: 1,
    nonce: 10,
    reserve_increase: 0,
    action: Pay {
      grant: g1,
      merchant: m1,
      asset: ada_asset,
      q: 2000000,
      intent: intent1,
    },
  }
  core.spend(
    test_genesis,
    test_seed(),
    owners_hash(base_owners),
    Some(st0),
    env,
    test_own_ref(),
    tx,
  )
}

test m03b_core_spend_worst_admission_datum_size_ok() {
  let k2: ByteArray = #"22222222222222222222222222222222222222222222222222222222"
  let k3: ByteArray = #"33333333333333333333333333333333333333333333333333333333"
  let k4: ByteArray = #"44444444444444444444444444444444444444444444444444444444"
  let fp: ByteArray = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  let usdm = AssetId { policy: fp, name: #"5553444d" }
  let g1: ByteArray = #"5151515151515151515151515151515151515151515151515151515151515151"
  let g2: ByteArray = #"5252525252525252525252525252525252525252525252525252525252525252"
  let m1: ByteArray = #"6161616161616161616161616161616161616161616161616161616161616161"
  let m2: ByteArray = #"6262626262626262626262626262626262626262626262626262626262626262"
  let m3: ByteArray = #"6363636363636363636363636363636363636363636363636363636363636363"
  let ka = fn(k) {
    Address { payment_credential: KeyCredential(k), stake_credential: None }
  }
  let wins = [
    Window {
      kind: 1,
      anchor_ms: 0,
      length_ms: 86400000,
      cap: Some(5000000),
      count: Some(5),
    },
    Window {
      kind: 2,
      anchor_ms: 0,
      length_ms: 604800000,
      cap: Some(20000000),
      count: Some(20),
    },
    Window {
      kind: 3,
      anchor_ms: 0,
      length_ms: 2592000000,
      cap: Some(50000000),
      count: Some(50),
    },
    Window {
      kind: 4,
      anchor_ms: 1700000000000,
      length_ms: 380000000,
      cap: Some(15000000),
      count: Some(15),
    },
  ]
  let hrs = [
    HourSpan { start: 0, end: 6 },
    HourSpan { start: 8, end: 12 },
    HourSpan { start: 13, end: 18 },
    HourSpan { start: 19, end: 24 },
  ]
  let mk_rule = fn(asset) {
    Rule {
      asset,
      single: Some(4000000),
      total: Some(80000000),
      count: Some(80),
      windows: wins,
      hours: hrs,
      approval_above: Some(5000000),
      max_network_fee: 1000000,
      max_attachment: 2000000,
      max_collateral: 5000000,
    }
  }
  let rules = [mk_rule(ada_asset), mk_rule(usdm)]
  let vid = identity.vault_id(test_policy)
  let mk_sc = fn(sc, id, asset, sp, cnt) {
    [
      Counter { scope: sc, id, asset, kind: 0, index: 0, spent: sp, count: cnt },
      Counter {
        scope: sc,
        id,
        asset,
        kind: 1,
        index: 19783,
        spent: sp,
        count: cnt,
      },
      Counter {
        scope: sc,
        id,
        asset,
        kind: 2,
        index: 2826,
        spent: sp,
        count: cnt,
      },
      Counter {
        scope: sc,
        id,
        asset,
        kind: 3,
        index: 24290,
        spent: sp,
        count: cnt,
      },
      Counter {
        scope: sc,
        id,
        asset,
        kind: 4,
        index: 24,
        spent: sp,
        count: cnt,
      },
    ]
  }
  let mk_pair = fn(sc, id, sp_ada, cnt_ada) {
    list.concat(
      mk_sc(sc, id, ada_asset, sp_ada, cnt_ada),
      mk_sc(sc, id, usdm, 1000, 1),
    )
  }
  let cs60 = list.concat(
    mk_pair(0, vid, 2006000, 2),
    list.concat(
      mk_pair(1, g1, 2006000, 2),
      list.concat(
        mk_pair(1, g2, 1000, 1),
        list.concat(
          mk_pair(2, m1, 2006000, 2),
          list.concat(mk_pair(2, m2, 1000, 1), mk_pair(2, m3, 1000, 1)),
        ),
      ),
    ),
  )
  let base_owners = test_owners()
  let settings = Settings {
    vault_rules: rules,
    merchants: [
      Merchant { id: m1, address_data: ka(k2), rules },
      Merchant { id: m2, address_data: ka(k3), rules },
      Merchant { id: m3, address_data: ka(k4), rules },
    ],
    denied_addresses: [
      ka(#"deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef"),
    ],
    fee: Fee { bps: 25, destination: ka(test_owner), threshold_by_asset: [] },
    approval_owners: base_owners,
  }
  let grants = [
    Grant {
      id: g1,
      key: k2,
      session_key: Some(k3),
      start: 1700000000000,
      end: 1800000000000,
      active: True,
      rules,
    },
    Grant {
      id: g2,
      key: k4,
      session_key: None,
      start: 1700000000000,
      end: 1800000000000,
      active: True,
      rules,
    },
  ]
  let st = VaultState {
    version: 1,
    nonce: 11,
    owners: base_owners,
    recovery: None,
    paused: False,
    reserve: 3000000,
    balances: [
      Balance {
        asset: ada_asset,
        principal: 100000000 - 2005000,
        accrued: 10000,
      },
      Balance { asset: usdm, principal: 50000000, accrued: 1000 },
    ],
    settings,
    grants,
    counters: cs60,
    pending: None,
  }
  let raw: Data = st
  bytearray.length(cbor.serialise(raw)) <= 8192
}
