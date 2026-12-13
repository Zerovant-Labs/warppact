//// WarpPact account identity: marker mint (Create) and retirement (Destroy).
////
//// Canonical specification: planning/04-FINANCIAL-PROTOCOL.md, "Identity and
//// wire types". One Plutus V3 multi-purpose validator instance per account,
//// parameterized by (owner key hash, seed OutputReference). Its hash H is the
//// account's enterprise script payment credential and the marker policy; the
//// marker asset name is "WP" (#"5750").
////
//// ContractsLibrary v0.2.0 composition (Apache-2.0, see
//// on-chain/THIRD-PARTY-NOTICES.md):
////   - Create calls `event_triggered/vault_nft.validate` with
////     `VaultNftParams { authority: VerificationKey(owner) }` (singleton mint
////     under own policy, authorized by the owner signature) and
////     `vault_nft.nft_of` to resolve the singleton on the account output.
////   - Destroy calls `smart_wallet/mint.validate_burn` (negative singleton).
//// The upstream predicates do not bind the seed, the name, the address, the
//// datum or the spend action; the team checks below add exactly those.

use aiken/collection/dict
use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Spend, Transaction,
}
use contracts_library/event_triggered/types.{VaultNftParams}
use contracts_library/event_triggered/vault_nft
use contracts_library/smart_wallet/mint as wallet_mint
use warppact/state.{AccountDatum, Close, SpendAction}

/// Marker asset name: "WP".
pub const marker_name: AssetName = #"5750"

/// Enterprise script address of account H (no stake credential).
pub fn account_address(h: PolicyId) -> Address {
  Address { payment_credential: Script(h), stake_credential: None }
}

/// Enterprise key address of the owner: the only owner payout destination.
pub fn owner_address(owner: VerificationKeyHash) -> Address {
  Address { payment_credential: VerificationKey(owner), stake_credential: None }
}

/// True when the value holds lovelace plus exactly one marker of `h` and
/// nothing else.
pub fn holds_only_marker(value: Assets, h: PolicyId) -> Bool {
  when assets.to_pairs(assets.without_lovelace(value)) is {
    [Pair(policy, names)] ->
      policy == h && dict.to_pairs(names) == [Pair(marker_name, 1)]
    _ -> False
  }
}

/// True when `mint` is exactly `quantity` markers of `h` and nothing else.
pub fn mints_exactly(mint: Assets, h: PolicyId, quantity: Int) -> Bool {
  when assets.to_pairs(mint) is {
    [Pair(policy, names)] ->
      policy == h && dict.to_pairs(names) == [Pair(marker_name, quantity)]
    _ -> False
  }
}

/// True when the payment credential of `address` is the script `h`.
pub fn pays_to_script(address: Address, h: PolicyId) -> Bool {
  address.payment_credential == Script(h)
}

/// Decode the state of an authentic account UTxO of instance `h`: exact
/// enterprise address, library-resolved singleton marker named "WP", no other
/// asset, no reference script and a well-formed inline V1 datum. Fails (and
/// thereby rejects) on any other shape.
pub fn account_state(output: Output, h: PolicyId) -> AccountDatum {
  expect output.address == account_address(h)
  expect vault_nft.nft_of(output, h) == Some(marker_name)
  expect holds_only_marker(output.value, h)
  expect None = output.reference_script
  expect InlineDatum(raw) = output.datum
  expect d: AccountDatum = raw
  expect state.is_well_formed(d)
  d
}

/// Mint Create: consume the parameter seed, owner authorizes through the
/// library vault NFT policy, mint exactly +1 marker and nothing else, and
/// produce exactly one output at the account payment credential holding the
/// initial state with lovelace >= reserve (principal >= 0).
pub fn validate_create(
  owner: VerificationKeyHash,
  seed: OutputReference,
  own_policy: PolicyId,
  tx: Transaction,
) -> Bool {
  let library_mint =
    vault_nft.validate(
      tx,
      own_policy,
      VaultNftParams { authority: VerificationKey(owner) },
    )
  let seed_spent =
    list.any(tx.inputs, fn(input) { input.output_reference == seed })
  expect [account] =
    list.filter(
      tx.outputs,
      fn(output) { pays_to_script(output.address, own_policy) },
    )
  let d = account_state(account, own_policy)
  let funded = assets.lovelace_of(account.value)
  and {
    library_mint?,
    seed_spent?,
    mints_exactly(tx.mint, own_policy, 1)?,
    (d == state.initial(d.reserve))?,
    (funded >= d.reserve)?,
    state.is_uint(funded)?,
  }
}

/// Mint Destroy: library burn predicate, exactly -1 marker and nothing else,
/// owner signature, exactly one authentic account input of this instance
/// spent with `Close`, and no output left at the account payment credential.
pub fn validate_destroy(
  owner: VerificationKeyHash,
  own_policy: PolicyId,
  tx: Transaction,
) -> Bool {
  let library_burn = wallet_mint.validate_burn(own_policy, tx)
  expect [account_input] =
    list.filter(
      tx.inputs,
      fn(input) { pays_to_script(input.output.address, own_policy) },
    )
  // Aiken drops unused let-bindings: force the authenticity decode.
  expect state.is_well_formed(account_state(account_input.output, own_policy))
  expect Some(raw_action) =
    pairs.get_first(tx.redeemers, Spend(account_input.output_reference))
  expect action: SpendAction = raw_action
  and {
    library_burn?,
    mints_exactly(tx.mint, own_policy, -1)?,
    list.has(tx.extra_signatories, owner)?,
    (action == Close)?,
    list.all(
      tx.outputs,
      fn(output) { !pays_to_script(output.address, own_policy) },
    )?,
  }
}

/// True when no input other than `own_ref` is locked by a script: the
/// restricted account transactions admit only key-controlled extra inputs.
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
