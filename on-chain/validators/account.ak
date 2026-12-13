//// WarpPact Protocol V1 smart account: one multi-purpose Plutus V3 validator
//// instance per account. Parameters, in this exact order (04): the owner's
//// 28-byte payment key hash, then the unique seed OutputReference. The
//// applied script hash H is both the enterprise script payment credential
//// and the marker policy id. All other script purposes are refused.

use aiken/crypto.{VerificationKeyHash}
use cardano/address.{VerificationKey as KeyCredential}
use cardano/assets.{PolicyId}
use cardano/certificate.{RegisterCredential}
use cardano/script_context.{Publishing, ScriptContext, Withdrawing}
use cardano/transaction.{OutputReference, Transaction, Transaction as Tx}
use warppact/identity
use warppact/state.{AccountDatum, Create, Destroy, MintAction, SpendAction} as s
// Test-only fixtures: referenced by the test blocks below, never by handlers.
use warppact/testkit as k
use warppact/transition

validator account(owner: VerificationKeyHash, seed: OutputReference) {
  mint(redeemer: MintAction, own_policy: PolicyId, tx: Transaction) {
    when redeemer is {
      Create -> identity.validate_create(owner, seed, own_policy, tx)
      Destroy -> identity.validate_destroy(owner, own_policy, tx)
    }
  }

  spend(
    datum: Option<AccountDatum>,
    redeemer: SpendAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    transition.validate_spend(owner, datum, redeemer, own_ref, tx)
  }

  else(_) {
    fail
  }
}

// ------------------------------------------------ direct validator tests ---
// Calls go through the validator handlers with their parameters applied in
// order (owner, seed).

fn create_tx() -> Tx {
  k.tx(
    [k.wallet_input(k.seed_a(), k.owner, 200 * k.ada)],
    [
      k.account_output(k.policy_a, 105 * k.ada, s.initial(5 * k.ada)),
      k.key_output(k.owner, 90 * k.ada),
    ],
    k.marker(k.policy_a, 1),
    [k.owner],
  )
}

fn close_tx() -> Tx {
  Tx {
    ..k.tx(
      [
        k.account_input(k.account_ref(0), k.policy_a, 102 * k.ada, s.initial(5 * k.ada)),
        k.wallet_input(k.wallet_ref(0), k.owner, 20 * k.ada),
      ],
      [k.key_output(k.owner, 102 * k.ada), k.key_output(k.owner, 19 * k.ada)],
      k.marker(k.policy_a, -1),
      [k.owner],
    ),
    redeemers: [k.spend_redeemer(k.account_ref(0), s.Close)],
  }
}

test library_origin_handler_create() {
  account.mint(k.owner, k.seed_a(), Create, k.policy_a, create_tx())
}

test library_origin_handler_create_other_seed_instance() fail {
  account.mint(k.owner, k.seed_b(), Create, k.policy_a, create_tx())
}

test library_origin_handler_destroy() {
  account.mint(k.owner, k.seed_a(), Destroy, k.policy_a, close_tx())
}

test library_origin_handler_close() {
  account.spend(
    k.owner,
    k.seed_a(),
    Some(s.initial(5 * k.ada)),
    s.Close,
    k.account_ref(0),
    close_tx(),
  )
}

test library_origin_handler_close_other_owner_instance() fail {
  account.spend(
    k.other_owner,
    k.seed_a(),
    Some(s.initial(5 * k.ada)),
    s.Close,
    k.account_ref(0),
    close_tx(),
  )
}

test library_origin_handler_rejects_withdraw_purpose() fail {
  let raw: Data = Void
  account.else(
    k.owner,
    k.seed_a(),
    ScriptContext {
      transaction: create_tx(),
      redeemer: raw,
      info: Withdrawing(KeyCredential(k.owner)),
    },
  )
}

test library_origin_handler_rejects_publish_purpose() fail {
  let raw: Data = Void
  account.else(
    k.owner,
    k.seed_a(),
    ScriptContext {
      transaction: create_tx(),
      redeemer: raw,
      info: Publishing {
        at: 0,
        certificate: RegisterCredential {
          credential: KeyCredential(k.owner),
          deposit: Never,
        },
      },
    },
  )
}

// Every spend action constructor through the spend handler (E01-T02).
// Malformed redeemer/datum Data at the compiled entry point is exercised by
// verification/E01/E01-T02.test.mjs (typed handler calls cannot carry it).

fn handler_pay(
  owner: VerificationKeyHash,
  h: PolicyId,
  current: AccountDatum,
) -> Bool {
  account.spend(
    owner,
    k.seed_a(),
    Some(current),
    s.Pay { amount: 3 * k.ada },
    k.account_ref(0),
    k.continuing(
      h,
      current,
      105 * k.ada,
      AccountDatum { ..current, seq: current.seq + 1, spent: current.spent + 3 * k.ada },
      102 * k.ada,
      k.delegate,
      [k.key_output(k.merchant_key, 3 * k.ada)],
    ),
  )
}

test handler_fund() {
  let c = k.active(0)
  account.spend(
    k.owner,
    k.seed_a(),
    Some(c),
    s.Fund { delta_principal: k.ada, delta_reserve: 0 },
    k.account_ref(0),
    k.continuing(
      k.policy_a,
      c,
      105 * k.ada,
      AccountDatum { ..c, seq: c.seq + 1 },
      106 * k.ada,
      k.owner,
      [],
    ),
  )
}

test handler_set() {
  let c = s.initial(5 * k.ada)
  account.spend(
    k.owner,
    k.seed_a(),
    Some(c),
    s.Set {
      limit: 25 * k.ada,
      delegate: k.delegate,
      cap: 5 * k.ada,
      merchant: k.merchant(),
      expiry_ms: k.expiry,
    },
    k.account_ref(0),
    k.continuing(
      k.policy_a,
      c,
      105 * k.ada,
      AccountDatum { ..k.active(0), seq: 1 },
      105 * k.ada,
      k.owner,
      [],
    ),
  )
}

test handler_pay_instance_a() {
  handler_pay(k.owner, k.policy_a, k.active(0))
}

test handler_pay_instance_b() {
  handler_pay(k.other_owner, k.policy_b, k.active(0))
}

test handler_pay_rejects_successor_on_other_instance() fail {
  let c = k.active(0)
  let t =
    k.continuing(
      k.policy_a,
      c,
      105 * k.ada,
      AccountDatum { ..c, seq: c.seq + 1, spent: 3 * k.ada },
      102 * k.ada,
      k.delegate,
      [k.key_output(k.merchant_key, 3 * k.ada)],
    )
  account.spend(
    k.owner,
    k.seed_a(),
    Some(c),
    s.Pay { amount: 3 * k.ada },
    k.account_ref(0),
    Tx {
      ..t,
      outputs: [
        k.account_output(
          k.policy_b,
          102 * k.ada,
          AccountDatum { ..c, seq: c.seq + 1, spent: 3 * k.ada },
        ),
        k.key_output(k.merchant_key, 3 * k.ada),
      ],
    },
  )
}

test handler_revoke() {
  let c = k.active(0)
  account.spend(
    k.owner,
    k.seed_a(),
    Some(c),
    s.Revoke,
    k.account_ref(0),
    k.continuing(
      k.policy_a,
      c,
      105 * k.ada,
      AccountDatum {
        ..c,
        seq: c.seq + 1,
        enabled: 0,
        delegate: None,
        cap: 0,
        merchant: None,
        expiry_ms: 0,
      },
      105 * k.ada,
      k.owner,
      [],
    ),
  )
}

test handler_withdraw() {
  let c = k.active(0)
  account.spend(
    k.owner,
    k.seed_a(),
    Some(c),
    s.Withdraw { amount: 10 * k.ada },
    k.account_ref(0),
    k.continuing(
      k.policy_a,
      c,
      105 * k.ada,
      AccountDatum { ..c, seq: c.seq + 1 },
      95 * k.ada,
      k.owner,
      [k.key_output(k.owner, 10 * k.ada)],
    ),
  )
}
