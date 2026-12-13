//// WarpPact Protocol V2 account identity: Create (mint 0) and Close (mint 6).
////
//// Canonical specification: planning/v2/04-FINANCIAL-PROTOCOL.md and
//// blueprint/v2/registry.json. Parameters (genesis32, seed, initialOwnersHash32)
//// apply to one multi-purpose Plutus V3 validator per vault. Its script hash H
//// is both the unstaked script payment credential and the marker policy id;
//// the marker asset name is "WP2" (#"575032").

use aiken/collection/dict
use aiken/collection/list
use aiken/collection/pairs
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{Assets, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Spend, Transaction,
}
use aiken/primitive/bytearray
use v2/core/composition
use v2/core/policy_bridge
use v2/core/types.{
  Close, SpendEnvelope, VaultState, ada_asset, is_hash32, is_uint,
  is_well_formed_state, marker_name, owners_hash,
}

/// Unstaked script address of vault H.
pub fn account_address(h: PolicyId) -> Address {
  Address { payment_credential: Script(h), stake_credential: None }
}

/// Unstaked enterprise key address for owner payouts (Withdraw / Close).
pub fn owner_address(owner: ByteArray) -> Address {
  Address { payment_credential: VerificationKey(owner), stake_credential: None }
}

/// 32-byte vault id: 28-byte marker policy right-padded with four zero bytes.
pub fn vault_id(h: PolicyId) -> ByteArray {
  bytearray.concat(h, #"00000000")
}

/// True when `mint` contains only `quantity` of (h, #"575032") and nothing else.
pub fn mints_exactly(mint: Assets, h: PolicyId, quantity: Int) -> Bool {
  when assets.to_pairs(mint) is {
    [Pair(policy, names)] ->
      policy == h && dict.to_pairs(names) == [Pair(marker_name, quantity)]
    _ -> False
  }
}

/// True when zero tokens are minted or burned under policy `h`.
pub fn no_marker_mint(mint: Assets, h: PolicyId) -> Bool {
  dict.is_empty(assets.tokens(mint, h))
}

/// True when the payment credential of `address` is script `h`.
pub fn pays_to_script(address: Address, h: PolicyId) -> Bool {
  address.payment_credential == Script(h)
}

/// Exact expected Assets value of a vault UTxO holding `d`:
/// reserve lovelace + 1 marker (h, "WP2") + each balance's (principal + accrued).
pub fn expected_value(h: PolicyId, d: VaultState) -> Assets {
  let base = assets.from_lovelace(d.reserve) |> assets.add(h, marker_name, 1)
  list.foldl(
    d.balances,
    base,
    fn(b, acc) {
      assets.add(acc, b.asset.policy, b.asset.name, b.principal + b.accrued)
    },
  )
}

/// Verify an already-decoded VaultState against an on-chain vault UTxO of
/// instance `h`: unstaked script address, library-resolved singleton marker
/// #"575032", no reference script, matching inline datum, ADA balance present,
/// no balance entry under own marker policy, and exact value multiset match.
pub fn check_account_output(
  output: Output,
  h: PolicyId,
  d: VaultState,
) -> Bool {
  expect output.address == account_address(h)
  expect composition.resolve_marker_nft(output, h) == Some(marker_name)
  expect None = output.reference_script
  let raw_d: Data = d
  expect output.datum == InlineDatum(raw_d)
  expect list.all(d.balances, fn(b) { b.asset.policy != h })
  expect list.any(d.balances, fn(b) { b.asset == ada_asset })
  expect output.value == expected_value(h, d)
  True
}

/// Verify a continuing vault successor output against an already-constructed
/// expected VaultState (skips redundant Data->VaultState decode and full
/// well-formedness re-traversal while keeping identical address/marker/datum/
/// value authenticity checks).
pub fn check_successor_output(
  output: Output,
  h: PolicyId,
  expected: VaultState,
) -> Bool {
  expect output.address == account_address(h)
  expect composition.resolve_marker_nft(output, h) == Some(marker_name)
  expect None = output.reference_script
  let raw_d: Data = expected
  and {
    output.datum == InlineDatum(raw_d),
    output.value == expected_value(h, expected),
  }
}

/// Authenticate and decode an on-chain vault UTxO of instance `h`.
pub fn account_state(output: Output, h: PolicyId) -> VaultState {
  expect output.address == account_address(h)
  expect composition.resolve_marker_nft(output, h) == Some(marker_name)
  expect None = output.reference_script
  expect InlineDatum(raw) = output.datum
  expect d: VaultState = raw
  expect is_well_formed_state(d)
  expect list.all(d.balances, fn(b) { b.asset.policy != h })
  expect list.any(d.balances, fn(b) { b.asset == ada_asset })
  expect output.value == expected_value(h, d)
  d
}

/// True when every input is a key-controlled input (no script inputs).
pub fn only_key_inputs(inputs: List<Input>) -> Bool {
  list.all(
    inputs,
    fn(input) {
      when input.output.address.payment_credential is {
        VerificationKey(_) -> True
        Script(_) -> False
      }
    },
  )
}

/// True when no input other than `own_ref` is locked by a script.
pub fn only_own_script_input(inputs: List<Input>, own_ref: OutputReference) -> Bool {
  list.all(
    inputs,
    fn(input) {
      input.output_reference == own_ref || when
        input.output.address.payment_credential
      is {
        VerificationKey(_) -> True
        Script(_) -> False
      }
    },
  )
}

/// Mint Create (constructor 0): bind parameters, consume seed, verify initial
/// owners hash & threshold signature (plus vault_nft.validate when 1-of-1),
/// mint exactly +1 marker "WP2" and nothing else, produce one unstaked inline
/// output at own script with version=0, nonce=0, unpaused, empty grants and
/// counters, pending=None, zero accruals, and exact value match.
pub fn validate_create(
  genesis32: ByteArray,
  seed: OutputReference,
  initial_owners_hash32: ByteArray,
  own_policy: PolicyId,
  tx: Transaction,
) -> Bool {
  let params_ok = and {
      is_hash32(genesis32),
      is_hash32(seed.transaction_id),
      is_uint(seed.output_index),
      is_hash32(initial_owners_hash32),
    }
  let seed_spent =
    list.any(tx.inputs, fn(input) { input.output_reference == seed })
  expect [account] =
    list.filter(
      tx.outputs,
      fn(output) { pays_to_script(output.address, own_policy) },
    )
  let d = account_state(account, own_policy)
  let single_nft_ok =
    when d.owners.keys is {
      [single_owner] ->
        if d.owners.threshold == 1 {
          composition.single_owner_vault_nft(tx, own_policy, single_owner)
        } else {
          False
        }
      _ -> True
    }
  and {
    params_ok?,
    seed_spent?,
    only_key_inputs(tx.inputs)?,
    mints_exactly(tx.mint, own_policy, 1)?,
    (owners_hash(d.owners) == initial_owners_hash32)?,
    composition.threshold_signed(d.owners, tx)?,
    single_nft_ok?,
    (d.version == 0)?,
    (d.nonce == 0)?,
    (!d.paused)?,
    (d.grants == [])?,
    (d.counters == [])?,
    (d.pending == None)?,
    list.all(d.balances, fn(b) { b.accrued == 0 })?,
    policy_bridge.validate_create_state(d)?,
    composition.check_no_hidden_outflows(tx)?,
    (tx.withdrawals == [])?,
  }
}

/// Mint Close (constructor 6): library burn predicate, exactly -1 marker
/// "WP2" and nothing else, owner threshold signature, one authentic input of
/// own instance spent with SpendEnvelope { action: Close, .. }, and no output
/// left at own script payment credential.
pub fn validate_destroy(own_policy: PolicyId, tx: Transaction) -> Bool {
  let library_burn = composition.verify_marker_burn(own_policy, tx)
  expect [account_input] =
    list.filter(
      tx.inputs,
      fn(input) { pays_to_script(input.output.address, own_policy) },
    )
  let current = account_state(account_input.output, own_policy)
  expect Some(raw_redeemer) =
    pairs.get_first(tx.redeemers, Spend(account_input.output_reference))
  expect env: SpendEnvelope = raw_redeemer
  and {
    library_burn?,
    mints_exactly(tx.mint, own_policy, -1)?,
    composition.threshold_signed(current.owners, tx)?,
    (env.action == Close)?,
    list.all(
      tx.outputs,
      fn(output) { !pays_to_script(output.address, own_policy) },
    )?,
  }
}
