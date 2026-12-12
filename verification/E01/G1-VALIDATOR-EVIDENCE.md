# E01 validator-side evidence pack (for the E07-T03 acceptance record)

Doc-only. Nothing here changes the validator, the blueprint or the vectors; G1 is frozen.

## Artifact under test

| Item | Value |
|---|---|
| Gate | G1, accepted by the lead; PR #39 merged as `39c71a0e03a38d669cfbbccabef911621b7ac6dd` (parents `07c637f` develop, `a90e7c7` E01) |
| Merged tree | `5817bbfcfc98c6fce59c19711e89f9040df6d758` (equal to the frozen candidate tree) |
| Blueprint | `blueprint/warppact-v1.json`, SHA-256 `ed71b822a6778832aaa1dbe95a6d38e5b43389b22aa72ad796065201b199baae` |
| Validator | `account.account`, Plutus V3, Aiken v1.1.24+bacbeb3, parameters (owner, seed) |
| Unapplied script hash | `3bbd037136e1af0fbd0030e893fdfc4836196711f30d0f472f835ba1` |
| Applied, ABI fixture instance | `ffc7accf6da7388059cd414a90ecd47799759b7c3b27e062722c8ee1` |
| Applied, second-owner instance | `531b96b3ea9284154cbd291d203cfe4f23c807c17911c386ccd33a2b` |
| Codec vectors | `blueprint/vectors-v1.json` (checked byte-for-byte by `E01-T03.test.mjs`) |

Every Aiken test listed below compiles into the same project as the published validator. The compiled (UPLC) checks run against
the applied script that is derived from this blueprint.

## How to reproduce

```sh
cd on-chain && aiken check            # 193 team tests (189 unit + 4 property x 100), 0 failures
node --test verification/E01/E01-T01.test.mjs verification/E01/E01-T02.test.mjs verification/E01/E01-T03.test.mjs
```

The last recorded results on the merged tree are T01 11/11, T02 22/22 and T03 41/41. The Strict run at `a90e7c7` exited 0 with log
SHA-256 `d5241023e9e8374fb9aa60b4d4ac744b63f9afe507e96504632298ecf95cde67`. GitHub CI run 48804009954 (attempt 2) was green.

Aiken tests live in `on-chain/lib/warppact/identity.test.ak` (I), `on-chain/lib/warppact/transition.test.ak` (T) and
`on-chain/validators/account.ak` (A). The compiled checks are in `verification/E01/E01-T0x.test.mjs`.

## Property map

The scope is validator-enforced only. Off-chain layers (engine, gateway, UI) are out of this pack.

### WP-01: only the owner administers and recovers

The ledger enforces this through `owner_signed` on Fund, Set, Revoke, Withdraw and Close/Destroy, and payouts are fixed to the
owner key address.

- T: `owner_only_rejects_set_by_other`, `owner_only_rejects_fund_by_other`, `owner_only_rejects_revoke_by_other`,
  `owner_only_rejects_withdraw_by_other`, `owner_only_rejects_close_by_other`, `owner_only_withdraw_pays_owner_not_signer`,
  `delegate_only_rejects_{set,fund,revoke,withdraw,close}_by_delegate`
- I: `library_origin_create_requires_owner_signature`, `library_origin_create_rejects_foreign_signer_only`,
  `library_origin_destroy_requires_owner`, `library_origin_close_requires_owner`, `library_origin_close_requires_full_payout`,
  `library_origin_close_rejects_payout_to_other_key`
- A: `library_origin_handler_close_other_owner_instance`
- Compiled: T02 "every action constructor is accepted through the compiled script"; T03 golden lifecycle
  (Create, Fund, Set, Revoke, Withdraw, Close+Destroy)

### WP-02: delegate authority cannot exceed its grant

Pay is valid only with an enabled mandate, the delegate's signature, the cap, the ceiling, the merchant and the expiry.

- T: `restricted_delegate_pay_ok`, `restricted_delegate_rejects_pay_before_grant`,
  `restricted_delegate_rejects_pay_beyond_principal`, `delegate_only_rejects_pay_signed_by_owner`,
  `delegate_only_rejects_pay_signed_by_other`, plus the WP-03 to WP-07 cases below
- Compiled: T03 `ledger_policy` (14 refusals plus the accepted control); T02 "compiled script enforces the Pay ledger policy
  independently of any client"

### WP-03: settled spend stays within the lifetime ceiling

The rule is `spent' = spent + amount <= ceiling`. Set may only lower the ceiling and may never go below `spent`.

- T: `lifetime_limit_rejects_one_over_ceiling`, `lifetime_limit_rejects_after_exhaustion`, `lifetime_limit_property`,
  `lifetime_limit_overspend_property`, `restricted_delegate_pay_exact_remaining_ok`, `mandate_lifecycle_rejects_raise_ceiling`,
  `mandate_lifecycle_rejects_ceiling_below_spent`, `mandate_lifecycle_ceiling_equal_spent_ok`,
  `mandate_lifecycle_regrant_after_revoke_keeps_spent`, `mandate_lifecycle_rejects_regrant_spent_reset`,
  `mandate_lifecycle_rejects_regrant_raise_after_revoke`, `mandate_lifecycle_rejects_fund_spent_reset`,
  `revoked_expired_rejects_revoke_resetting_spent`
- Compiled `ledger_policy`: `above_remaining_lifetime`, `successor_resets_budget`, `successor_raises_ceiling`

### WP-04: per-payment cap

The rule is `0 < amount <= cap`, and Set requires `0 < cap <= limit`.

- T: `cap_bounds_pay_cap_ok`, `cap_bounds_pay_one_lovelace_ok`, `cap_bounds_rejects_cap_plus_one`, `cap_bounds_rejects_zero`,
  `cap_bounds_rejects_negative`, `cap_bounds_rejects_set_zero_cap`, `cap_bounds_rejects_set_cap_above_limit`
- Compiled `ledger_policy`: `above_cap`, `zero_amount`

### WP-05: exact asset and destination

There must be exactly one merchant output carrying exactly `amount` lovelace, with no tokens and no reference script. The
merchant is an enterprise key address with a 28-byte hash.

- T: `fixed_output_rejects_other_recipient`, `fixed_output_rejects_missing_merchant_output`,
  `fixed_output_rejects_short_amount`, `fixed_output_rejects_extra_amount`, `fixed_output_rejects_native_asset_to_merchant`,
  `fixed_output_rejects_split_merchant_outputs`, `fixed_output_rejects_merchant_staked_variant`,
  `fixed_output_rejects_merchant_reference_script`, `fixed_output_rejects_third_party_output`,
  `fixed_output_rejects_two_change_outputs`, `fixed_output_rejects_change_with_token`, `fixed_output_rejects_change_with_datum`,
  `fixed_output_rejects_foreign_fee_input`, `fixed_output_rejects_fee_input_with_token`, `fixed_output_rejects_mint_during_pay`,
  `fixed_output_rejects_withdrawal_during_pay`, `fixed_output_rejects_certificate_during_pay`,
  `fixed_output_rejects_donation_during_pay`, `no_self_grant_rejects_script_merchant`, `no_self_grant_rejects_staked_merchant`,
  `no_self_grant_rejects_merchant_hash_{27,29,empty}`
- Compiled: `ledger_policy` cases `unapproved_merchant`, `split_merchant_outputs`, `native_asset_to_merchant` and
  `successor_redirects_merchant`; T02 "compiled Set refuses delegate and merchant key hashes that are not 28 bytes"
- Limitation (OQ-E01-1, KEEP_AS_MERGED): the merchant output's datum is not constrained.

### WP-06: the delegate cannot enlarge or replace its own authority

Pay's successor must equal the current datum with only `seq` and `spent` advanced. Set is owner-only, and the delegate, merchant
and owner must be distinct.

- T: `no_self_grant_rejects_raised_ceiling`, `no_self_grant_rejects_unchanged_spent`, `no_self_grant_rejects_raised_cap`,
  `no_self_grant_rejects_new_delegate`, `no_self_grant_rejects_new_merchant`, `no_self_grant_rejects_extended_expiry`,
  `no_self_grant_rejects_reserve_shift`, `no_self_grant_rejects_delegate_equal_owner`, `no_self_grant_rejects_merchant_is_delegate`,
  `no_self_grant_rejects_merchant_is_owner`, `no_self_grant_rejects_set_datum_mismatch`, `no_self_grant_set_other_merchant_ok`,
  `no_self_grant_delegate_hash_28_ok`, `no_self_grant_rejects_delegate_hash_{27,29,empty}`, `hash_lengths_fixture_sanity`,
  `delegate_only_rejects_set_by_delegate`
- Compiled `ledger_policy`: `successor_resets_budget`, `successor_raises_ceiling`, `successor_redirects_merchant`

### WP-07: expiry and revocation

For Pay, both bounds must be finite and the upper bound must be strictly before `expiryMs`, with inclusive and exclusive bounds
handled. Set requires `expiryMs > upper`. Revoke clears the delegate, merchant, cap and expiry, keeps `spent`, and sets
`enabled = 0`.

- T: `revoked_expired_upper_inclusive_before_expiry_ok`, `revoked_expired_upper_exclusive_at_expiry_ok`,
  `revoked_expired_rejects_upper_inclusive_at_expiry`, `revoked_expired_rejects_after_expiry`,
  `revoked_expired_rejects_open_upper`, `revoked_expired_rejects_open_lower`, `revoked_expired_rejects_pay_after_revoke`,
  `revoked_expired_rejects_disabled_with_fields`, `revoked_expired_rejects_partial_revoke`,
  `revoked_expired_rejects_set_expiry_not_future`, `revoked_expired_rejects_set_open_upper`, `mandate_lifecycle_revoke_ok`
- Compiled `ledger_policy`: `at_or_after_expiry`, `disabled_mandate`, `after_revoke`
- Limitation: a revocation is effective only once the Revoke transaction is on chain. A Pay that is already valid and submitted
  before then can still settle.

### WP-09: independent accounts share no authority

Instances are bound to (owner, seed). Each instance's script hash is both its address and its marker policy, and each
transaction spends a single account input.

- I: `distinct_instances_seed_bound`, `distinct_instances_owner_bound`, `distinct_instances_create_other_instance_address`,
  `distinct_instances_mixed_marker_input`, `distinct_instances_two_accounts_in_close`, `distinct_instances_burn_other_marker`,
  `distinct_instances_independent_creates`, `library_origin_create_requires_seed`
- T: `distinct_instances_rejects_successor_at_other_instance`, `distinct_instances_rejects_second_account_input`,
  `distinct_instances_other_owner_cannot_administer`, `distinct_instances_pay_on_instance_b_ok`
- A: `library_origin_handler_create_other_seed_instance`, `handler_pay_instance_a`, `handler_pay_instance_b`,
  `handler_pay_rejects_successor_on_other_instance`
- Compiled: T01 "applied parameters give distinct, deterministic account identities"; T03 instances `ffc7accf…` and `531b96b3…`
  are distinct and re-derive with `aiken blueprint apply`

### WP-10: transitions preserve the accounting

The rules are:

- V' = V + dP + dR (Fund)
- V' = V (Set, Revoke)
- V' = V − amount (Pay, Withdraw)
- `seq' = seq + 1`
- exactly one successor carrying the marker and an inline datum
- no marker mint or burn outside Create/Destroy

Tests:

- T: `value_conservation_*` (all 25, including `value_conservation_property` and `value_conservation_perturbed_property`),
  `mandate_lifecycle_fund_keeps_policy`, `mandate_lifecycle_withdraw_ok`, `mandate_lifecycle_v1_example_sequence`,
  `mandate_lifecycle_close_from_active_ok`
- I: `library_origin_create_rejects_reserve_above_value`, `library_origin_create_rejects_negative_reserve`,
  `library_origin_create_rejects_nonzero_seq`, `library_origin_create_rejects_preset_spent`,
  `library_origin_create_rejects_preset_grant`, `library_origin_close_requires_burn`, `library_origin_destroy_rejects_successor`
- Compiled: the T03 golden lifecycle, where Set takes the golden initial datum to exactly the golden active datum; T02
  malformed or mismatched witnessed datum refused at the entry point

WP-08 (backend-independent recovery) is not covered here. The validator side of WP-08 is the owner-only Withdraw/Close under
WP-01. The end-to-end recovery path belongs to E02 and E07.
