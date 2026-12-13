//// WarpPact Protocol V1 account state and action wire types.
////
//// Canonical specification: planning/04-FINANCIAL-PROTOCOL.md. The Plutus
//// Data shape of every type below is fixed by V1 and mirrored by
//// shared/v1/fixtures/abi-v1.json (constructor 0 datum, fields in order;
//// None = constructor 1, Some = constructor 0 with one field). Do not
//// reorder constructors or fields.

use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address}

/// Protocol version carried in every account datum.
pub const version = 1

/// Upper bound for every amount, counter and timestamp: 2^63 - 1.
pub const max_uint = 9223372036854775807

/// Inline account datum (V1). `enabled` is the integer 0 or 1. Principal is
/// not stored: P = account lovelace - reserve.
pub type AccountDatum {
  version: Int,
  seq: Int,
  reserve: Int,
  ceiling: Option<Int>,
  spent: Int,
  enabled: Int,
  delegate: Option<VerificationKeyHash>,
  cap: Int,
  merchant: Option<Address>,
  expiry_ms: Int,
}

/// Spending redeemer; constructor indices follow the 04 action table.
pub type SpendAction {
  Fund { delta_principal: Int, delta_reserve: Int }
  Set {
    limit: Int,
    delegate: VerificationKeyHash,
    cap: Int,
    merchant: Address,
    expiry_ms: Int,
  }
  Pay { amount: Int }
  Revoke
  Withdraw { amount: Int }
  Close
}

/// Minting redeemer: Create = 0, Destroy = 1, both nullary.
pub type MintAction {
  Create
  Destroy
}

/// True when `n` is an unsigned V1 integer (0 <= n <= 2^63 - 1).
pub fn is_uint(n: Int) -> Bool {
  n >= 0 && n <= max_uint
}

/// True when every numeric field is in range, `enabled` is 0/1 and the
/// version is V1. Checked before any arithmetic on the datum.
pub fn is_well_formed(d: AccountDatum) -> Bool {
  let ceiling_ok =
    when d.ceiling is {
      None -> True
      Some(c) -> is_uint(c)
    }
  and {
    d.version == version,
    is_uint(d.seq),
    is_uint(d.reserve),
    ceiling_ok,
    is_uint(d.spent),
    d.enabled == 0 || d.enabled == 1,
    is_uint(d.cap),
    is_uint(d.expiry_ms),
  }
}

/// The exact state produced by Create with reserve `reserve`.
pub fn initial(reserve: Int) -> AccountDatum {
  AccountDatum {
    version,
    seq: 0,
    reserve,
    ceiling: None,
    spent: 0,
    enabled: 0,
    delegate: None,
    cap: 0,
    merchant: None,
    expiry_ms: 0,
  }
}
