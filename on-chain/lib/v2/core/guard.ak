//// Settings checks shared by every V2 vault.
////
//// v2/core hands the heavy validation of `VaultState` fields to the global
//// `v2/guard` withdrawal script, because both together exceed the 16384 byte
//// transaction limit. Only Create and Configure need it. Payments, funding,
//// withdrawals, recovery and close never touch the guard.

use aiken/collection/list
use aiken/collection/pairs
use cardano/address.{Script}
use cardano/assets.{PolicyId}
use cardano/transaction.{InlineDatum, Output, Transaction, Withdraw}
use v2/core/guard_hash.{guard_hash}
use v2/core/policy_bridge
use v2/core/types.{
  Grant, Settings, VaultState, ada_asset, is_valid_settings,
  is_well_formed_state,
}

/// Core side: the guard runs in this transaction, for vault `h`, and nothing
/// else is withdrawn. The guard cannot be delegated, so it earns no rewards.
pub fn guarded(tx: Transaction, h: PolicyId) -> Bool {
  // Matched by parts on purpose: a constant map inside the script is encoded
  // differently by aiken and by the TypeScript parameter tooling, which would
  // give one vault two script hashes.
  expect [Pair(credential, amount)] = tx.withdrawals
  let vault: Data = h
  and {
    credential == Script(guard_hash),
    amount == 0,
    pairs.get_first(tx.redeemers, Withdraw(credential)) == Some(vault),
  }
}

/// The parts of a vault datum a Configure can change. The other fields stay
/// raw: core compares them as a whole, and decoding up to 60 counters here
/// would not fit the execution budget.
type Configurable {
  version: Data,
  nonce: Data,
  owners: Data,
  recovery: Data,
  paused: Data,
  reserve: Data,
  balances: Data,
  settings: Settings,
  grants: List<Grant>,
  counters: Data,
  pending: Data,
}

fn datum_at(output: Output) -> Data {
  expect InlineDatum(raw) = output.datum
  raw
}

/// Guard side. Core has already fixed which input and output belong to `h`:
/// a Create has no script input, a Configure has exactly one.
pub fn validate_guard(h: PolicyId, tx: Transaction) -> Bool {
  expect [next_output] = list.filter(
    tx.outputs,
    fn(o) { o.address.payment_credential == Script(h) },
  )
  let next_raw = datum_at(next_output)
  let own_inputs = list.filter(
    tx.inputs,
    fn(i) { i.output.address.payment_credential == Script(h) },
  )
  when own_inputs is {
    [] -> {
      expect next: VaultState = next_raw
      and {
        next.version == 0,
        next.nonce == 0,
        !next.paused,
        next.grants == [],
        next.counters == [],
        next.pending == None,
        list.any(next.balances, fn(b) { b.asset == ada_asset }),
        list.all(next.balances, fn(b) { b.accrued == 0 && b.asset.policy != h }),
        is_well_formed_state(next),
        is_valid_settings(next.settings),
      }
    }
    [own_input] -> {
      expect current: Configurable = datum_at(own_input.output)
      expect next: Configurable = next_raw
      policy_bridge.validate_configure(
        current.settings,
        current.grants,
        next.settings,
        next.grants,
      )
    }
    _ -> False
  }
}
