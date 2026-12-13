//// Hash of the `v2/guard` withdrawal script that v2/core relies on.
////
//// The value is the blueprint hash of `v2/guard.guard` from a default
//// `aiken build`. Any change to the guard changes it, and
//// `checks/M03B.test.mjs` fails until both agree.

use aiken/crypto.{ScriptHash}

pub const guard_hash: ScriptHash =
  #"4b5269970ac874320bbb889182bb37992995b13b9fb8ece5a66e8003"
