//// Unit tests for WarpPact V2 core modules (C-GAP-07, C-V2-04, C-P0-01, C-WP-01, C-INV-01).

use aiken/cbor
use aiken/collection/list
use aiken/interval.{Finite, Interval, IntervalBound}
use aiken/primitive/bytearray
use cardano/address.{Address, Inline, Script, VerificationKey}
use cardano/assets
use cardano/certificate.{RegisterCredential}
use cardano/governance.{NicePoll, ProposalProcedure}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, NoDatum, Output, OutputReference, Spend,
  Transaction, Withdraw as WithdrawPurpose, placeholder,
}
use v2/core/composition
use v2/core/guard
use v2/core/guard_hash.{guard_hash}
use v2/core/identity
use v2/core/transition
use v2/core/types.{
  Allocate, AssetId, AssetThreshold, Balance, Cancel, Close, Configure, Counter,
  Create, Fee, Finish, Fund, Grant, HourSpan, Merchant, Owners, Pay, Pending,
  Recovery, Rotate, Rule, Settings, SpendEnvelope, Start, Sweep, VaultState,
  Window, Withdraw, ada_asset, is_well_formed_state, kind_custom, kind_day,
  kind_life, kind_month, kind_week, marker_name, owners_hash, scope_grant,
  scope_merchant, scope_vault,
}

const ada: Int = 1000000

const genesis32: ByteArray =
  #"9999999999999999999999999999999999999999999999999999999999999999"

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
  #"99999999999999999999999999999999999999999999999999999999"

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

const account_tx_id: ByteArray =
  #"7777777777777777777777777777777777777777777777777777777777777777"

fn seed_ref() -> OutputReference {
  OutputReference { transaction_id: seed_tx_id, output_index: 0 }
}

fn own_ref() -> OutputReference {
  OutputReference { transaction_id: account_tx_id, output_index: 0 }
}

fn ext_ref(idx: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"8888888888888888888888888888888888888888888888888888888888888888",
    output_index: idx,
  }
}

fn addr_key(k: ByteArray) -> Address {
  Address { payment_credential: VerificationKey(k), stake_credential: None }
}

fn owners_2of3() -> Owners {
  Owners { threshold: 2, keys: [key1, key2, key3] }
}

fn owners_1of1() -> Owners {
  Owners { threshold: 1, keys: [key1] }
}

fn base_rule(single_opt: Option<Int>, count_opt: Option<Int>) -> Rule {
  Rule {
    asset: ada_asset,
    single: single_opt,
    total: Some(25 * ada),
    count: count_opt,
    windows: [],
    hours: [],
    approval_above: None,
    max_network_fee: 2 * ada,
    max_attachment: 2 * ada,
    max_collateral: 5 * ada,
  }
}

fn base_settings() -> Settings {
  Settings {
    vault_rules: [base_rule(Some(5 * ada), Some(10))],
    merchants: [
      Merchant {
        id: merchant_id,
        address_data: addr_key(key2),
        rules: [base_rule(Some(5 * ada), None)],
      },
    ],
    denied_addresses: [addr_key(key3)],
    fee: Fee { bps: 25, destination: addr_key(key1), threshold_by_asset: [] },
    approval_owners: owners_1of1(),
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
    rules: [base_rule(Some(5 * ada), None)],
  }
}

fn initial_state() -> VaultState {
  VaultState {
    version: 0,
    nonce: 0,
    owners: owners_2of3(),
    recovery: None,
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

fn vault_output(h: ByteArray, st: VaultState) -> Output {
  let raw: Data = st
  Output {
    address: identity.account_address(h),
    value: identity.expected_value(h, st),
    datum: InlineDatum(raw),
    reference_script: None,
  }
}

fn key_input(ref: OutputReference, k: ByteArray, lovelace: Int) -> Input {
  Input {
    output_reference: ref,
    output: Output {
      address: addr_key(k),
      value: assets.from_lovelace(lovelace),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

fn key_out(k: ByteArray, lovelace: Int) -> Output {
  Output {
    address: addr_key(k),
    value: assets.from_lovelace(lovelace),
    datum: NoDatum,
    reference_script: None,
  }
}

fn vault_input(ref: OutputReference, h: ByteArray, st: VaultState) -> Input {
  Input { output_reference: ref, output: vault_output(h, st) }
}

fn envelope_for(st: VaultState, reserve_increase: Int, action) -> SpendEnvelope {
  SpendEnvelope {
    ref: own_ref(),
    version: st.version,
    nonce: st.nonce,
    reserve_increase,
    action,
  }
}

/// `tx` with the settings guard withdrawal for vault `policy_h` added.
fn with_guard(tx: Transaction) -> Transaction {
  let vault: Data = policy_h
  Transaction {
    ..tx,
    withdrawals: [Pair(Script(guard_hash), 0)],
    redeemers: [
      Pair(WithdrawPurpose(Script(guard_hash)), vault),
      ..tx.redeemers
    ],
  }
}

/// Both scripts a Configure transaction runs.
fn configure_ok(st: VaultState, env: SpendEnvelope, tx: Transaction) -> Bool {
  let guarded_tx = with_guard(tx)
  transition.validate_spend(genesis32, Some(st), env, own_ref(), guarded_tx) && guard.validate_guard(
    policy_h,
    guarded_tx,
  )
}

fn grant_interval(lo: Int, hi: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound { bound_type: Finite(lo), is_inclusive: True },
    upper_bound: IntervalBound { bound_type: Finite(hi), is_inclusive: False },
  }
}

// ------------------------------------------------ C-V2-04: ABI & CBOR ---

test c_v2_04_cbor_golden_parity() {
  let raw_owners: Data = owners_2of3()
  let raw_state: Data = initial_state()
  let raw_env: Data = SpendEnvelope {
    ref: seed_ref(),
    version: 0,
    nonce: 0,
    reserve_increase: 0,
    action: Pay {
      grant: grant_id,
      merchant: merchant_id,
      asset: ada_asset,
      q: 2 * ada,
      intent: intent_id,
    },
  }
  let expected_owners_cbor: ByteArray = #"d8799f029f581c11111111111111111111111111111111111111111111111111111111581c22222222222222222222222222222222222222222222222222222222581c33333333333333333333333333333333333333333333333333333333ffff"
  let expected_owners_hash: ByteArray = #"0cf6cce71ac5f710677cbd9f40a113fe818acaf2e5d1ada42fd56dc8142709b4"
  let expected_state_cbor: ByteArray = #"d8799f0000d8799f029f581c11111111111111111111111111111111111111111111111111111111581c22222222222222222222222222222222222222222222222222222222581c33333333333333333333333333333333333333333333333333333333ffffd87a80d879801a001e84809fd8799fd8799f4040ff1a0098968000ffffd8799f9fd8799fd8799f4040ffd8799f1a004c4b40ffd8799f1a017d7840ffd8799f0aff8080d87a801a001e84801a001e84801a004c4b40ffff9fd8799f5820aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaad8799fd8799f581c22222222222222222222222222222222222222222222222222222222ffd87a80ff9fd8799fd8799f4040ffd8799f1a004c4b40ffd8799f1a017d7840ffd87a808080d87a801a001e84801a001e84801a004c4b40ffffffff9fd8799fd8799f581c33333333333333333333333333333333333333333333333333333333ffd87a80ffffd8799f1819d8799fd8799f581c11111111111111111111111111111111111111111111111111111111ffd87a80ff80ffd8799f019f581c11111111111111111111111111111111111111111111111111111111ffffff9fd8799f5820bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb581c22222222222222222222222222222222222222222222222222222222d87a801903e81a055d4a80d87a809fd8799fd8799f4040ffd8799f1a004c4b40ffd8799f1a017d7840ffd87a808080d87a801a001e84801a001e84801a004c4b40ffffffff80d87a80ff"
  let expected_env_cbor: ByteArray = #"d8799fd8799f5820000000000000000000000000000000000000000000000000000000000000000000ff000000d87c9f5820bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb5820aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaad8799f4040ff1a001e84805820ccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccffff"
  and {
    cbor.serialise(raw_owners) == expected_owners_cbor,
    owners_hash(owners_2of3()) == expected_owners_hash,
    cbor.serialise(raw_state) == expected_state_cbor,
    cbor.serialise(raw_env) == expected_env_cbor,
    identity.vault_id(policy_h) == bytearray.concat(policy_h, #"00000000"),
    is_well_formed_state(initial_state()),
  }
}

test c_v2_04_rejects_unsorted_owners_or_bad_fee_bps() {
  let bad_owners = VaultState {
    ..initial_state(),
    owners: Owners { threshold: 2, keys: [key2, key1] },
  }
  let bad_bps = VaultState {
    ..initial_state(),
    settings: Settings {
      ..base_settings(),
      fee: Fee { bps: 101, destination: addr_key(key1), threshold_by_asset: [] },
    },
  }
  let bad_grant_dates = VaultState {
    ..initial_state(),
    grants: [Grant { ..base_grant(), start: 2000, end: 1000 }],
  }
  !is_well_formed_state(bad_owners) && !is_well_formed_state(bad_bps) && !is_well_formed_state(
    bad_grant_dates,
  )
}

test c_v2_04_spend_rejects_create_action() fail {
  let st = create_state()
  let tx = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, st)],
    outputs: [vault_output(policy_h, VaultState { ..st, nonce: 1 })],
    extra_signatories: [key1, key2],
  }
  let raw: Data = st
  transition.validate_spend(
    genesis32,
    Some(st),
    envelope_for(st, 0, Create),
    own_ref(),
    tx,
  ) && raw == raw
}

// ------------------------------------------------ C-P0-01: ContractsLibrary ---

test c_p0_01_composition_predicates_ok() {
  let tx = Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: own_ref(),
        output: Output {
          address: identity.account_address(policy_h),
          value: assets.from_lovelace(10 * ada)
            |> assets.add(policy_h, marker_name, 1)
            |> assets.add(foreign_policy, #"5553444d", 100),
          datum: NoDatum,
          reference_script: None,
        },
      },
    ],
    outputs: [
      Output {
        address: identity.account_address(policy_h),
        value: assets.from_lovelace(8 * ada)
          |> assets.add(policy_h, marker_name, 1)
          |> assets.add(foreign_policy, #"5553444d", 80),
        datum: NoDatum,
        reference_script: None,
      },
      key_out(key2, 2 * ada),
    ],
    fee: 300000,
    mint: assets.from_asset(policy_h, marker_name, 1),
    extra_signatories: [key1, key3],
  }
  and {
    composition.threshold_signed(owners_2of3(), tx),
    composition.single_owner_vault_nft(tx, policy_h, key1),
    composition.resolve_marker_nft(
      Output {
        address: identity.account_address(policy_h),
        value: assets.from_lovelace(2 * ada)
          |> assets.add(policy_h, marker_name, 1),
        datum: NoDatum,
        reference_script: None,
      },
      policy_h,
    ) == Some(marker_name),
    composition.check_fee_cap(tx, 500000),
    composition.check_no_denied(tx, policy_h, [addr_key(key4)]),
    composition.check_allowlist(tx, policy_h, [addr_key(key2)]),
    composition.check_no_hidden_outflows(tx),
    composition.check_allowed_assets_moved(
      tx,
      policy_h,
      [Pair(foreign_policy, [#"5553444d"])],
    ),
  }
}

test c_p0_01_rejects_disallowed_asset_movement() {
  let tx = Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: own_ref(),
        output: Output {
          address: identity.account_address(policy_h),
          value: assets.from_lovelace(10 * ada)
            |> assets.add(policy_h, marker_name, 1)
            |> assets.add(foreign_policy, #"5553444d", 100),
          datum: NoDatum,
          reference_script: None,
        },
      },
    ],
    outputs: [
      Output {
        address: identity.account_address(policy_h),
        value: assets.from_lovelace(10 * ada)
          |> assets.add(policy_h, marker_name, 1)
          |> assets.add(foreign_policy, #"5553444d", 80),
        datum: NoDatum,
        reference_script: None,
      },
    ],
  }
  !composition.check_allowed_assets_moved(tx, policy_h, [])
}

// ------------------------------------------------ C-GAP-07: Settings + FeeCap ---

test c_gap_07_pay_shell_enforces_settings_and_bps_fee() {
  let st = initial_state()
  let next_st = VaultState {
    ..st,
    nonce: 1,
    balances: [
      Balance { asset: ada_asset, principal: 10 * ada - 2005000, accrued: 5000 },
    ],
    counters: [
      Counter {
        scope: scope_vault,
        id: identity.vault_id(policy_h),
        asset: ada_asset,
        kind: kind_life,
        index: 0,
        spent: 2005000,
        count: 1,
      },
      Counter {
        scope: scope_grant,
        id: grant_id,
        asset: ada_asset,
        kind: kind_life,
        index: 0,
        spent: 2005000,
        count: 1,
      },
      Counter {
        scope: scope_merchant,
        id: merchant_id,
        asset: ada_asset,
        kind: kind_life,
        index: 0,
        spent: 2005000,
        count: 1,
      },
    ],
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [
      vault_input(own_ref(), policy_h, st),
      key_input(ext_ref(0), key4, 5 * ada),
    ],
    outputs: [
      vault_output(policy_h, next_st),
      key_out(key2, 2 * ada),
      key_out(key4, 4700000),
    ],
    fee: 300000,
    validity_range: grant_interval(86399000, 86400000),
    extra_signatories: [key2],
  }
  transition.validate_spend(
    genesis32,
    Some(st),
    envelope_for(
      st,
      0,
      Pay {
        grant: grant_id,
        merchant: merchant_id,
        asset: ada_asset,
        q: 2 * ada,
        intent: intent_id,
      },
    ),
    own_ref(),
    tx,
  )
}

test c_gap_07_denies_fee_above_cap() {
  let st = initial_state()
  let tx = Transaction {
    ..placeholder,
    outputs: [key_out(key2, 2 * ada)],
    fee: 2 * ada + 1,
  }
  !composition.settings_outputs_allowed(
    tx,
    policy_h,
    st.settings,
    [addr_key(key2)],
    2 * ada,
  )
}

test c_gap_07_denies_denied_address_even_if_allowlisted() {
  let st = initial_state()
  let tx = Transaction {
    ..placeholder,
    outputs: [key_out(key3, 2 * ada)],
    fee: 300000,
  }
  !composition.settings_outputs_allowed(
    tx,
    policy_h,
    st.settings,
    [addr_key(key3)],
    2 * ada,
  )
}

test c_gap_07_denies_hidden_outflow_proposal_and_cert() {
  let st = initial_state()
  let tx_cert = Transaction {
    ..placeholder,
    outputs: [key_out(key2, 2 * ada)],
    fee: 300000,
    certificates: [
      RegisterCredential { credential: VerificationKey(key5), deposit: Never },
    ],
  }
  let tx_donation = Transaction {
    ..placeholder,
    outputs: [key_out(key2, 2 * ada)],
    fee: 300000,
    treasury_donation: Some(1000000),
  }
  let tx_proposal = Transaction {
    ..placeholder,
    outputs: [key_out(key2, 2 * ada)],
    fee: 300000,
    proposal_procedures: [
      ProposalProcedure {
        deposit: 1000000,
        return_address: VerificationKey(key5),
        governance_action: NicePoll,
      },
    ],
  }
  and {
    !composition.settings_outputs_allowed(
      tx_cert,
      policy_h,
      st.settings,
      [addr_key(key2)],
      2 * ada,
    ),
    !composition.settings_outputs_allowed(
      tx_donation,
      policy_h,
      st.settings,
      [addr_key(key2)],
      2 * ada,
    ),
    !composition.settings_outputs_allowed(
      tx_proposal,
      policy_h,
      st.settings,
      [addr_key(key2)],
      2 * ada,
    ),
  }
}

test c_gap_07_pay_rejects_window_exceeding_120s_or_grant_end() fail {
  let st = initial_state()
  let next_st = VaultState {
    ..st,
    nonce: 1,
    balances: [
      Balance { asset: ada_asset, principal: 10 * ada - 2005000, accrued: 5000 },
    ],
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [
      vault_input(own_ref(), policy_h, st),
      key_input(ext_ref(0), key4, 5 * ada),
    ],
    outputs: [
      vault_output(policy_h, next_st),
      key_out(key2, 2 * ada),
      key_out(key4, 4700000),
    ],
    fee: 300000,
    validity_range: grant_interval(89999000, 90000001),
    extra_signatories: [key2],
  }
  transition.validate_spend(
    genesis32,
    Some(st),
    envelope_for(
      st,
      0,
      Pay {
        grant: grant_id,
        merchant: merchant_id,
        asset: ada_asset,
        q: 2 * ada,
        intent: intent_id,
      },
    ),
    own_ref(),
    tx,
  )
}

// ------------------------------------------------ C-WP-01: Owner Only ---

test c_wp_01_create_fund_configure_withdraw_sweep_allocate_close_ok() {
  let c_st = create_state()
  let c_tx = Transaction {
    ..placeholder,
    inputs: [key_input(seed_ref(), key1, 20 * ada)],
    outputs: [vault_output(policy_h, c_st), key_out(key1, 7 * ada)],
    mint: assets.from_asset(policy_h, marker_name, 1),
    extra_signatories: [key1, key2],
  }

  let fund_next = VaultState {
    ..c_st,
    nonce: 1,
    reserve: 3 * ada,
    balances: [Balance { asset: ada_asset, principal: 15 * ada, accrued: 0 }],
  }
  let fund_tx = Transaction {
    ..placeholder,
    inputs: [
      vault_input(own_ref(), policy_h, c_st),
      key_input(ext_ref(0), key1, 8 * ada),
    ],
    outputs: [vault_output(policy_h, fund_next)],
    extra_signatories: [key1, key3],
  }

  let cfg_next = VaultState {
    ..c_st,
    version: 1,
    nonce: 1,
    paused: True,
    grants: [base_grant()],
  }
  let cfg_tx = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, c_st)],
    outputs: [vault_output(policy_h, cfg_next)],
    extra_signatories: [key2, key3],
  }

  let w_next = VaultState {
    ..c_st,
    nonce: 1,
    balances: [Balance { asset: ada_asset, principal: 6 * ada, accrued: 0 }],
  }
  let w_tx = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, c_st)],
    outputs: [vault_output(policy_h, w_next), key_out(key1, 4 * ada)],
    extra_signatories: [key1, key2],
  }

  let accrued_st = VaultState {
    ..c_st,
    balances: [
      Balance { asset: ada_asset, principal: 8 * ada, accrued: 500000 },
    ],
  }
  let sweep_next = VaultState {
    ..accrued_st,
    nonce: 1,
    balances: [Balance { asset: ada_asset, principal: 8 * ada, accrued: 0 }],
  }
  let sweep_tx = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, accrued_st)],
    outputs: [vault_output(policy_h, sweep_next), key_out(key1, 500000)],
    extra_signatories: [key1, key2],
  }

  let alloc_next = VaultState {
    ..c_st,
    nonce: 1,
    balances: [Balance { asset: ada_asset, principal: 7 * ada, accrued: 0 }],
  }
  let alloc_tx = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, c_st)],
    outputs: [
      vault_output(policy_h, alloc_next),
      Output {
        address: Address {
          payment_credential: Script(foreign_policy),
          stake_credential: None,
        },
        value: assets.from_lovelace(3 * ada)
          |> assets.add(foreign_policy, #"4c4f434b", 1),
        datum: DatumHash(lock_datum_hash),
        reference_script: None,
      },
    ],
    mint: assets.from_asset(foreign_policy, #"4c4f434b", 1),
    extra_signatories: [key1, key2],
  }

  let close_env = envelope_for(accrued_st, 0, Close)
  let close_raw: Data = close_env
  let close_tx = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, accrued_st)],
    outputs: [key_out(key1, 10 * ada + 500000)],
    mint: assets.from_asset(policy_h, marker_name, -1),
    extra_signatories: [key1, key2],
    redeemers: [Pair(Spend(own_ref()), close_raw)],
  }

  and {
    identity.validate_create(
      genesis32,
      seed_ref(),
      owners_hash(owners_2of3()),
      policy_h,
      with_guard(c_tx),
    ),
    guard.validate_guard(policy_h, with_guard(c_tx)),
    transition.validate_spend(
      genesis32,
      Some(c_st),
      envelope_for(c_st, 1 * ada, Fund { asset: ada_asset, q: 5 * ada }),
      own_ref(),
      fund_tx,
    ),
    configure_ok(
      c_st,
      envelope_for(
        c_st,
        0,
        Configure {
          settings: c_st.settings,
          grants: [base_grant()],
          paused: True,
        },
      ),
      cfg_tx,
    ),
    transition.validate_spend(
      genesis32,
      Some(c_st),
      envelope_for(c_st, 0, Withdraw { asset: ada_asset, q: 4 * ada }),
      own_ref(),
      w_tx,
    ),
    transition.validate_spend(
      genesis32,
      Some(accrued_st),
      envelope_for(accrued_st, 0, Sweep { asset: ada_asset }),
      own_ref(),
      sweep_tx,
    ),
    transition.validate_spend(
      genesis32,
      Some(c_st),
      envelope_for(
        c_st,
        0,
        Allocate {
          target_address: Address {
            payment_credential: Script(foreign_policy),
            stake_credential: None,
          },
          datum_hash: lock_datum_hash,
          asset: ada_asset,
          q: 3 * ada,
        },
      ),
      own_ref(),
      alloc_tx,
    ),
    identity.validate_destroy(policy_h, close_tx),
    transition.validate_spend(
      genesis32,
      Some(accrued_st),
      close_env,
      own_ref(),
      close_tx,
    ),
  }
}

test c_wp_01_rejects_insufficient_owner_threshold_on_withdraw() fail {
  let st = initial_state()
  let w_next = VaultState {
    ..st,
    nonce: 1,
    balances: [Balance { asset: ada_asset, principal: 6 * ada, accrued: 0 }],
  }
  let tx_one_sig = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, st)],
    outputs: [vault_output(policy_h, w_next), key_out(key1, 4 * ada)],
    extra_signatories: [key1],
  }
  transition.validate_spend(
    genesis32,
    Some(st),
    envelope_for(st, 0, Withdraw { asset: ada_asset, q: 4 * ada }),
    own_ref(),
    tx_one_sig,
  )
}

test c_wp_01_rejects_withdraw_to_non_first_owner() fail {
  let st = initial_state()
  let w_next = VaultState {
    ..st,
    nonce: 1,
    balances: [Balance { asset: ada_asset, principal: 6 * ada, accrued: 0 }],
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, st)],
    outputs: [vault_output(policy_h, w_next), key_out(key2, 4 * ada)],
    extra_signatories: [key1, key2],
  }
  transition.validate_spend(
    genesis32,
    Some(st),
    envelope_for(st, 0, Withdraw { asset: ada_asset, q: 4 * ada }),
    own_ref(),
    tx,
  )
}

test c_wp_01_sweep_rejects_below_threshold() fail {
  let st = VaultState {
    ..initial_state(),
    balances: [
      Balance { asset: ada_asset, principal: 8 * ada, accrued: 500000 },
    ],
    settings: Settings {
      ..base_settings(),
      fee: Fee {
        bps: 25,
        destination: addr_key(key1),
        threshold_by_asset: [
          AssetThreshold { asset: ada_asset, threshold: 1000000 },
        ],
      },
    },
  }
  let sweep_next = VaultState {
    ..st,
    nonce: 1,
    balances: [Balance { asset: ada_asset, principal: 8 * ada, accrued: 0 }],
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, st)],
    outputs: [vault_output(policy_h, sweep_next), key_out(key1, 500000)],
    extra_signatories: [key1, key2],
  }
  transition.validate_spend(
    genesis32,
    Some(st),
    envelope_for(st, 0, Sweep { asset: ada_asset }),
    own_ref(),
    tx,
  )
}

test c_wp_01_rotate_and_recovery_lifecycle_ok() {
  let rec = Recovery {
    owners: Owners { threshold: 1, keys: [key4] },
    delay_ms: 604800000,
  }
  let st = VaultState { ..initial_state(), recovery: Some(rec) }
  let new_owners = Owners { threshold: 1, keys: [key5] }

  let rot_next = VaultState { ..st, version: 1, nonce: 1, owners: new_owners }
  let rot_tx = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, st)],
    outputs: [vault_output(policy_h, rot_next)],
    extra_signatories: [key1, key2, key5],
  }

  let start_next = VaultState {
    ..st,
    version: 1,
    nonce: 1,
    paused: True,
    pending: Some(Pending { new_owners, start_ms: 1000000 }),
  }
  let start_tx = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, st)],
    outputs: [vault_output(policy_h, start_next)],
    validity_range: grant_interval(900000, 1000000),
    extra_signatories: [key4, key5],
  }

  let cancel_next = VaultState {
    ..start_next,
    version: 2,
    nonce: 2,
    paused: False,
    pending: None,
  }
  let cancel_tx = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, start_next)],
    outputs: [vault_output(policy_h, cancel_next)],
    extra_signatories: [key1, key2],
  }

  let finish_next = VaultState {
    ..start_next,
    version: 2,
    nonce: 2,
    paused: False,
    owners: new_owners,
    grants: [Grant { ..base_grant(), active: False }],
    pending: None,
  }
  let finish_tx = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, start_next)],
    outputs: [vault_output(policy_h, finish_next)],
    validity_range: grant_interval(1000000 + 604800000, 1000000 + 604860000),
    extra_signatories: [key4, key5],
  }

  and {
    transition.validate_spend(
      genesis32,
      Some(st),
      envelope_for(st, 0, Rotate { owners: new_owners, recovery: Some(rec) }),
      own_ref(),
      rot_tx,
    ),
    transition.validate_spend(
      genesis32,
      Some(st),
      envelope_for(st, 0, Start { new_owners }),
      own_ref(),
      start_tx,
    ),
    transition.validate_spend(
      genesis32,
      Some(start_next),
      envelope_for(start_next, 0, Cancel),
      own_ref(),
      cancel_tx,
    ),
    transition.validate_spend(
      genesis32,
      Some(start_next),
      envelope_for(start_next, 0, Finish),
      own_ref(),
      finish_tx,
    ),
  }
}

test c_wp_01_finish_rejects_before_delay() fail {
  let rec = Recovery {
    owners: Owners { threshold: 1, keys: [key4] },
    delay_ms: 604800000,
  }
  let new_owners = Owners { threshold: 1, keys: [key5] }
  let pending_st = VaultState {
    ..initial_state(),
    paused: True,
    recovery: Some(rec),
    pending: Some(Pending { new_owners, start_ms: 1000000 }),
  }
  let finish_next = VaultState {
    ..pending_st,
    version: 1,
    nonce: 1,
    paused: False,
    owners: new_owners,
    grants: [Grant { ..base_grant(), active: False }],
    pending: None,
  }
  let early_tx = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, pending_st)],
    outputs: [vault_output(policy_h, finish_next)],
    validity_range: grant_interval(1000000 + 604800000 - 1, 1000000 + 604860000),
    extra_signatories: [key4, key5],
  }
  transition.validate_spend(
    genesis32,
    Some(pending_st),
    envelope_for(pending_st, 0, Finish),
    own_ref(),
    early_tx,
  )
}

// ------------------------------------------------ C-INV-01: False Marker ---

test c_inv_01_create_rejects_wrong_marker_name() fail {
  let c_st = create_state()
  let bad_out = Output {
    address: identity.account_address(policy_h),
    value: assets.from_lovelace(12 * ada) |> assets.add(policy_h, #"575031", 1),
    datum: InlineDatum(c_st),
    reference_script: None,
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [key_input(seed_ref(), key1, 20 * ada)],
    outputs: [bad_out],
    mint: assets.from_asset(policy_h, #"575031", 1),
    extra_signatories: [key1, key2],
  }
  identity.validate_create(
    genesis32,
    seed_ref(),
    owners_hash(owners_2of3()),
    policy_h,
    tx,
  )
}

test c_inv_01_create_rejects_double_marker_mint() fail {
  let c_st = create_state()
  let tx = Transaction {
    ..placeholder,
    inputs: [key_input(seed_ref(), key1, 20 * ada)],
    outputs: [vault_output(policy_h, c_st), key_out(key1, 5 * ada)],
    mint: assets.from_asset(policy_h, marker_name, 2),
    extra_signatories: [key1, key2],
  }
  identity.validate_create(
    genesis32,
    seed_ref(),
    owners_hash(owners_2of3()),
    policy_h,
    tx,
  )
}

test c_inv_01_create_rejects_extra_foreign_mint() fail {
  let c_st = create_state()
  let tx = Transaction {
    ..placeholder,
    inputs: [key_input(seed_ref(), key1, 20 * ada)],
    outputs: [vault_output(policy_h, c_st)],
    mint: assets.from_asset(policy_h, marker_name, 1)
      |> assets.add(foreign_policy, #"46414b45", 1),
    extra_signatories: [key1, key2],
  }
  identity.validate_create(
    genesis32,
    seed_ref(),
    owners_hash(owners_2of3()),
    policy_h,
    tx,
  )
}

test c_inv_01_create_rejects_staked_account_address() fail {
  let c_st = create_state()
  let staked = Output {
    address: Address {
      payment_credential: Script(policy_h),
      stake_credential: Some(Inline(VerificationKey(attacker_key))),
    },
    value: identity.expected_value(policy_h, c_st),
    datum: InlineDatum(c_st),
    reference_script: None,
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [key_input(seed_ref(), key1, 20 * ada)],
    outputs: [staked],
    mint: assets.from_asset(policy_h, marker_name, 1),
    extra_signatories: [key1, key2],
  }
  identity.validate_create(
    genesis32,
    seed_ref(),
    owners_hash(owners_2of3()),
    policy_h,
    tx,
  )
}

test c_inv_01_create_rejects_own_policy_in_balances() fail {
  let bad_st = VaultState {
    ..create_state(),
    balances: [
      Balance { asset: ada_asset, principal: 10 * ada, accrued: 0 },
      Balance {
        asset: AssetId { policy: policy_h, name: marker_name },
        principal: 1,
        accrued: 0,
      },
    ],
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [key_input(seed_ref(), key1, 20 * ada)],
    outputs: [vault_output(policy_h, bad_st)],
    mint: assets.from_asset(policy_h, marker_name, 1),
    extra_signatories: [key1, key2],
  }
  identity.validate_create(
    genesis32,
    seed_ref(),
    owners_hash(owners_2of3()),
    policy_h,
    tx,
  )
}

test c_inv_01_spend_rejects_marker_mint_on_fund() fail {
  let st = create_state()
  let fund_next = VaultState {
    ..st,
    nonce: 1,
    balances: [Balance { asset: ada_asset, principal: 15 * ada, accrued: 0 }],
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, st)],
    outputs: [vault_output(policy_h, fund_next)],
    mint: assets.from_asset(policy_h, marker_name, 1),
    extra_signatories: [key1, key2],
  }
  transition.validate_spend(
    genesis32,
    Some(st),
    envelope_for(st, 0, Fund { asset: ada_asset, q: 5 * ada }),
    own_ref(),
    tx,
  )
}

test c_inv_01_allocate_rejects_own_marker_mint() fail {
  let st = create_state()
  let alloc_next = VaultState {
    ..st,
    nonce: 1,
    balances: [Balance { asset: ada_asset, principal: 7 * ada, accrued: 0 }],
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, st)],
    outputs: [
      vault_output(policy_h, alloc_next),
      Output {
        address: Address {
          payment_credential: Script(foreign_policy),
          stake_credential: None,
        },
        value: assets.from_lovelace(3 * ada),
        datum: DatumHash(lock_datum_hash),
        reference_script: None,
      },
    ],
    mint: assets.from_asset(policy_h, #"46414b45", 1),
    extra_signatories: [key1, key2],
  }
  transition.validate_spend(
    genesis32,
    Some(st),
    envelope_for(
      st,
      0,
      Allocate {
        target_address: Address {
          payment_credential: Script(foreign_policy),
          stake_credential: None,
        },
        datum_hash: lock_datum_hash,
        asset: ada_asset,
        q: 3 * ada,
      },
    ),
    own_ref(),
    tx,
  )
}

test c_inv_01_spend_rejects_successor_without_marker() fail {
  let st = create_state()
  let fund_next = VaultState {
    ..st,
    nonce: 1,
    balances: [Balance { asset: ada_asset, principal: 15 * ada, accrued: 0 }],
  }
  let bad_successor = Output {
    address: identity.account_address(policy_h),
    value: assets.from_lovelace(17 * ada),
    datum: InlineDatum(fund_next),
    reference_script: None,
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, st)],
    outputs: [bad_successor],
    extra_signatories: [key1, key2],
  }
  transition.validate_spend(
    genesis32,
    Some(st),
    envelope_for(st, 0, Fund { asset: ada_asset, q: 5 * ada }),
    own_ref(),
    tx,
  )
}

// -------------------------------- M03B: Worst-case Admission & Ex-Units ---

const grant_id2: ByteArray =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2"

const merchant_id2: ByteArray =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2"

const merchant_id3: ByteArray =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa3"

fn admission_windows() -> List<Window> {
  [
    Window {
      kind: kind_day,
      anchor_ms: 0,
      length_ms: 86400000,
      cap: Some(10 * ada),
      count: Some(5),
    },
    Window {
      kind: kind_week,
      anchor_ms: 0,
      length_ms: 604800000,
      cap: Some(25 * ada),
      count: Some(15),
    },
    Window {
      kind: kind_month,
      anchor_ms: 0,
      length_ms: 0,
      cap: Some(50 * ada),
      count: Some(30),
    },
    Window {
      kind: kind_custom,
      anchor_ms: 1709164800000,
      length_ms: 3600000,
      cap: Some(8 * ada),
      count: Some(4),
    },
  ]
}

fn admission_hours() -> List<HourSpan> {
  [
    HourSpan { start: 0, end: 6 },
    HourSpan { start: 6, end: 12 },
    HourSpan { start: 12, end: 18 },
    HourSpan { start: 18, end: 24 },
  ]
}

fn admission_rule(asset: AssetId) -> Rule {
  Rule {
    asset,
    single: Some(5 * ada),
    total: Some(100 * ada),
    count: Some(50),
    windows: admission_windows(),
    hours: admission_hours(),
    approval_above: Some(3 * ada),
    max_network_fee: 2 * ada,
    max_attachment: 2 * ada,
    max_collateral: 5 * ada,
  }
}

fn scope_counters_for(
  scope: Int,
  id: ByteArray,
  asset: AssetId,
  spent: Int,
  cnt: Int,
  day_idx: Int,
  wk_idx: Int,
  mo_idx: Int,
  cu_idx: Int,
) -> List<Counter> {
  [
    Counter { scope, id, asset, kind: kind_life, index: 0, spent, count: cnt },
    Counter {
      scope,
      id,
      asset,
      kind: kind_day,
      index: day_idx,
      spent,
      count: cnt,
    },
    Counter {
      scope,
      id,
      asset,
      kind: kind_week,
      index: wk_idx,
      spent,
      count: cnt,
    },
    Counter {
      scope,
      id,
      asset,
      kind: kind_month,
      index: mo_idx,
      spent,
      count: cnt,
    },
    Counter {
      scope,
      id,
      asset,
      kind: kind_custom,
      index: cu_idx,
      spent,
      count: cnt,
    },
  ]
}

fn admission_state(counters: List<Counter>) -> VaultState {
  let usdm = AssetId { policy: foreign_policy, name: #"5553444d" }
  let rules = [admission_rule(ada_asset), admission_rule(usdm)]
  VaultState {
    version: 1,
    nonce: 10,
    owners: owners_2of3(),
    recovery: Some(Recovery { owners: owners_1of1(), delay_ms: 604800000 }),
    paused: False,
    reserve: 5 * ada,
    balances: [
      Balance { asset: ada_asset, principal: 100 * ada, accrued: 5000 },
      Balance { asset: usdm, principal: 50 * ada, accrued: 1000 },
    ],
    settings: Settings {
      vault_rules: rules,
      merchants: [
        Merchant { id: merchant_id2, address_data: addr_key(key4), rules },
        Merchant { id: merchant_id3, address_data: addr_key(key5), rules },
        Merchant { id: merchant_id, address_data: addr_key(key2), rules },
      ],
      denied_addresses: [addr_key(key3)],
      fee: Fee {
        bps: 25,
        destination: addr_key(key1),
        threshold_by_asset: [
          AssetThreshold { asset: ada_asset, threshold: 10000 },
          AssetThreshold { asset: usdm, threshold: 1000 },
        ],
      },
      approval_owners: Owners { threshold: 1, keys: [key1, key3] },
    },
    grants: [
      Grant {
        id: grant_id2,
        key: key4,
        session_key: Some(key5),
        start: 1700000000000,
        end: 1800000000000,
        active: True,
        rules,
      },
      Grant {
        id: grant_id,
        key: key2,
        session_key: Some(key3),
        start: 1700000000000,
        end: 1800000000000,
        active: True,
        rules,
      },
    ],
    counters,
    pending: None,
  }
}

test m03b_worst_admission_15_counters_pay_budget() {
  let st = admission_state([])
  let vid = identity.vault_id(policy_h)
  let raw_st: Data = st
  let datum_bytes = bytearray.length(cbor.serialise(raw_st))
  let counters_15 = list.concat(
    scope_counters_for(
      scope_vault,
      vid,
      ada_asset,
      2005000,
      1,
      19783,
      2826,
      24290,
      24,
    ),
    list.concat(
      scope_counters_for(
        scope_grant,
        grant_id,
        ada_asset,
        2005000,
        1,
        19783,
        2826,
        24290,
        24,
      ),
      scope_counters_for(
        scope_merchant,
        merchant_id,
        ada_asset,
        2005000,
        1,
        19783,
        2826,
        24290,
        24,
      ),
    ),
  )
  let next_st = VaultState {
    ..st,
    nonce: 11,
    balances: [
      Balance {
        asset: ada_asset,
        principal: 100 * ada - 2005000,
        accrued: 10000,
      },
      Balance {
        asset: AssetId { policy: foreign_policy, name: #"5553444d" },
        principal: 50 * ada,
        accrued: 1000,
      },
    ],
    counters: counters_15,
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [
      vault_input(own_ref(), policy_h, st),
      key_input(ext_ref(0), key4, 5 * ada),
    ],
    outputs: [
      vault_output(policy_h, next_st),
      key_out(key2, 2 * ada),
      key_out(key4, 4700000),
    ],
    fee: 300000,
    validity_range: grant_interval(1709251200000, 1709251260000),
    extra_signatories: [key2, key3],
  }
  datum_bytes <= 8192 && transition.validate_spend(
    genesis32,
    Some(st),
    envelope_for(
      st,
      0,
      Pay {
        grant: grant_id,
        merchant: merchant_id,
        asset: ada_asset,
        q: 2 * ada,
        intent: intent_id,
      },
    ),
    own_ref(),
    tx,
  )
}

test m03b_worst_admission_60_counters_pay_budget() {
  let vid = identity.vault_id(policy_h)
  let usdm = AssetId { policy: foreign_policy, name: #"5553444d" }
  let mk_pair = fn(sc, id, sp_ada, cnt_ada) {
    list.concat(
      scope_counters_for(
        sc,
        id,
        ada_asset,
        sp_ada,
        cnt_ada,
        19783,
        2826,
        24290,
        24,
      ),
      scope_counters_for(sc, id, usdm, 1000, 1, 19783, 2826, 24290, 24),
    )
  }
  let pre_counters = list.concat(
    mk_pair(scope_vault, vid, 1000, 1),
    list.concat(
      mk_pair(scope_grant, grant_id2, 1000, 1),
      list.concat(
        mk_pair(scope_grant, grant_id, 1000, 1),
        list.concat(
          mk_pair(scope_merchant, merchant_id2, 1000, 1),
          list.concat(
            mk_pair(scope_merchant, merchant_id3, 1000, 1),
            mk_pair(scope_merchant, merchant_id, 1000, 1),
          ),
        ),
      ),
    ),
  )
  let post_counters = list.concat(
    mk_pair(scope_vault, vid, 2006000, 2),
    list.concat(
      mk_pair(scope_grant, grant_id2, 1000, 1),
      list.concat(
        mk_pair(scope_grant, grant_id, 2006000, 2),
        list.concat(
          mk_pair(scope_merchant, merchant_id2, 1000, 1),
          list.concat(
            mk_pair(scope_merchant, merchant_id3, 1000, 1),
            mk_pair(scope_merchant, merchant_id, 2006000, 2),
          ),
        ),
      ),
    ),
  )
  let st = admission_state(pre_counters)
  let next_st = VaultState {
    ..st,
    nonce: 11,
    balances: [
      Balance {
        asset: ada_asset,
        principal: 100 * ada - 2005000,
        accrued: 10000,
      },
      Balance { asset: usdm, principal: 50 * ada, accrued: 1000 },
    ],
    counters: post_counters,
  }
  let raw_next: Data = next_st
  let datum_bytes = bytearray.length(cbor.serialise(raw_next))
  let tx = Transaction {
    ..placeholder,
    inputs: [
      vault_input(own_ref(), policy_h, st),
      key_input(ext_ref(0), key4, 5 * ada),
    ],
    outputs: [
      vault_output(policy_h, next_st),
      key_out(key2, 2 * ada),
      key_out(key4, 4700000),
    ],
    fee: 300000,
    validity_range: grant_interval(1709251200000, 1709251260000),
    extra_signatories: [key2, key3],
  }
  datum_bytes <= 8192 && transition.validate_spend(
    genesis32,
    Some(st),
    envelope_for(
      st,
      0,
      Pay {
        grant: grant_id,
        merchant: merchant_id,
        asset: ada_asset,
        q: 2 * ada,
        intent: intent_id,
      },
    ),
    own_ref(),
    tx,
  )
}

test m03b_setup_only_60_counters_baseline() {
  let vid = identity.vault_id(policy_h)
  let usdm = AssetId { policy: foreign_policy, name: #"5553444d" }
  let mk_pair = fn(sc, id, sp_ada, cnt_ada) {
    list.concat(
      scope_counters_for(
        sc,
        id,
        ada_asset,
        sp_ada,
        cnt_ada,
        19783,
        2826,
        24290,
        24,
      ),
      scope_counters_for(sc, id, usdm, 1000, 1, 19783, 2826, 24290, 24),
    )
  }
  let pre_counters = list.concat(
    mk_pair(scope_vault, vid, 1000, 1),
    list.concat(
      mk_pair(scope_grant, grant_id2, 1000, 1),
      list.concat(
        mk_pair(scope_grant, grant_id, 1000, 1),
        list.concat(
          mk_pair(scope_merchant, merchant_id2, 1000, 1),
          list.concat(
            mk_pair(scope_merchant, merchant_id3, 1000, 1),
            mk_pair(scope_merchant, merchant_id, 1000, 1),
          ),
        ),
      ),
    ),
  )
  let post_counters = list.concat(
    mk_pair(scope_vault, vid, 2006000, 2),
    list.concat(
      mk_pair(scope_grant, grant_id2, 1000, 1),
      list.concat(
        mk_pair(scope_grant, grant_id, 2006000, 2),
        list.concat(
          mk_pair(scope_merchant, merchant_id2, 1000, 1),
          list.concat(
            mk_pair(scope_merchant, merchant_id3, 1000, 1),
            mk_pair(scope_merchant, merchant_id, 2006000, 2),
          ),
        ),
      ),
    ),
  )
  let st = admission_state(pre_counters)
  let next_st = VaultState {
    ..st,
    nonce: 11,
    balances: [
      Balance {
        asset: ada_asset,
        principal: 100 * ada - 2005000,
        accrued: 10000,
      },
      Balance { asset: usdm, principal: 50 * ada, accrued: 1000 },
    ],
    counters: post_counters,
  }
  let raw_next: Data = next_st
  let datum_bytes = bytearray.length(cbor.serialise(raw_next))
  let tx = Transaction {
    ..placeholder,
    inputs: [
      vault_input(own_ref(), policy_h, st),
      key_input(ext_ref(0), key4, 5 * ada),
    ],
    outputs: [
      vault_output(policy_h, next_st),
      key_out(key2, 2 * ada),
      key_out(key4, 4700000),
    ],
    fee: 300000,
    validity_range: grant_interval(1709251200000, 1709251260000),
    extra_signatories: [key2, key3],
  }
  let env = envelope_for(
    st,
    0,
    Pay {
      grant: grant_id,
      merchant: merchant_id,
      asset: ada_asset,
      q: 2 * ada,
      intent: intent_id,
    },
  )
  datum_bytes <= 8192 && tx.fee == 300000 && env.nonce == 10
}

const m3b_k1: ByteArray =
  #"01010101010101010101010101010101010101010101010101010101"

const m3b_k2: ByteArray =
  #"02020202020202020202020202020202020202020202020202020202"

const m3b_k3: ByteArray =
  #"03030303030303030303030303030303030303030303030303030303"

const m3b_k4: ByteArray =
  #"04040404040404040404040404040404040404040404040404040404"

const m3b_gid: ByteArray =
  #"1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a"

const m3b_mid: ByteArray =
  #"2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b"

const m3b_iid: ByteArray =
  #"3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c"

fn m3b_rule(
  asset: AssetId,
  single: Option<Int>,
  total: Option<Int>,
  count: Option<Int>,
  windows: List<Window>,
  hours: List<HourSpan>,
  approval_above: Option<Int>,
  max_att: Int,
) -> Rule {
  Rule {
    asset,
    single,
    total,
    count,
    windows,
    hours,
    approval_above,
    max_network_fee: 1000000,
    max_attachment: max_att,
    max_collateral: 5000000,
  }
}

fn m3b_policy_state(
  counters: List<Counter>,
  hours: List<HourSpan>,
  app_above: Option<Int>,
  max_att: Int,
) -> VaultState {
  let usdm = AssetId { policy: foreign_policy, name: #"5553444d" }
  let day_w = Window {
    kind: 1,
    anchor_ms: 0,
    length_ms: 86400000,
    cap: Some(2500000),
    count: Some(2),
  }
  let wk_w = Window {
    kind: 4,
    anchor_ms: 1709251200000,
    length_ms: 604800000,
    cap: Some(10000000),
    count: Some(5),
  }
  let ada_r = m3b_rule(
    ada_asset,
    Some(2000000),
    Some(20000000),
    Some(10),
    [day_w, wk_w],
    hours,
    app_above,
    max_att,
  )
  let usdm_r = m3b_rule(
    usdm,
    Some(10000),
    Some(50000),
    Some(5),
    [day_w],
    hours,
    None,
    max_att,
  )
  let owners = Owners { threshold: 2, keys: [m3b_k1, m3b_k4] }
  let fee = Fee {
    bps: 0,
    destination: addr_key(m3b_k1),
    threshold_by_asset: [],
  }
  VaultState {
    version: 1,
    nonce: 1,
    owners,
    recovery: Some(Recovery { owners, delay_ms: 60000 }),
    paused: False,
    reserve: 3000000,
    balances: [
      Balance { asset: ada_asset, principal: 20 * ada, accrued: 0 },
      Balance { asset: usdm, principal: 50000, accrued: 0 },
    ],
    settings: Settings {
      vault_rules: [ada_r, usdm_r],
      merchants: [
        Merchant {
          id: m3b_mid,
          address_data: addr_key(m3b_k2),
          rules: [ada_r, usdm_r],
        },
      ],
      denied_addresses: [],
      fee,
      approval_owners: owners,
    },
    grants: [
      Grant {
        id: m3b_gid,
        key: m3b_k2,
        session_key: Some(m3b_k3),
        start: 1709200000000,
        end: 1709600000000,
        active: True,
        rules: [ada_r, usdm_r],
      },
    ],
    counters,
    pending: None,
  }
}

fn pay_period_case(denied: Option<Int>) -> Bool {
  let vid = identity.vault_id(policy_h)
  let st0 = m3b_policy_state([], [], None, 2000000)
  let c_day1 = [
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 0,
      index: 0,
      spent: 1 * ada,
      count: 1,
    },
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 1,
      index: 19783,
      spent: 1 * ada,
      count: 1,
    },
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 4,
      index: 0,
      spent: 1 * ada,
      count: 1,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 0,
      index: 0,
      spent: 1 * ada,
      count: 1,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 1,
      index: 19783,
      spent: 1 * ada,
      count: 1,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 4,
      index: 0,
      spent: 1 * ada,
      count: 1,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: ada_asset,
      kind: 0,
      index: 0,
      spent: 1 * ada,
      count: 1,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: ada_asset,
      kind: 1,
      index: 19783,
      spent: 1 * ada,
      count: 1,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: ada_asset,
      kind: 4,
      index: 0,
      spent: 1 * ada,
      count: 1,
    },
  ]
  let st1 = VaultState {
    ..st0,
    nonce: 2,
    balances: [
      Balance { asset: ada_asset, principal: 19 * ada, accrued: 0 },
      Balance {
        asset: AssetId { policy: foreign_policy, name: #"5553444d" },
        principal: 50000,
        accrued: 0,
      },
    ],
    counters: c_day1,
  }
  let pay_1ada = Pay {
    grant: m3b_gid,
    merchant: m3b_mid,
    asset: ada_asset,
    q: 1 * ada,
    intent: m3b_iid,
  }
  let tx1 = Transaction {
    ..placeholder,
    inputs: [
      vault_input(own_ref(), policy_h, st0),
      key_input(ext_ref(0), m3b_k4, 5 * ada),
    ],
    outputs: [
      vault_output(policy_h, st1),
      key_out(m3b_k2, 1 * ada),
      key_out(m3b_k4, 4700000),
    ],
    fee: 300000,
    validity_range: grant_interval(1709251200000, 1709251260000),
    extra_signatories: [m3b_k2, m3b_k3],
  }
  let ok1 = transition.validate_spend(
    genesis32,
    Some(st0),
    envelope_for(st0, 0, pay_1ada),
    own_ref(),
    tx1,
  )

  // Over daily cap (1_000_000 + 2_000_000 > 2_500_000) fails
  let c_over_cap = [
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 0,
      index: 0,
      spent: 3 * ada,
      count: 2,
    },
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 1,
      index: 19783,
      spent: 3 * ada,
      count: 2,
    },
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 4,
      index: 0,
      spent: 3 * ada,
      count: 2,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 0,
      index: 0,
      spent: 3 * ada,
      count: 2,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 1,
      index: 19783,
      spent: 3 * ada,
      count: 2,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 4,
      index: 0,
      spent: 3 * ada,
      count: 2,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: ada_asset,
      kind: 0,
      index: 0,
      spent: 3 * ada,
      count: 2,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: ada_asset,
      kind: 1,
      index: 19783,
      spent: 3 * ada,
      count: 2,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: ada_asset,
      kind: 4,
      index: 0,
      spent: 3 * ada,
      count: 2,
    },
  ]
  let st_over = VaultState { ..st1, nonce: 3, counters: c_over_cap }
  let pay_2ada = Pay {
    grant: m3b_gid,
    merchant: m3b_mid,
    asset: ada_asset,
    q: 2 * ada,
    intent: m3b_iid,
  }
  let tx_over = Transaction {
    ..placeholder,
    inputs: [
      vault_input(own_ref(), policy_h, st1),
      key_input(ext_ref(0), m3b_k4, 5 * ada),
    ],
    outputs: [
      vault_output(policy_h, st_over),
      key_out(m3b_k2, 2 * ada),
      key_out(m3b_k4, 4700000),
    ],
    fee: 300000,
    validity_range: grant_interval(1709251300000, 1709251360000),
    extra_signatories: [m3b_k2, m3b_k3],
  }
  let cap_rejected = fn() {
    transition.validate_spend(
      genesis32,
      Some(st1),
      envelope_for(st1, 0, pay_2ada),
      own_ref(),
      tx_over,
    )
  }

  // INV-08 time regression (index 19782 < 19783) fails
  let tx_regress = Transaction {
    ..placeholder,
    inputs: [
      vault_input(own_ref(), policy_h, st1),
      key_input(ext_ref(0), m3b_k4, 5 * ada),
    ],
    outputs: [
      vault_output(policy_h, st_over),
      key_out(m3b_k2, 1 * ada),
      key_out(m3b_k4, 4700000),
    ],
    fee: 300000,
    validity_range: grant_interval(1709200000000, 1709200060000),
    extra_signatories: [m3b_k2, m3b_k3],
  }
  let inv08_rejected = fn() {
    transition.validate_spend(
      genesis32,
      Some(st1),
      envelope_for(st1, 0, pay_1ada),
      own_ref(),
      tx_regress,
    )
  }

  // Second pay on same day within cap (total 2_000_000 <= 2_500_000, count=2) passes
  let c_day1_b = [
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 0,
      index: 0,
      spent: 2 * ada,
      count: 2,
    },
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 1,
      index: 19783,
      spent: 2 * ada,
      count: 2,
    },
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 4,
      index: 0,
      spent: 2 * ada,
      count: 2,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 0,
      index: 0,
      spent: 2 * ada,
      count: 2,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 1,
      index: 19783,
      spent: 2 * ada,
      count: 2,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 4,
      index: 0,
      spent: 2 * ada,
      count: 2,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: ada_asset,
      kind: 0,
      index: 0,
      spent: 2 * ada,
      count: 2,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: ada_asset,
      kind: 1,
      index: 19783,
      spent: 2 * ada,
      count: 2,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: ada_asset,
      kind: 4,
      index: 0,
      spent: 2 * ada,
      count: 2,
    },
  ]
  let st2 = VaultState {
    ..st1,
    nonce: 3,
    balances: [
      Balance { asset: ada_asset, principal: 18 * ada, accrued: 0 },
      Balance {
        asset: AssetId { policy: foreign_policy, name: #"5553444d" },
        principal: 50000,
        accrued: 0,
      },
    ],
    counters: c_day1_b,
  }
  let tx2 = Transaction {
    ..placeholder,
    inputs: [
      vault_input(own_ref(), policy_h, st1),
      key_input(ext_ref(0), m3b_k4, 5 * ada),
    ],
    outputs: [
      vault_output(policy_h, st2),
      key_out(m3b_k2, 1 * ada),
      key_out(m3b_k4, 4700000),
    ],
    fee: 300000,
    validity_range: grant_interval(1709251300000, 1709251360000),
    extra_signatories: [m3b_k2, m3b_k3],
  }
  let ok2 = transition.validate_spend(
    genesis32,
    Some(st1),
    envelope_for(st1, 0, pay_1ada),
    own_ref(),
    tx2,
  )

  // Next day rollover (index 19784 resets day counter while custom window keeps cumulative spent)
  let c_day2 = [
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 0,
      index: 0,
      spent: 3500000,
      count: 3,
    },
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 1,
      index: 19784,
      spent: 1500000,
      count: 1,
    },
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 4,
      index: 0,
      spent: 3500000,
      count: 3,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 0,
      index: 0,
      spent: 3500000,
      count: 3,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 1,
      index: 19784,
      spent: 1500000,
      count: 1,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 4,
      index: 0,
      spent: 3500000,
      count: 3,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: ada_asset,
      kind: 0,
      index: 0,
      spent: 3500000,
      count: 3,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: ada_asset,
      kind: 1,
      index: 19784,
      spent: 1500000,
      count: 1,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: ada_asset,
      kind: 4,
      index: 0,
      spent: 3500000,
      count: 3,
    },
  ]
  let st3 = VaultState {
    ..st2,
    nonce: 4,
    balances: [
      Balance { asset: ada_asset, principal: 16500000, accrued: 0 },
      Balance {
        asset: AssetId { policy: foreign_policy, name: #"5553444d" },
        principal: 50000,
        accrued: 0,
      },
    ],
    counters: c_day2,
  }
  let pay_15 = Pay {
    grant: m3b_gid,
    merchant: m3b_mid,
    asset: ada_asset,
    q: 1500000,
    intent: m3b_iid,
  }
  let tx3 = Transaction {
    ..placeholder,
    inputs: [
      vault_input(own_ref(), policy_h, st2),
      key_input(ext_ref(0), m3b_k4, 5 * ada),
    ],
    outputs: [
      vault_output(policy_h, st3),
      key_out(m3b_k2, 1500000),
      key_out(m3b_k4, 4700000),
    ],
    fee: 300000,
    validity_range: grant_interval(1709337600000, 1709337660000),
    extra_signatories: [m3b_k2, m3b_k3],
  }
  let ok_rollover = transition.validate_spend(
    genesis32,
    Some(st2),
    envelope_for(st2, 0, pay_15),
    own_ref(),
    tx3,
  )
  when denied is {
    None -> ok1 && ok2 && ok_rollover
    Some(0) -> cap_rejected()
    Some(1) -> inv08_rejected()
    _ -> True
  }
}

test m03b_pay_enforces_day_period_rollover_and_cap_and_inv08() {
  pay_period_case(None)
}

test m03b_pay_rejects_over_daily_cap() fail {
  pay_period_case(Some(0))
}

test m03b_pay_rejects_time_regression_inv08() fail {
  pay_period_case(Some(1))
}

fn pay_hours_case(denied: Option<Int>) -> Bool {
  let vid = identity.vault_id(policy_h)
  let st0 = m3b_policy_state(
    [],
    [HourSpan { start: 9, end: 17 }],
    None,
    2000000,
  )
  let c_in = [
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 0,
      index: 0,
      spent: 1 * ada,
      count: 1,
    },
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 1,
      index: 19783,
      spent: 1 * ada,
      count: 1,
    },
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 4,
      index: 0,
      spent: 1 * ada,
      count: 1,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 0,
      index: 0,
      spent: 1 * ada,
      count: 1,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 1,
      index: 19783,
      spent: 1 * ada,
      count: 1,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 4,
      index: 0,
      spent: 1 * ada,
      count: 1,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: ada_asset,
      kind: 0,
      index: 0,
      spent: 1 * ada,
      count: 1,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: ada_asset,
      kind: 1,
      index: 19783,
      spent: 1 * ada,
      count: 1,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: ada_asset,
      kind: 4,
      index: 0,
      spent: 1 * ada,
      count: 1,
    },
  ]
  let st1 = VaultState {
    ..st0,
    nonce: 2,
    balances: [
      Balance { asset: ada_asset, principal: 19 * ada, accrued: 0 },
      Balance {
        asset: AssetId { policy: foreign_policy, name: #"5553444d" },
        principal: 50000,
        accrued: 0,
      },
    ],
    counters: c_in,
  }
  let act = Pay {
    grant: m3b_gid,
    merchant: m3b_mid,
    asset: ada_asset,
    q: 1 * ada,
    intent: m3b_iid,
  }
  let mk_tx = fn(lo, hi, signers) {
    Transaction {
      ..placeholder,
      inputs: [
        vault_input(own_ref(), policy_h, st0),
        key_input(ext_ref(0), m3b_k4, 5 * ada),
      ],
      outputs: [
        vault_output(policy_h, st1),
        key_out(m3b_k2, 1 * ada),
        key_out(m3b_k4, 4700000),
      ],
      fee: 300000,
      validity_range: grant_interval(lo, hi),
      extra_signatories: signers,
    }
  }
  // 2024-03-01 10:00Z allowed
  let inside_ok = transition.validate_spend(
    genesis32,
    Some(st0),
    envelope_for(st0, 0, act),
    own_ref(),
    mk_tx(1709287200000, 1709287260000, [m3b_k2, m3b_k3]),
  )
  // 2024-03-01 18:00Z rejected
  let outside_rej = fn() {
    transition.validate_spend(
      genesis32,
      Some(st0),
      envelope_for(st0, 0, act),
      own_ref(),
      mk_tx(1709316000000, 1709316060000, [m3b_k2, m3b_k3]),
    )
  }
  // Missing session key m3b_k3 rejected
  let missing_sk_rej = fn() {
    transition.validate_spend(
      genesis32,
      Some(st0),
      envelope_for(st0, 0, act),
      own_ref(),
      mk_tx(1709287200000, 1709287260000, [m3b_k2]),
    )
  }
  // Expired grant (> 1709600000000) rejected
  let expired_rej = fn() {
    transition.validate_spend(
      genesis32,
      Some(st0),
      envelope_for(st0, 0, act),
      own_ref(),
      mk_tx(1709629200000, 1709629260000, [m3b_k2, m3b_k3]),
    )
  }
  when denied is {
    None -> inside_ok
    Some(0) -> outside_rej()
    Some(1) -> missing_sk_rej()
    Some(2) -> expired_rej()
    _ -> True
  }
}

test m03b_pay_enforces_utc_hours_expiry_and_session_key() {
  pay_hours_case(None)
}

test m03b_pay_rejects_outside_utc_hours() fail {
  pay_hours_case(Some(0))
}

test m03b_pay_rejects_missing_session_key() fail {
  pay_hours_case(Some(1))
}

test m03b_pay_rejects_expired_grant() fail {
  pay_hours_case(Some(2))
}

fn pay_approval_case(denied: Option<Int>) -> Bool {
  let vid = identity.vault_id(policy_h)
  let usdm = AssetId { policy: foreign_policy, name: #"5553444d" }
  let st0 = m3b_policy_state([], [], Some(1500000), 2000000)
  let c_ada = [
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 0,
      index: 0,
      spent: 2 * ada,
      count: 1,
    },
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 1,
      index: 19783,
      spent: 2 * ada,
      count: 1,
    },
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 4,
      index: 0,
      spent: 2 * ada,
      count: 1,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 0,
      index: 0,
      spent: 2 * ada,
      count: 1,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 1,
      index: 19783,
      spent: 2 * ada,
      count: 1,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 4,
      index: 0,
      spent: 2 * ada,
      count: 1,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: ada_asset,
      kind: 0,
      index: 0,
      spent: 2 * ada,
      count: 1,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: ada_asset,
      kind: 1,
      index: 19783,
      spent: 2 * ada,
      count: 1,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: ada_asset,
      kind: 4,
      index: 0,
      spent: 2 * ada,
      count: 1,
    },
  ]
  let st1 = VaultState {
    ..st0,
    nonce: 2,
    balances: [
      Balance { asset: ada_asset, principal: 18 * ada, accrued: 0 },
      Balance { asset: usdm, principal: 50000, accrued: 0 },
    ],
    counters: c_ada,
  }
  let pay_high = Pay {
    grant: m3b_gid,
    merchant: m3b_mid,
    asset: ada_asset,
    q: 2 * ada,
    intent: m3b_iid,
  }
  let mk_high_tx = fn(signers) {
    Transaction {
      ..placeholder,
      inputs: [
        vault_input(own_ref(), policy_h, st0),
        key_input(ext_ref(0), m3b_k4, 5 * ada),
      ],
      outputs: [
        vault_output(policy_h, st1),
        key_out(m3b_k2, 2 * ada),
        key_out(m3b_k4, 4700000),
      ],
      fee: 300000,
      validity_range: grant_interval(1709251200000, 1709251260000),
      extra_signatories: signers,
    }
  }
  let no_quorum_rej = fn() {
    transition.validate_spend(
      genesis32,
      Some(st0),
      envelope_for(st0, 0, pay_high),
      own_ref(),
      mk_high_tx([m3b_k2, m3b_k3, m3b_k1]),
    )
  }
  let quorum_ok = transition.validate_spend(
    genesis32,
    Some(st0),
    envelope_for(st0, 0, pay_high),
    own_ref(),
    mk_high_tx([m3b_k1, m3b_k2, m3b_k3, m3b_k4]),
  )

  // Foreign asset attachment limit (max_attachment = 2_000_000)
  let c_usdm = [
    Counter {
      scope: 0,
      id: vid,
      asset: usdm,
      kind: 0,
      index: 0,
      spent: 500,
      count: 1,
    },
    Counter {
      scope: 0,
      id: vid,
      asset: usdm,
      kind: 1,
      index: 19783,
      spent: 500,
      count: 1,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: usdm,
      kind: 0,
      index: 0,
      spent: 500,
      count: 1,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: usdm,
      kind: 1,
      index: 19783,
      spent: 500,
      count: 1,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: usdm,
      kind: 0,
      index: 0,
      spent: 500,
      count: 1,
    },
    Counter {
      scope: 2,
      id: m3b_mid,
      asset: usdm,
      kind: 1,
      index: 19783,
      spent: 500,
      count: 1,
    },
  ]
  let st_u = VaultState {
    ..st0,
    nonce: 2,
    balances: [
      Balance { asset: ada_asset, principal: 20 * ada, accrued: 0 },
      Balance { asset: usdm, principal: 49500, accrued: 0 },
    ],
    counters: c_usdm,
  }
  let pay_u = Pay {
    grant: m3b_gid,
    merchant: m3b_mid,
    asset: usdm,
    q: 500,
    intent: m3b_iid,
  }
  let mk_u_tx = fn(att) {
    let merch_val = assets.merge(
      assets.from_lovelace(att),
      assets.from_asset(foreign_policy, #"5553444d", 500),
    )
    Transaction {
      ..placeholder,
      inputs: [
        vault_input(own_ref(), policy_h, st0),
        key_input(ext_ref(0), m3b_k4, 5 * ada),
      ],
      outputs: [
        vault_output(policy_h, st_u),
        Output {
          address: addr_key(m3b_k2),
          value: merch_val,
          datum: NoDatum,
          reference_script: None,
        },
        key_out(m3b_k4, 4700000 - att),
      ],
      fee: 300000,
      validity_range: grant_interval(1709251200000, 1709251260000),
      extra_signatories: [m3b_k2, m3b_k3],
    }
  }
  let att_over_rej = fn() {
    transition.validate_spend(
      genesis32,
      Some(st0),
      envelope_for(st0, 0, pay_u),
      own_ref(),
      mk_u_tx(2500000),
    )
  }
  let att_ok = transition.validate_spend(
    genesis32,
    Some(st0),
    envelope_for(st0, 0, pay_u),
    own_ref(),
    mk_u_tx(1500000),
  )
  when denied is {
    None -> quorum_ok && att_ok
    Some(0) -> no_quorum_rej()
    Some(1) -> att_over_rej()
    _ -> True
  }
}

test m03b_pay_enforces_approval_above_and_max_attachment() {
  pay_approval_case(None)
}

test m03b_pay_rejects_missing_approval_quorum() fail {
  pay_approval_case(Some(0))
}

test m03b_pay_rejects_attachment_over_limit() fail {
  pay_approval_case(Some(1))
}

fn configure_case(denied: Option<Int>) -> Bool {
  let vid = identity.vault_id(policy_h)
  let kept_c = [
    Counter {
      scope: 0,
      id: vid,
      asset: ada_asset,
      kind: 1,
      index: 19783,
      spent: 1 * ada,
      count: 1,
    },
    Counter {
      scope: 1,
      id: m3b_gid,
      asset: ada_asset,
      kind: 1,
      index: 19783,
      spent: 1 * ada,
      count: 1,
    },
  ]
  let st0 = m3b_policy_state(kept_c, [], None, 2000000)
  let bad_win = Window {
    kind: 1,
    anchor_ms: 0,
    length_ms: 86400000,
    cap: Some(9999999),
    count: Some(9),
  }
  let mutated_rule = m3b_rule(
    ada_asset,
    Some(2000000),
    Some(20000000),
    Some(10),
    [bad_win],
    [],
    None,
    2000000,
  )
  expect [_, usdm_r] = st0.settings.vault_rules
  let bad_win_settings = Settings {
    ..st0.settings,
    vault_rules: [mutated_rule, usdm_r],
  }
  let cfg_bad_win = Configure {
    settings: bad_win_settings,
    grants: st0.grants,
    paused: False,
  }
  let st_cfg_bad = VaultState {
    ..st0,
    version: 2,
    nonce: 2,
    settings: bad_win_settings,
  }
  let mk_cfg_tx = fn(next_st) {
    Transaction {
      ..placeholder,
      inputs: [vault_input(own_ref(), policy_h, st0)],
      outputs: [vault_output(policy_h, next_st)],
      extra_signatories: [m3b_k1, m3b_k4],
    }
  }
  let win_freeze_rej = fn() {
    configure_ok(st0, envelope_for(st0, 0, cfg_bad_win), mk_cfg_tx(st_cfg_bad))
  }

  // Dropping grant (empty grants list) instead of tombstoning rejected
  let cfg_drop = Configure { settings: st0.settings, grants: [], paused: False }
  let st_drop = VaultState { ..st0, version: 2, nonce: 2, grants: [] }
  let drop_rej = fn() {
    configure_ok(st0, envelope_for(st0, 0, cfg_drop), mk_cfg_tx(st_drop))
  }

  // Changing fee bps rejected
  let bad_fee_s = Settings {
    ..st0.settings,
    fee: Fee { ..st0.settings.fee, bps: 25 },
  }
  let cfg_fee = Configure {
    settings: bad_fee_s,
    grants: st0.grants,
    paused: False,
  }
  let st_fee = VaultState { ..st0, version: 2, nonce: 2, settings: bad_fee_s }
  let fee_rej = fn() {
    configure_ok(st0, envelope_for(st0, 0, cfg_fee), mk_cfg_tx(st_fee))
  }

  // Tombstoning grant preserves counters; altering counters rejected
  expect [g0] = st0.grants
  let tomb_grants = [Grant { ..g0, active: False }]
  let cfg_ok = Configure {
    settings: st0.settings,
    grants: tomb_grants,
    paused: False,
  }
  let st_ok = VaultState { ..st0, version: 2, nonce: 2, grants: tomb_grants }
  let st_tampered_c = VaultState { ..st_ok, counters: [] }
  let cfg_tomb_ok = configure_ok(
    st0,
    envelope_for(st0, 0, cfg_ok),
    mk_cfg_tx(st_ok),
  )
  let cfg_tamper_rej = fn() {
    configure_ok(st0, envelope_for(st0, 0, cfg_ok), mk_cfg_tx(st_tampered_c))
  }

  // Fund & Rotate preserve counters
  let st_fund = VaultState {
    ..st0,
    nonce: 2,
    balances: [
      Balance { asset: ada_asset, principal: 25 * ada, accrued: 0 },
      Balance {
        asset: AssetId { policy: foreign_policy, name: #"5553444d" },
        principal: 50000,
        accrued: 0,
      },
    ],
  }
  let fund_ok = transition.validate_spend(
    genesis32,
    Some(st0),
    envelope_for(st0, 0, Fund { asset: ada_asset, q: 5 * ada }),
    own_ref(),
    mk_cfg_tx(st_fund),
  )
  let rot_owners = Owners { threshold: 1, keys: [m3b_k1] }
  let st_rot = VaultState { ..st0, version: 2, nonce: 2, owners: rot_owners }
  let rot_ok = transition.validate_spend(
    genesis32,
    Some(st0),
    envelope_for(st0, 0, Rotate { owners: rot_owners, recovery: st0.recovery }),
    own_ref(),
    mk_cfg_tx(st_rot),
  )

  // Start / Cancel / Finish preserve counters
  let start_act = Start { new_owners: rot_owners }
  let st_started = VaultState {
    ..st0,
    version: 2,
    nonce: 2,
    paused: True,
    pending: Some(Pending { new_owners: rot_owners, start_ms: 1000 }),
  }
  let tx_start = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, st0)],
    outputs: [vault_output(policy_h, st_started)],
    validity_range: grant_interval(500, 1000),
    extra_signatories: [m3b_k1, m3b_k4],
  }
  let start_ok = transition.validate_spend(
    genesis32,
    Some(st0),
    envelope_for(st0, 0, start_act),
    own_ref(),
    tx_start,
  )
  let st_canceled = VaultState {
    ..st_started,
    version: 3,
    nonce: 3,
    paused: False,
    pending: None,
  }
  let tx_cancel = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, st_started)],
    outputs: [vault_output(policy_h, st_canceled)],
    extra_signatories: [m3b_k1, m3b_k4],
  }
  let cancel_ok = transition.validate_spend(
    genesis32,
    Some(st_started),
    envelope_for(st_started, 0, Cancel),
    own_ref(),
    tx_cancel,
  )
  let st_finished = VaultState {
    ..st_started,
    version: 3,
    nonce: 3,
    owners: rot_owners,
    paused: False,
    grants: tomb_grants,
    pending: None,
  }
  let tx_finish = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, st_started)],
    outputs: [vault_output(policy_h, st_finished)],
    validity_range: grant_interval(61001, 120000),
    extra_signatories: [m3b_k1, m3b_k4],
  }
  let finish_ok = transition.validate_spend(
    genesis32,
    Some(st_started),
    envelope_for(st_started, 0, Finish),
    own_ref(),
    tx_finish,
  )
  when denied is {
    None ->
      cfg_tomb_ok && fund_ok && rot_ok && start_ok && cancel_ok && finish_ok
    Some(0) -> win_freeze_rej()
    Some(1) -> drop_rej()
    Some(2) -> fee_rej()
    Some(3) -> cfg_tamper_rej()
    _ -> True
  }
}

test m03b_configure_freeze_and_counter_preservation() {
  configure_case(None)
}

test m03b_configure_rejects_dropped_window() fail {
  configure_case(Some(0))
}

test m03b_configure_rejects_dropped_grant() fail {
  configure_case(Some(1))
}

test m03b_configure_rejects_fee_change() fail {
  configure_case(Some(2))
}

test m03b_configure_rejects_tampered_counters() fail {
  configure_case(Some(3))
}

// ------------------------------------------------ v2/guard ---

const other_vault: ByteArray =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

fn create_tx_of(st: VaultState) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [key_input(seed_ref(), key1, 20 * ada)],
    outputs: [vault_output(policy_h, st)],
    mint: assets.from_asset(policy_h, marker_name, 1),
    extra_signatories: [key1, key2],
  }
}

fn create_core(tx: Transaction) -> Bool {
  identity.validate_create(
    genesis32,
    seed_ref(),
    owners_hash(owners_2of3()),
    policy_h,
    tx,
  )
}

fn create_guard(st: VaultState) -> Bool {
  guard.validate_guard(policy_h, with_guard(create_tx_of(st)))
}

/// Core's view of a Configure that pauses the vault, with the withdrawal and
/// redeemer lists under test.
fn pause_core(alter: fn(Transaction) -> Transaction) -> Bool {
  let st = initial_state()
  let next = VaultState { ..st, version: 1, nonce: 1, paused: True }
  let env = envelope_for(
    st,
    0,
    Configure { settings: st.settings, grants: st.grants, paused: True },
  )
  let tx = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, st)],
    outputs: [vault_output(policy_h, next)],
    extra_signatories: [key1, key2],
  }
  transition.validate_spend(genesis32, Some(st), env, own_ref(), alter(tx))
}

fn guard_for(tx: Transaction, vault: ByteArray, amount: Int) -> Transaction {
  let raw: Data = vault
  let credential = Script(guard_hash)
  Transaction {
    ..tx,
    withdrawals: [Pair(credential, amount)],
    redeemers: [Pair(WithdrawPurpose(credential), raw)],
  }
}

test guard_create_ok() {
  create_core(with_guard(create_tx_of(create_state()))) && create_guard(
    create_state(),
  )
}

test guard_missing_on_create_denied() fail {
  create_core(create_tx_of(create_state()))
}

test guard_configure_ok() {
  pause_core(with_guard)
}

test guard_missing_on_configure_denied() fail {
  pause_core(fn(tx) { tx })
}

test guard_run_for_other_vault_denied() fail {
  pause_core(fn(tx) { guard_for(tx, other_vault, 0) })
}

test guard_with_reward_denied() fail {
  pause_core(fn(tx) { guard_for(tx, policy_h, 1) })
}

test guard_of_other_script_denied() fail {
  pause_core(
    fn(tx) {
      let raw: Data = policy_h
      let credential = Script(other_vault)
      Transaction {
        ..tx,
        withdrawals: [Pair(credential, 0)],
        redeemers: [Pair(WithdrawPurpose(credential), raw)],
      }
    },
  )
}

test guard_next_to_second_withdrawal_denied() fail {
  pause_core(
    fn(tx) {
      let guarded_tx = with_guard(tx)
      Transaction {
        ..guarded_tx,
        withdrawals: [Pair(Script(other_vault), 0), ..guarded_tx.withdrawals],
      }
    },
  )
}

/// Starting states the guard must refuse, all otherwise well formed.
test guard_rejects_bad_starting_states() {
  let st = create_state()
  let spent = Counter {
    scope: scope_vault,
    id: identity.vault_id(policy_h),
    asset: ada_asset,
    kind: kind_life,
    index: 0,
    spent: 1,
    count: 1,
  }
  let pending = Pending { new_owners: owners_1of1(), start_ms: 1 }
  let fee = st.settings.fee
  and {
    create_guard(st),
    !create_guard(VaultState { ..st, version: 1 }),
    !create_guard(VaultState { ..st, nonce: 1 }),
    !create_guard(VaultState { ..st, paused: True }),
    !create_guard(VaultState { ..st, grants: [base_grant()] }),
    !create_guard(VaultState { ..st, counters: [spent] }),
    !create_guard(VaultState { ..st, pending: Some(pending) }),
    !create_guard(
      VaultState {
        ..st,
        balances: [Balance { asset: ada_asset, principal: 1 * ada, accrued: 1 }],
      },
    ),
    !create_guard(
      VaultState {
        ..st,
        settings: Settings { ..st.settings, fee: Fee { ..fee, bps: 10001 } },
      },
    ),
  }
}

test guard_rejects_settings_out_of_bounds() {
  let st = create_state()
  let with_hours = fn(start, end) {
    let rule = Rule {
      ..base_rule(Some(5 * ada), Some(10)),
      hours: [HourSpan { start, end }],
    }
    VaultState {
      ..st,
      settings: Settings { ..st.settings, vault_rules: [rule] },
    }
  }
  create_guard(with_hours(9, 18)) && !create_guard(with_hours(18, 9)) && !create_guard(
    with_hours(9, 25),
  )
}

test create_for_other_owners_denied() fail {
  let st = VaultState { ..create_state(), owners: owners_1of1() }
  let tx = Transaction { ..create_tx_of(st), extra_signatories: [key1] }
  create_core(with_guard(tx))
}

/// A withdraw that is valid except for the envelope under test.
fn withdraw_with(alter: fn(SpendEnvelope) -> SpendEnvelope) -> Bool {
  let st = initial_state()
  let next = VaultState {
    ..st,
    nonce: 1,
    balances: [Balance { asset: ada_asset, principal: 6 * ada, accrued: 0 }],
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [vault_input(own_ref(), policy_h, st)],
    outputs: [vault_output(policy_h, next), key_out(key1, 4 * ada)],
    extra_signatories: [key1, key2],
  }
  let env = envelope_for(st, 0, Withdraw { asset: ada_asset, q: 4 * ada })
  transition.validate_spend(genesis32, Some(st), alter(env), own_ref(), tx)
}

test envelope_matching_state_ok() {
  withdraw_with(fn(e) { e })
}

test envelope_for_other_utxo_denied() fail {
  withdraw_with(fn(e) { SpendEnvelope { ..e, ref: ext_ref(7) } })
}

test envelope_with_other_version_denied() fail {
  withdraw_with(fn(e) { SpendEnvelope { ..e, version: e.version + 1 } })
}

test envelope_with_other_nonce_denied() fail {
  withdraw_with(fn(e) { SpendEnvelope { ..e, nonce: e.nonce + 1 } })
}

/// A transaction without any output of the named vault proves nothing.
test guard_without_vault_output_denied() fail {
  guard.validate_guard(other_vault, with_guard(create_tx_of(create_state())))
}
