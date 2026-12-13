// E01-T01 team identity cases: ContractsLibrary composition on Create /
// Destroy / Close (library_origin) and account isolation (distinct_instances).
// Every rejection case is one mutation of a passing fixture in this file.

use cardano/address.{Address, Script, VerificationKey}
use cardano/assets
use cardano/transaction.{
  DatumHash, InlineDatum, NoDatum, Output, Transaction,
}
use warppact/identity
use warppact/state.{AccountDatum, Close, Withdraw}
use warppact/testkit.{
  account_input, account_output, account_ref, ada, key_output, marker,
  other_owner, owner, policy_a, policy_b, seed_a, seed_b, spend_redeemer,
  wallet_input, wallet_ref,
}
use warppact/transition

// ---------------------------------------------------------------- Create ---

fn create_tx(outputs: List<Output>, mint: assets.Assets, signers) -> Transaction {
  testkit.tx(
    [wallet_input(seed_a(), owner, 200 * ada)],
    outputs,
    mint,
    signers,
  )
}

fn good_account() -> Output {
  account_output(policy_a, 105 * ada, state.initial(5 * ada))
}

fn create(t: Transaction) -> Bool {
  identity.validate_create(owner, seed_a(), policy_a, t)
}

test library_origin_create_ok() {
  create(
    create_tx(
      [good_account(), key_output(owner, 90 * ada)],
      marker(policy_a, 1),
      [owner],
    ),
  )
}

test library_origin_create_zero_principal_ok() {
  create(
    create_tx(
      [account_output(policy_a, 5 * ada, state.initial(5 * ada))],
      marker(policy_a, 1),
      [owner],
    ),
  )
}

test library_origin_create_requires_owner_signature() fail {
  create(create_tx([good_account()], marker(policy_a, 1), []))
}

test library_origin_create_rejects_foreign_signer_only() fail {
  create(create_tx([good_account()], marker(policy_a, 1), [other_owner]))
}

test library_origin_create_requires_seed() fail {
  create(
    testkit.tx(
      [wallet_input(wallet_ref(0), owner, 200 * ada)],
      [good_account()],
      marker(policy_a, 1),
      [owner],
    ),
  )
}

test library_origin_create_rejects_quantity_two() fail {
  create(
    create_tx(
      [
        Output {
          ..good_account(),
          value: assets.from_lovelace(105 * ada)
            |> assets.merge(marker(policy_a, 2)),
        },
      ],
      marker(policy_a, 2),
      [owner],
    ),
  )
}

test library_origin_create_rejects_wrong_name() fail {
  let wrong = assets.from_asset(policy_a, "XX", 1)
  create(
    create_tx(
      [
        Output {
          ..good_account(),
          value: assets.from_lovelace(105 * ada) |> assets.merge(wrong),
        },
      ],
      wrong,
      [owner],
    ),
  )
}

test library_origin_create_rejects_second_name() fail {
  create(
    create_tx(
      [good_account()],
      marker(policy_a, 1)
        |> assets.merge(assets.from_asset(policy_a, "XX", 1)),
      [owner],
    ),
  )
}

test library_origin_create_rejects_other_policy_mint() fail {
  create(
    create_tx(
      [good_account()],
      marker(policy_a, 1)
        |> assets.merge(assets.from_asset(testkit.foreign_script, "T", 1)),
      [owner],
    ),
  )
}

test library_origin_create_rejects_burn() fail {
  create(create_tx([good_account()], marker(policy_a, -1), [owner]))
}

test library_origin_create_rejects_staked_address() fail {
  create(
    create_tx(
      [
        Output {
          ..good_account(),
          address: Address {
            payment_credential: Script(policy_a),
            stake_credential: Some(
              address.Inline(VerificationKey(owner)),
            ),
          },
        },
      ],
      marker(policy_a, 1),
      [owner],
    ),
  )
}

test library_origin_create_rejects_marker_to_key_address() fail {
  create(
    create_tx(
      [
        Output {
          ..good_account(),
          address: testkit.key_address(owner),
        },
      ],
      marker(policy_a, 1),
      [owner],
    ),
  )
}

test library_origin_create_rejects_two_account_outputs() fail {
  create(
    create_tx(
      [
        good_account(),
        Output {
          ..key_output(owner, 2 * ada),
          address: identity.account_address(policy_a),
        },
      ],
      marker(policy_a, 1),
      [owner],
    ),
  )
}

test library_origin_create_rejects_nonzero_seq() fail {
  create(
    create_tx(
      [
        account_output(
          policy_a,
          105 * ada,
          AccountDatum { ..state.initial(5 * ada), seq: 1 },
        ),
      ],
      marker(policy_a, 1),
      [owner],
    ),
  )
}

test library_origin_create_rejects_preset_spent() fail {
  create(
    create_tx(
      [
        account_output(
          policy_a,
          105 * ada,
          AccountDatum { ..state.initial(5 * ada), spent: 1 },
        ),
      ],
      marker(policy_a, 1),
      [owner],
    ),
  )
}

test library_origin_create_rejects_preset_grant() fail {
  create(
    create_tx(
      [
        account_output(
          policy_a,
          105 * ada,
          AccountDatum {
            ..state.initial(5 * ada),
            ceiling: Some(25 * ada),
            enabled: 1,
            delegate: Some(testkit.delegate),
            cap: 5 * ada,
            merchant: Some(testkit.merchant()),
            expiry_ms: 1797163200000,
          },
        ),
      ],
      marker(policy_a, 1),
      [owner],
    ),
  )
}

test library_origin_create_rejects_wrong_version() fail {
  create(
    create_tx(
      [
        account_output(
          policy_a,
          105 * ada,
          AccountDatum { ..state.initial(5 * ada), version: 2 },
        ),
      ],
      marker(policy_a, 1),
      [owner],
    ),
  )
}

test library_origin_create_rejects_reserve_above_value() fail {
  create(
    create_tx(
      [account_output(policy_a, 4 * ada, state.initial(5 * ada))],
      marker(policy_a, 1),
      [owner],
    ),
  )
}

test library_origin_create_rejects_negative_reserve() fail {
  create(
    create_tx(
      [account_output(policy_a, 105 * ada, state.initial(-1))],
      marker(policy_a, 1),
      [owner],
    ),
  )
}

test library_origin_create_rejects_datum_hash() fail {
  create(
    create_tx(
      [
        Output {
          ..good_account(),
          datum: DatumHash(
            #"9999999999999999999999999999999999999999999999999999999999999999",
          ),
        },
      ],
      marker(policy_a, 1),
      [owner],
    ),
  )
}

test library_origin_create_rejects_missing_datum() fail {
  create(
    create_tx(
      [Output { ..good_account(), datum: NoDatum }],
      marker(policy_a, 1),
      [owner],
    ),
  )
}

test library_origin_create_rejects_malformed_datum() fail {
  let raw: Data = 42
  create(
    create_tx(
      [Output { ..good_account(), datum: InlineDatum(raw) }],
      marker(policy_a, 1),
      [owner],
    ),
  )
}

test library_origin_create_rejects_reference_script() fail {
  create(
    create_tx(
      [Output { ..good_account(), reference_script: Some(policy_a) }],
      marker(policy_a, 1),
      [owner],
    ),
  )
}

test library_origin_create_rejects_extra_token() fail {
  create(
    create_tx(
      [
        Output {
          ..good_account(),
          value: good_account().value
            |> assets.merge(assets.from_asset(testkit.foreign_script, "T", 1)),
        },
      ],
      marker(policy_a, 1),
      [owner],
    ),
  )
}

// ----------------------------------------------------- Destroy and Close ---

fn closing_state() -> AccountDatum {
  AccountDatum {
    ..state.initial(5 * ada),
    seq: 4,
    ceiling: Some(25 * ada),
    spent: 3 * ada,
  }
}

fn close_tx(
  outputs: List<Output>,
  mint: assets.Assets,
  signers,
  action,
) -> Transaction {
  Transaction {
    ..testkit.tx(
      [
        account_input(account_ref(0), policy_a, 102 * ada, closing_state()),
        wallet_input(wallet_ref(0), owner, 20 * ada),
      ],
      outputs,
      mint,
      signers,
    ),
    redeemers: [spend_redeemer(account_ref(0), action)],
  }
}

fn good_close() -> Transaction {
  close_tx(
    [key_output(owner, 102 * ada), key_output(owner, 19 * ada)],
    marker(policy_a, -1),
    [owner],
    Close,
  )
}

fn destroy(t: Transaction) -> Bool {
  identity.validate_destroy(owner, policy_a, t)
}

fn close(t: Transaction) -> Bool {
  transition.validate_spend(owner, Some(closing_state()), Close, account_ref(0), t)
}

test library_origin_destroy_ok() {
  destroy(good_close())
}

test library_origin_close_ok() {
  close(good_close())
}

test library_origin_destroy_requires_close_action() fail {
  destroy(
    close_tx(
      [key_output(owner, 102 * ada)],
      marker(policy_a, -1),
      [owner],
      Withdraw { amount: ada },
    ),
  )
}

test library_origin_destroy_requires_owner() fail {
  destroy(
    close_tx([key_output(owner, 102 * ada)], marker(policy_a, -1), [], Close),
  )
}

test library_origin_destroy_rejects_double_burn() fail {
  destroy(
    close_tx(
      [key_output(owner, 102 * ada)],
      marker(policy_a, -2),
      [owner],
      Close,
    ),
  )
}

test library_origin_destroy_rejects_extra_mint() fail {
  destroy(
    close_tx(
      [key_output(owner, 102 * ada)],
      marker(policy_a, -1)
        |> assets.merge(assets.from_asset(testkit.foreign_script, "T", 1)),
      [owner],
      Close,
    ),
  )
}

test library_origin_destroy_rejects_successor() fail {
  destroy(
    close_tx(
      [
        key_output(owner, 100 * ada),
        Output {
          ..key_output(owner, 2 * ada),
          address: identity.account_address(policy_a),
        },
      ],
      marker(policy_a, -1),
      [owner],
      Close,
    ),
  )
}

test library_origin_destroy_requires_account_input() fail {
  destroy(
    Transaction {
      ..testkit.tx(
        [wallet_input(wallet_ref(0), owner, 20 * ada)],
        [key_output(owner, 19 * ada)],
        marker(policy_a, -1),
        [owner],
      ),
      redeemers: [],
    },
  )
}

test library_origin_close_requires_burn() fail {
  close(
    close_tx(
      [key_output(owner, 102 * ada)],
      assets.zero,
      [owner],
      Close,
    ),
  )
}

test library_origin_close_requires_owner() fail {
  close(
    close_tx(
      [key_output(owner, 102 * ada)],
      marker(policy_a, -1),
      [testkit.delegate],
      Close,
    ),
  )
}

test library_origin_close_requires_full_payout() fail {
  close(
    close_tx(
      [key_output(owner, 102 * ada - 1), key_output(owner, 19 * ada)],
      marker(policy_a, -1),
      [owner],
      Close,
    ),
  )
}

test library_origin_close_rejects_payout_to_other_key() fail {
  close(
    close_tx(
      [key_output(testkit.delegate, 102 * ada)],
      marker(policy_a, -1),
      [owner],
      Close,
    ),
  )
}

test library_origin_close_rejects_payout_with_datum() fail {
  close(
    close_tx(
      [
        Output {
          ..key_output(owner, 102 * ada),
          datum: DatumHash(
            #"9999999999999999999999999999999999999999999999999999999999999999",
          ),
        },
      ],
      marker(policy_a, -1),
      [owner],
      Close,
    ),
  )
}

test library_origin_close_rejects_other_script_input() fail {
  let t = good_close()
  close(
    Transaction {
      ..t,
      inputs: [
        testkit.script_input(wallet_ref(5), testkit.foreign_script, 2 * ada),
        ..t.inputs
      ],
    },
  )
}

test library_origin_close_rejects_witness_datum_mismatch() fail {
  transition.validate_spend(
    owner,
    Some(AccountDatum { ..closing_state(), spent: 0 }),
    Close,
    account_ref(0),
    good_close(),
  )
}

test library_origin_close_rejects_missing_datum() fail {
  transition.validate_spend(owner, None, Close, account_ref(0), good_close())
}

// ---------------------------------------------------- distinct_instances ---

test distinct_instances_seed_bound() fail {
  // Instance B (seed_b) cannot be created by consuming instance A's seed.
  identity.validate_create(
    owner,
    seed_b(),
    policy_a,
    create_tx([good_account()], marker(policy_a, 1), [owner]),
  )
}

test distinct_instances_owner_bound() fail {
  // Another owner's instance cannot mint with this owner's signature.
  identity.validate_create(
    other_owner,
    seed_a(),
    policy_a,
    create_tx([good_account()], marker(policy_a, 1), [owner]),
  )
}

test distinct_instances_create_other_instance_address() fail {
  create(
    create_tx(
      [
        Output {
          ..good_account(),
          address: identity.account_address(policy_b),
        },
      ],
      marker(policy_a, 1),
      [owner],
    ),
  )
}

test distinct_instances_mixed_marker_input() fail {
  // An input at A's address carrying B's marker is not an A account.
  let t = good_close()
  let mixed =
    Output {
      ..account_output(policy_a, 102 * ada, closing_state()),
      value: assets.from_lovelace(102 * ada) |> assets.merge(marker(policy_b, 1)),
    }
  close(
    Transaction {
      ..t,
      inputs: [
        transaction.Input { output_reference: account_ref(0), output: mixed },
        wallet_input(wallet_ref(0), owner, 20 * ada),
      ],
    },
  )
}

test distinct_instances_two_accounts_in_close() fail {
  // Closing A while also spending account B is refused.
  let t = good_close()
  close(
    Transaction {
      ..t,
      inputs: [
        account_input(account_ref(1), policy_b, 50 * ada, state.initial(5 * ada)),
        ..t.inputs
      ],
    },
  )
}

test distinct_instances_burn_other_marker() fail {
  // A's policy cannot retire B's marker.
  destroy(
    close_tx(
      [key_output(owner, 102 * ada)],
      marker(policy_b, -1),
      [owner],
      Close,
    ),
  )
}

test distinct_instances_independent_creates() {
  // Two instances created independently, each binding its own seed/owner.
  let a = create(create_tx([good_account()], marker(policy_a, 1), [owner]))
  let b =
    identity.validate_create(
      other_owner,
      seed_b(),
      policy_b,
      testkit.tx(
        [wallet_input(seed_b(), other_owner, 200 * ada)],
        [account_output(policy_b, 50 * ada, state.initial(5 * ada))],
        marker(policy_b, 1),
        [other_owner],
      ),
    )
  a && b
}
