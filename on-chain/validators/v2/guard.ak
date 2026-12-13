//// WarpPact Protocol V2 settings guard: one parameterless Plutus V3
//// withdrawal script shared by all vaults.
////
//// The redeemer is the vault hash H. v2/core requires this withdrawal for
//// Create and Configure. Registration is the only allowed certificate, so the
//// credential can never be delegated or removed.

use cardano/address.{Credential, Script}
use cardano/assets.{PolicyId}
use cardano/certificate.{
  Certificate, DelegateBlockProduction, DelegateCredential, RegisterCredential,
  UnregisterCredential,
}
use cardano/transaction.{Transaction, placeholder}
use v2/core/guard as settings_guard

validator guard {
  withdraw(vault: PolicyId, _account: Credential, tx: Transaction) {
    settings_guard.validate_guard(vault, tx)
  }

  publish(_redeemer: Data, certificate: Certificate, _tx: Transaction) {
    when certificate is {
      RegisterCredential { .. } -> True
      _ -> False
    }
  }

  else(_) {
    fail
  }
}

const test_hash: ByteArray =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

test guard_publish_allows_registration_only() {
  let raw: Data = Void
  let credential = Script(test_hash)
  and {
    guard.publish(
      raw,
      RegisterCredential { credential, deposit: Never },
      placeholder,
    ),
    !guard.publish(
      raw,
      UnregisterCredential { credential, refund: Never },
      placeholder,
    ),
    !guard.publish(
      raw,
      DelegateCredential {
        credential,
        delegate: DelegateBlockProduction { stake_pool: test_hash },
      },
      placeholder,
    ),
  }
}
