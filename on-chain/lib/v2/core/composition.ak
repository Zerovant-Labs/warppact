//// ContractsLibrary v0.2.0 compositions for WarpPact V2 core (C-P0-01, C-GAP-07).
////
//// Composes upstream predicates from input-output-hk/contracts-library-aiken:
////   - event_triggered/vault_nft.{nft_of, validate}
////   - smart_wallet/mint.validate_burn
////   - smart_wallet/checks.members_signed
////   - smart_wallet/withdrawal_scripts/fee_cap_logic.{params_valid, fee_within_cap}
////   - smart_wallet/withdrawal_scripts/full_recipient_list_logic.{only_allowed_recipients, no_denied_recipients}
////   - smart_wallet/withdrawal_scripts/hidden_outflow_logic.no_hidden_outflows
////   - smart_wallet/withdrawal_scripts/asset_list_logic.only_allowed_assets_moved
////   - settings/utils.get_settings_datum and settings/types.SettingsDatum

use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Output, Transaction}
use contracts_library/event_triggered/types.{VaultNftParams}
use contracts_library/event_triggered/vault_nft
use contracts_library/settings/types as lib_settings_types
use contracts_library/settings/utils as lib_settings_utils
use contracts_library/smart_wallet/checks as wallet_checks
use contracts_library/smart_wallet/mint as wallet_mint
use contracts_library/smart_wallet/withdrawal_scripts/asset_list_logic
use contracts_library/smart_wallet/withdrawal_scripts/fee_cap_logic
use contracts_library/smart_wallet/withdrawal_scripts/full_recipient_list_logic
use contracts_library/smart_wallet/withdrawal_scripts/hidden_outflow_logic
use v2/core/types.{Owners, Settings, is_well_formed_owners, marker_name} as v2_core_types

/// M-of-N owner threshold check (1..5 unique keys) composed with
/// smart_wallet/checks.members_signed.
pub fn threshold_signed(owners: Owners, tx: Transaction) -> Bool {
  is_well_formed_owners(owners) && wallet_checks.members_signed(
    owners.keys,
    owners.threshold,
    tx.extra_signatories,
  )
}

/// Single-owner NFT mint predicate composed with event_triggered/vault_nft.validate.
pub fn single_owner_vault_nft(
  tx: Transaction,
  own_policy: PolicyId,
  owner_key: VerificationKeyHash,
) -> Bool {
  vault_nft.validate(
    tx,
    own_policy,
    VaultNftParams { authority: VerificationKey(owner_key) },
  )
}

/// Singleton marker resolution composed with event_triggered/vault_nft.nft_of.
pub fn resolve_marker_nft(output: Output, own_policy: PolicyId) -> Option<ByteArray> {
  vault_nft.nft_of(output, own_policy)
}

/// Negative singleton marker burn composed with smart_wallet/mint.validate_burn.
pub fn verify_marker_burn(own_policy: PolicyId, tx: Transaction) -> Bool {
  wallet_mint.validate_burn(own_policy, tx)
}

/// Fee cap predicate composed with fee_cap_logic.params_valid and fee_within_cap.
pub fn check_fee_cap(tx: Transaction, max_fee: Int) -> Bool {
  fee_cap_logic.params_valid(max_fee) && fee_cap_logic.fee_within_cap(
    tx,
    max_fee,
  )
}

/// Denylist + hidden outflow predicate composed with full_recipient_list_logic.no_denied_recipients.
pub fn check_no_denied(
  tx: Transaction,
  own_policy: PolicyId,
  denied: List<Address>,
) -> Bool {
  full_recipient_list_logic.no_denied_recipients(tx, Script(own_policy), denied)
}

/// Allowlist + hidden outflow predicate composed with full_recipient_list_logic.only_allowed_recipients.
pub fn check_allowlist(
  tx: Transaction,
  own_policy: PolicyId,
  allowed: List<Address>,
) -> Bool {
  full_recipient_list_logic.only_allowed_recipients(
    tx,
    Script(own_policy),
    allowed,
  )
}

/// Hidden outflow guard (no proposal procedures, no treasury donation, no deposit certs).
pub fn check_no_hidden_outflows(tx: Transaction) -> Bool {
  hidden_outflow_logic.no_hidden_outflows(tx)
}

/// Native asset movement guard composed with asset_list_logic.only_allowed_assets_moved.
pub fn check_allowed_assets_moved(
  tx: Transaction,
  own_policy: PolicyId,
  allowed: Pairs<PolicyId, List<AssetName>>,
) -> Bool {
  asset_list_logic.only_allowed_assets_moved(
    tx,
    Script(own_policy),
    marker_name,
    allowed,
  )
}

/// Full Settings + allowlist + denylist + fee cap composition (C-GAP-07).
pub fn settings_outputs_allowed(
  tx: Transaction,
  own_policy: PolicyId,
  settings: Settings,
  allowed_payouts: List<Address>,
  max_fee: Int,
) -> Bool {
  and {
    list.all(
      allowed_payouts,
      fn(addr) { !list.has(settings.denied_addresses, addr) },
    ),
    check_no_denied(tx, own_policy, settings.denied_addresses),
    check_allowlist(tx, own_policy, allowed_payouts),
    check_fee_cap(tx, max_fee),
  }
}

/// Optional reference Settings UTxO reader composed with settings/utils.get_settings_datum.
pub fn read_external_settings(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> lib_settings_types.SettingsDatum {
  lib_settings_utils.get_settings_datum(
    tx,
    settings_policy,
    settings_token_name,
  )
}
