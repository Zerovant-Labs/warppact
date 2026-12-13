//// Unit tests for WarpPact V2 core modules (C-GAP-07, C-V2-04, C-P0-01, C-WP-01, C-INV-01).

use aiken/cbor
use aiken/interval.{Finite, Interval, IntervalBound}
use aiken/primitive/bytearray
use cardano/address.{Address, Inline, Script, VerificationKey}
use cardano/assets
use cardano/certificate.{RegisterCredential}
use cardano/governance.{NicePoll, ProposalProcedure}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, NoDatum, Output, OutputReference, Spend,
  Transaction, placeholder,
}
use v2/core/composition
use v2/core/identity
use v2/core/transition
use v2/core/types.{
  Allocate, AssetId, AssetThreshold, Balance, Cancel, Close, Configure, Create,
  Fee, Finish, Fund, Grant, Merchant, Owners, Pay, Pending, Recovery, Rotate,
  Rule, Settings, SpendEnvelope, Start, Sweep, VaultState, Withdraw, ada_asset,
  is_well_formed_state, marker_name, owners_hash,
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
    fee: Fee {
      bps: 25,
      destination: addr_key(key1),
      threshold_by_asset: [],
    },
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
  let raw_env: Data =
    SpendEnvelope {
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
  let expected_owners_cbor: ByteArray =
    #"d8799f029f581c11111111111111111111111111111111111111111111111111111111581c22222222222222222222222222222222222222222222222222222222581c33333333333333333333333333333333333333333333333333333333ffff"
  let expected_owners_hash: ByteArray =
    #"0cf6cce71ac5f710677cbd9f40a113fe818acaf2e5d1ada42fd56dc8142709b4"
  let expected_state_cbor: ByteArray =
    #"d8799f0000d8799f029f581c11111111111111111111111111111111111111111111111111111111581c22222222222222222222222222222222222222222222222222222222581c33333333333333333333333333333333333333333333333333333333ffffd87a80d879801a001e84809fd8799fd8799f4040ff1a0098968000ffffd8799f9fd8799fd8799f4040ffd8799f1a004c4b40ffd8799f1a017d7840ffd8799f0aff8080d87a801a001e84801a001e84801a004c4b40ffff9fd8799f5820aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaad8799fd8799f581c22222222222222222222222222222222222222222222222222222222ffd87a80ff9fd8799fd8799f4040ffd8799f1a004c4b40ffd8799f1a017d7840ffd87a808080d87a801a001e84801a001e84801a004c4b40ffffffff9fd8799fd8799f581c33333333333333333333333333333333333333333333333333333333ffd87a80ffffd8799f1819d8799fd8799f581c11111111111111111111111111111111111111111111111111111111ffd87a80ff80ffd8799f019f581c11111111111111111111111111111111111111111111111111111111ffffff9fd8799f5820bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb581c22222222222222222222222222222222222222222222222222222222d87a801903e81a055d4a80d87a809fd8799fd8799f4040ffd8799f1a004c4b40ffd8799f1a017d7840ffd87a808080d87a801a001e84801a001e84801a004c4b40ffffffff80d87a80ff"
  let expected_env_cbor: ByteArray =
    #"d8799fd8799f5820000000000000000000000000000000000000000000000000000000000000000000ff000000d87c9f5820bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb5820aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaad8799f4040ff1a001e84805820ccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccffff"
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
  let bad_owners =
    VaultState { ..initial_state(), owners: Owners { threshold: 2, keys: [key2, key1] } }
  let bad_bps =
    VaultState {
      ..initial_state(),
      settings: Settings {
        ..base_settings(),
        fee: Fee { bps: 101, destination: addr_key(key1), threshold_by_asset: [] },
      },
    }
  let bad_grant_dates =
    VaultState {
      ..initial_state(),
      grants: [Grant { ..base_grant(), start: 2000, end: 1000 }],
    }
  !is_well_formed_state(bad_owners) && !is_well_formed_state(bad_bps) && !is_well_formed_state(bad_grant_dates)
}

test c_v2_04_spend_rejects_create_action() fail {
  let st = create_state()
  let tx =
    Transaction {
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
  ) && (raw == raw)
}

// ------------------------------------------------ C-P0-01: ContractsLibrary ---

test c_p0_01_composition_predicates_ok() {
  let tx =
    Transaction {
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
        value: assets.from_lovelace(2 * ada) |> assets.add(policy_h, marker_name, 1),
        datum: NoDatum,
        reference_script: None,
      },
      policy_h,
    ) == Some(marker_name),
    composition.check_fee_cap(tx, 500000),
    composition.check_no_denied(tx, policy_h, [addr_key(key4)]),
    composition.check_allowlist(tx, policy_h, [addr_key(key2)]),
    composition.check_no_hidden_outflows(tx),
    composition.check_allowed_assets_moved(tx, policy_h, [Pair(foreign_policy, [#"5553444d"])]),
  }
}

test c_p0_01_rejects_disallowed_asset_movement() {
  let tx =
    Transaction {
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
  let next_st =
    VaultState {
      ..st,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 10 * ada - 2005000, accrued: 5000 }],
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(own_ref(), policy_h, st), key_input(ext_ref(0), key4, 5 * ada)],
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
  let tx =
    Transaction {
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
  let tx =
    Transaction {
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
  let tx_cert =
    Transaction {
      ..placeholder,
      outputs: [key_out(key2, 2 * ada)],
      fee: 300000,
      certificates: [RegisterCredential { credential: VerificationKey(key5), deposit: Never }],
    }
  let tx_donation =
    Transaction {
      ..placeholder,
      outputs: [key_out(key2, 2 * ada)],
      fee: 300000,
      treasury_donation: Some(1000000),
    }
  let tx_proposal =
    Transaction {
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
    !composition.settings_outputs_allowed(tx_cert, policy_h, st.settings, [addr_key(key2)], 2 * ada),
    !composition.settings_outputs_allowed(tx_donation, policy_h, st.settings, [addr_key(key2)], 2 * ada),
    !composition.settings_outputs_allowed(tx_proposal, policy_h, st.settings, [addr_key(key2)], 2 * ada),
  }
}

test c_gap_07_pay_rejects_window_exceeding_120s_or_grant_end() fail {
  let st = initial_state()
  let next_st =
    VaultState {
      ..st,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 10 * ada - 2005000, accrued: 5000 }],
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(own_ref(), policy_h, st), key_input(ext_ref(0), key4, 5 * ada)],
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
  let c_tx =
    Transaction {
      ..placeholder,
      inputs: [key_input(seed_ref(), key1, 20 * ada)],
      outputs: [vault_output(policy_h, c_st), key_out(key1, 7 * ada)],
      mint: assets.from_asset(policy_h, marker_name, 1),
      extra_signatories: [key1, key2],
    }

  let fund_next =
    VaultState {
      ..c_st,
      nonce: 1,
      reserve: 3 * ada,
      balances: [Balance { asset: ada_asset, principal: 15 * ada, accrued: 0 }],
    }
  let fund_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(own_ref(), policy_h, c_st), key_input(ext_ref(0), key1, 8 * ada)],
      outputs: [vault_output(policy_h, fund_next)],
      extra_signatories: [key1, key3],
    }

  let cfg_next =
    VaultState {
      ..c_st,
      version: 1,
      nonce: 1,
      paused: True,
      grants: [base_grant()],
    }
  let cfg_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(own_ref(), policy_h, c_st)],
      outputs: [vault_output(policy_h, cfg_next)],
      extra_signatories: [key2, key3],
    }

  let w_next =
    VaultState {
      ..c_st,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 6 * ada, accrued: 0 }],
    }
  let w_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(own_ref(), policy_h, c_st)],
      outputs: [vault_output(policy_h, w_next), key_out(key1, 4 * ada)],
      extra_signatories: [key1, key2],
    }

  let accrued_st =
    VaultState {
      ..c_st,
      balances: [Balance { asset: ada_asset, principal: 8 * ada, accrued: 500000 }],
    }
  let sweep_next =
    VaultState {
      ..accrued_st,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 8 * ada, accrued: 0 }],
    }
  let sweep_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(own_ref(), policy_h, accrued_st)],
      outputs: [vault_output(policy_h, sweep_next), key_out(key1, 500000)],
      extra_signatories: [key1, key2],
    }

  let alloc_next =
    VaultState {
      ..c_st,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 7 * ada, accrued: 0 }],
    }
  let alloc_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(own_ref(), policy_h, c_st)],
      outputs: [
        vault_output(policy_h, alloc_next),
        Output {
          address: Address { payment_credential: Script(foreign_policy), stake_credential: None },
          value: assets.from_lovelace(3 * ada) |> assets.add(foreign_policy, #"4c4f434b", 1),
          datum: DatumHash(lock_datum_hash),
          reference_script: None,
        },
      ],
      mint: assets.from_asset(foreign_policy, #"4c4f434b", 1),
      extra_signatories: [key1, key2],
    }

  let close_env = envelope_for(accrued_st, 0, Close)
  let close_raw: Data = close_env
  let close_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(own_ref(), policy_h, accrued_st)],
      outputs: [key_out(key1, 10 * ada + 500000)],
      mint: assets.from_asset(policy_h, marker_name, -1),
      extra_signatories: [key1, key2],
      redeemers: [Pair(Spend(own_ref()), close_raw)],
    }

  and {
    identity.validate_create(genesis32, seed_ref(), owners_hash(owners_2of3()), policy_h, c_tx),
    transition.validate_spend(
      genesis32,
      Some(c_st),
      envelope_for(c_st, 1 * ada, Fund { asset: ada_asset, q: 5 * ada }),
      own_ref(),
      fund_tx,
    ),
    transition.validate_spend(
      genesis32,
      Some(c_st),
      envelope_for(c_st, 0, Configure { settings: c_st.settings, grants: [base_grant()], paused: True }),
      own_ref(),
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
          target_address: Address { payment_credential: Script(foreign_policy), stake_credential: None },
          datum_hash: lock_datum_hash,
          asset: ada_asset,
          q: 3 * ada,
        },
      ),
      own_ref(),
      alloc_tx,
    ),
    identity.validate_destroy(policy_h, close_tx),
    transition.validate_spend(genesis32, Some(accrued_st), close_env, own_ref(), close_tx),
  }
}

test c_wp_01_rejects_insufficient_owner_threshold_on_withdraw() {
  let st = initial_state()
  let w_next =
    VaultState {
      ..st,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 6 * ada, accrued: 0 }],
    }
  let tx_one_sig =
    Transaction {
      ..placeholder,
      inputs: [vault_input(own_ref(), policy_h, st)],
      outputs: [vault_output(policy_h, w_next), key_out(key1, 4 * ada)],
      extra_signatories: [key1],
    }
  !transition.validate_spend(
    genesis32,
    Some(st),
    envelope_for(st, 0, Withdraw { asset: ada_asset, q: 4 * ada }),
    own_ref(),
    tx_one_sig,
  )
}

test c_wp_01_rejects_withdraw_to_non_first_owner() {
  let st = initial_state()
  let w_next =
    VaultState {
      ..st,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 6 * ada, accrued: 0 }],
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(own_ref(), policy_h, st)],
      outputs: [vault_output(policy_h, w_next), key_out(key2, 4 * ada)],
      extra_signatories: [key1, key2],
    }
  !transition.validate_spend(
    genesis32,
    Some(st),
    envelope_for(st, 0, Withdraw { asset: ada_asset, q: 4 * ada }),
    own_ref(),
    tx,
  )
}

test c_wp_01_sweep_rejects_below_threshold() {
  let st =
    VaultState {
      ..initial_state(),
      balances: [Balance { asset: ada_asset, principal: 8 * ada, accrued: 500000 }],
      settings: Settings {
        ..base_settings(),
        fee: Fee {
          bps: 25,
          destination: addr_key(key1),
          threshold_by_asset: [AssetThreshold { asset: ada_asset, threshold: 1000000 }],
        },
      },
    }
  let sweep_next =
    VaultState {
      ..st,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 8 * ada, accrued: 0 }],
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(own_ref(), policy_h, st)],
      outputs: [vault_output(policy_h, sweep_next), key_out(key1, 500000)],
      extra_signatories: [key1, key2],
    }
  !transition.validate_spend(
    genesis32,
    Some(st),
    envelope_for(st, 0, Sweep { asset: ada_asset }),
    own_ref(),
    tx,
  )
}

test c_wp_01_rotate_and_recovery_lifecycle_ok() {
  let rec = Recovery { owners: Owners { threshold: 1, keys: [key4] }, delay_ms: 604800000 }
  let st = VaultState { ..initial_state(), recovery: Some(rec) }
  let new_owners = Owners { threshold: 1, keys: [key5] }

  let rot_next = VaultState { ..st, version: 1, nonce: 1, owners: new_owners }
  let rot_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(own_ref(), policy_h, st)],
      outputs: [vault_output(policy_h, rot_next)],
      extra_signatories: [key1, key2, key5],
    }

  let start_next =
    VaultState {
      ..st,
      nonce: 1,
      pending: Some(Pending { new_owners, start_ms: 1000000 }),
    }
  let start_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(own_ref(), policy_h, st)],
      outputs: [vault_output(policy_h, start_next)],
      validity_range: grant_interval(900000, 1000000),
      extra_signatories: [key4, key5],
    }

  let cancel_next = VaultState { ..start_next, nonce: 2, pending: None }
  let cancel_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(own_ref(), policy_h, start_next)],
      outputs: [vault_output(policy_h, cancel_next)],
      extra_signatories: [key1, key2],
    }

  let finish_next =
    VaultState {
      ..start_next,
      version: 1,
      nonce: 2,
      owners: new_owners,
      grants: [Grant { ..base_grant(), active: False }],
      pending: None,
    }
  let finish_tx =
    Transaction {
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

test c_wp_01_finish_rejects_before_delay() {
  let rec = Recovery { owners: Owners { threshold: 1, keys: [key4] }, delay_ms: 604800000 }
  let new_owners = Owners { threshold: 1, keys: [key5] }
  let pending_st =
    VaultState {
      ..initial_state(),
      recovery: Some(rec),
      pending: Some(Pending { new_owners, start_ms: 1000000 }),
    }
  let finish_next =
    VaultState {
      ..pending_st,
      version: 1,
      nonce: 1,
      owners: new_owners,
      grants: [Grant { ..base_grant(), active: False }],
      pending: None,
    }
  let early_tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(own_ref(), policy_h, pending_st)],
      outputs: [vault_output(policy_h, finish_next)],
      validity_range: grant_interval(1000000 + 604800000 - 1, 1000000 + 604860000),
      extra_signatories: [key4, key5],
    }
  !transition.validate_spend(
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
  let bad_out =
    Output {
      address: identity.account_address(policy_h),
      value: assets.from_lovelace(12 * ada) |> assets.add(policy_h, #"575031", 1),
      datum: InlineDatum(c_st),
      reference_script: None,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [key_input(seed_ref(), key1, 20 * ada)],
      outputs: [bad_out],
      mint: assets.from_asset(policy_h, #"575031", 1),
      extra_signatories: [key1, key2],
    }
  identity.validate_create(genesis32, seed_ref(), owners_hash(owners_2of3()), policy_h, tx)
}

test c_inv_01_create_rejects_double_marker_mint() fail {
  let c_st = create_state()
  let tx =
    Transaction {
      ..placeholder,
      inputs: [key_input(seed_ref(), key1, 20 * ada)],
      outputs: [vault_output(policy_h, c_st), key_out(key1, 5 * ada)],
      mint: assets.from_asset(policy_h, marker_name, 2),
      extra_signatories: [key1, key2],
    }
  identity.validate_create(genesis32, seed_ref(), owners_hash(owners_2of3()), policy_h, tx)
}

test c_inv_01_create_rejects_extra_foreign_mint() fail {
  let c_st = create_state()
  let tx =
    Transaction {
      ..placeholder,
      inputs: [key_input(seed_ref(), key1, 20 * ada)],
      outputs: [vault_output(policy_h, c_st)],
      mint: assets.from_asset(policy_h, marker_name, 1)
        |> assets.add(foreign_policy, #"46414b45", 1),
      extra_signatories: [key1, key2],
    }
  identity.validate_create(genesis32, seed_ref(), owners_hash(owners_2of3()), policy_h, tx)
}

test c_inv_01_create_rejects_staked_account_address() fail {
  let c_st = create_state()
  let staked =
    Output {
      address: Address {
        payment_credential: Script(policy_h),
        stake_credential: Some(Inline(VerificationKey(attacker_key))),
      },
      value: identity.expected_value(policy_h, c_st),
      datum: InlineDatum(c_st),
      reference_script: None,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [key_input(seed_ref(), key1, 20 * ada)],
      outputs: [staked],
      mint: assets.from_asset(policy_h, marker_name, 1),
      extra_signatories: [key1, key2],
    }
  identity.validate_create(genesis32, seed_ref(), owners_hash(owners_2of3()), policy_h, tx)
}

test c_inv_01_create_rejects_own_policy_in_balances() fail {
  let bad_st =
    VaultState {
      ..create_state(),
      balances: [
        Balance { asset: ada_asset, principal: 10 * ada, accrued: 0 },
        Balance { asset: AssetId { policy: policy_h, name: marker_name }, principal: 1, accrued: 0 },
      ],
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [key_input(seed_ref(), key1, 20 * ada)],
      outputs: [vault_output(policy_h, bad_st)],
      mint: assets.from_asset(policy_h, marker_name, 1),
      extra_signatories: [key1, key2],
    }
  identity.validate_create(genesis32, seed_ref(), owners_hash(owners_2of3()), policy_h, tx)
}

test c_inv_01_spend_rejects_marker_mint_on_fund() fail {
  let st = create_state()
  let fund_next =
    VaultState {
      ..st,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 15 * ada, accrued: 0 }],
    }
  let tx =
    Transaction {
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
  let alloc_next =
    VaultState {
      ..st,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 7 * ada, accrued: 0 }],
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(own_ref(), policy_h, st)],
      outputs: [
        vault_output(policy_h, alloc_next),
        Output {
          address: Address { payment_credential: Script(foreign_policy), stake_credential: None },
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
        target_address: Address { payment_credential: Script(foreign_policy), stake_credential: None },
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
  let fund_next =
    VaultState {
      ..st,
      nonce: 1,
      balances: [Balance { asset: ada_asset, principal: 15 * ada, accrued: 0 }],
    }
  let bad_successor =
    Output {
      address: identity.account_address(policy_h),
      value: assets.from_lovelace(17 * ada),
      datum: InlineDatum(fund_next),
      reference_script: None,
    }
  let tx =
    Transaction {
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
