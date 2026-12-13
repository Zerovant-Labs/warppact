//// WarpPact Protocol V2 core validator: one Plutus V3 multi-purpose script
//// per vault, parameterized in exact order by (genesis32, seed, initialOwnersHash32).
////
//// Mint redeemer uses Action indices Create(0) and Close(6).
//// Spend redeemer uses SpendEnvelope(ref, version, nonce, reserveIncrease, action).
//// All other script purposes are rejected.

use cardano/address.{Address, VerificationKey as KeyCredential}
use cardano/assets.{PolicyId, from_asset, from_lovelace}
use cardano/certificate.{RegisterCredential}
use cardano/script_context.{Publishing, ScriptContext, Withdrawing}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Spend, Transaction,
  placeholder,
}
use v2/core/identity
use v2/core/transition
use v2/core/types.{
  Action, Balance, Close, Create, Fee, Fund, Owners, Settings, SpendEnvelope,
  VaultState, ada_asset, marker_name, owners_hash,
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
  let owner_addr =
    Address { payment_credential: KeyCredential(test_owner), stake_credential: None }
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
  let tx =
    Transaction {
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
  let tx =
    Transaction {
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
  let tx =
    Transaction {
      ..placeholder,
      inputs: [Input { output_reference: test_own_ref(), output: test_vault_out(st0) }],
      outputs: [test_vault_out(st1)],
      extra_signatories: [test_owner],
    }
  let env =
    SpendEnvelope {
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
  let env =
    SpendEnvelope {
      ref: test_own_ref(),
      version: 0,
      nonce: 0,
      reserve_increase: 0,
      action: Close,
    }
  let env_raw: Data = env
  let tx =
    Transaction {
      ..placeholder,
      inputs: [Input { output_reference: test_own_ref(), output: test_vault_out(st0) }],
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
  let tx =
    Transaction {
      ..placeholder,
      inputs: [Input { output_reference: test_own_ref(), output: test_vault_out(st0) }],
      outputs: [test_vault_out(st1)],
      extra_signatories: [test_owner],
    }
  let env =
    SpendEnvelope {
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
