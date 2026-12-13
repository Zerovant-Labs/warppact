//// WarpPact Protocol V2 Campaign NFT Pool validator (M11A: C-V2-12, C-BIZ-06, C-INV-12).
////
//// Self-contained Plutus V3 multi-purpose validator parameterized by
//// (genesis32, seed, attestor_vk). Mints one singleton campaign NFT ("WP2")
//// bound to `seed`, validates Ed25519 attested redemptions with Blake2b-256
//// nullifier replay/revocation protection (max 32 combined entries), owner
//// threshold revocations before use, and owner threshold close after `pool.end`
//// or exhaustion burning the NFT and returning remainder + reserve.

use aiken/builtin
use aiken/cbor
use aiken/collection/dict
use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{
  VerificationKey, VerificationKeyHash, blake2b_224, blake2b_256,
  verify_ed25519_signature,
}
use aiken/interval.{Finite, Interval, IntervalBound}
use aiken/primitive/bytearray
use cardano/address.{Address, Script, VerificationKey as KeyCredential}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/script_context.{ScriptContext, Withdrawing}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Spend, Transaction,
  find_input, placeholder,
}
use contracts_library/event_triggered/vault_nft
use contracts_library/smart_wallet/checks as wallet_checks
use contracts_library/smart_wallet/mint as wallet_mint
use contracts_library/smart_wallet/withdrawal_scripts/hidden_outflow_logic

/// Marker asset name: "WP2" (#"575032").
pub const marker_name: AssetName = #"575032"

/// Upper bound for every unsigned V2 integer: 2^63 - 1.
pub const max_uint: Int = 9223372036854775807

/// Maximum combined nullifier slots across used_hashes and revoked_hashes.
pub const max_nullifiers: Int = 32

/// Asset(policy, name0..32); ADA is empty pair (#"", #"").
pub type AssetId {
  policy: PolicyId,
  name: AssetName,
}

/// Canonical ADA asset identifier.
pub const ada_asset: AssetId = AssetId { policy: #"", name: #"" }

/// Owners(threshold, keys[1..5]).
pub type Owners {
  threshold: Int,
  keys: List<VerificationKeyHash>,
}

/// Campaign NFT Pool datum:
/// Pool(id32, owners, attestorKey, asset, remaining, end, usedHashes, revokedHashes, reserve).
pub type Pool {
  id: ByteArray,
  owners: Owners,
  attestor_key: VerificationKeyHash,
  asset: AssetId,
  remaining: Int,
  end: Int,
  used_hashes: List<ByteArray>,
  revoked_hashes: List<ByteArray>,
  reserve: Int,
}

/// Spend redeemer constructors: Redeem(0), Revoke(1), Close(2).
pub type Reward {
  Redeem {
    event: ByteArray,
    key: VerificationKeyHash,
    q: Int,
    expiry: Int,
    signature: ByteArray,
  }
  Revoke { hash: ByteArray }
  Close
}

/// Mint redeemer constructors: CreatePool(0), BurnPool(1).
pub type MintAction {
  CreatePool
  BurnPool
}

pub fn is_uint(n: Int) -> Bool {
  n >= 0 && n <= max_uint
}

pub fn is_positive_uint(n: Int) -> Bool {
  n > 0 && n <= max_uint
}

pub fn is_hash28(b: ByteArray) -> Bool {
  bytearray.length(b) == 28
}

pub fn is_hash32(b: ByteArray) -> Bool {
  bytearray.length(b) == 32
}

pub fn is_sig64(b: ByteArray) -> Bool {
  bytearray.length(b) == 64
}

pub fn is_valid_asset(a: AssetId) -> Bool {
  if a.policy == #"" {
    a.name == #""
  } else {
    is_hash28(a.policy) && bytearray.length(a.name) <= 32
  }
}

pub fn is_unique_sorted(
  xs: List<a>,
  valid: fn(a) -> Bool,
  cmp: fn(a, a) -> Ordering,
) -> Bool {
  when xs is {
    [] -> True
    [x] -> valid(x)
    [x, y, ..rest] ->
      valid(x) && cmp(x, y) == Less && is_unique_sorted(
        [y, ..rest],
        valid,
        cmp,
      )
  }
}

pub fn is_well_formed_owners(o: Owners) -> Bool {
  let len = list.length(o.keys)
  and {
    len >= 1,
    len <= 5,
    o.threshold >= 1,
    o.threshold <= len,
    is_unique_sorted(o.keys, is_hash28, bytearray.compare),
  }
}

pub fn is_well_formed_pool(p: Pool) -> Bool {
  let used_len = list.length(p.used_hashes)
  let revoked_len = list.length(p.revoked_hashes)
  let total_ok =
    if p.asset == ada_asset {
      is_uint(p.reserve + p.remaining)
    } else {
      True
    }
  and {
    is_hash32(p.id),
    is_well_formed_owners(p.owners),
    is_hash28(p.attestor_key),
    is_valid_asset(p.asset),
    is_uint(p.remaining),
    is_uint(p.end),
    is_unique_sorted(p.used_hashes, is_hash32, bytearray.compare),
    is_unique_sorted(p.revoked_hashes, is_hash32, bytearray.compare),
    used_len + revoked_len <= max_nullifiers,
    list.all(p.used_hashes, fn(u) { !list.has(p.revoked_hashes, u) }),
    is_uint(p.reserve),
    total_ok,
  }
}

pub fn pool_id(h: PolicyId) -> ByteArray {
  bytearray.concat(h, #"00000000")
}

pub fn account_address(h: PolicyId) -> Address {
  Address { payment_credential: Script(h), stake_credential: None }
}

pub fn key_address(k: VerificationKeyHash) -> Address {
  Address { payment_credential: KeyCredential(k), stake_credential: None }
}

pub fn pays_to_script(address: Address, h: PolicyId) -> Bool {
  address.payment_credential == Script(h)
}

pub fn mints_exactly(mint: Assets, h: PolicyId, quantity: Int) -> Bool {
  when assets.to_pairs(mint) is {
    [Pair(policy, names)] ->
      policy == h && dict.to_pairs(names) == [Pair(marker_name, quantity)]
    _ -> False
  }
}

pub fn threshold_signed(owners: Owners, tx: Transaction) -> Bool {
  is_well_formed_owners(owners) && wallet_checks.members_signed(
    owners.keys,
    owners.threshold,
    tx.extra_signatories,
  )
}

pub fn expected_value(h: PolicyId, p: Pool) -> Assets {
  assets.from_lovelace(p.reserve)
    |> assets.add(h, marker_name, 1)
    |> assets.add(p.asset.policy, p.asset.name, p.remaining)
}

pub fn account_state(
  output: Output,
  h: PolicyId,
  attestor_vk: VerificationKey,
) -> Pool {
  expect output.address == account_address(h)
  expect vault_nft.nft_of(output, h) == Some(marker_name)
  expect None = output.reference_script
  expect InlineDatum(raw) = output.datum
  expect p: Pool = raw
  expect is_well_formed_pool(p)
  expect p.id == pool_id(h)
  expect p.attestor_key == blake2b_224(attestor_vk)
  expect p.asset.policy != h
  expect output.value == expected_value(h, p)
  p
}

/// Canonical Plutus Data CBOR message signed by attestor Ed25519 key:
/// [genesis32, poolId, event32, key, q, expiry].
pub fn attestation_message(
  genesis32: ByteArray,
  pool_id_bytes: ByteArray,
  event: ByteArray,
  key: VerificationKeyHash,
  q: Int,
  expiry: Int,
) -> ByteArray {
  let items: List<Data> =
    [
      builtin.b_data(genesis32),
      builtin.b_data(pool_id_bytes),
      builtin.b_data(event),
      builtin.b_data(key),
      builtin.i_data(q),
      builtin.i_data(expiry),
    ]
  let payload: Data = items
  cbor.serialise(payload)
}

/// Canonical Blake2b-256 nullifier over Plutus Data CBOR [poolId, event32, key].
pub fn compute_nullifier(
  pool_id_bytes: ByteArray,
  event: ByteArray,
  key: VerificationKeyHash,
) -> ByteArray {
  let items: List<Data> =
    [
      builtin.b_data(pool_id_bytes),
      builtin.b_data(event),
      builtin.b_data(key),
    ]
  let payload: Data = items
  blake2b_256(cbor.serialise(payload))
}

fn insert_sorted_hash(xs: List<ByteArray>, h: ByteArray) -> List<ByteArray> {
  when xs is {
    [] -> [h]
    [x, ..rest] ->
      when bytearray.compare(h, x) is {
        Less -> [h, x, ..rest]
        Greater -> [x, ..insert_sorted_hash(rest, h)]
        Equal -> fail @"duplicate nullifier hash"
      }
  }
}

fn only_own_script_input(inputs: List<Input>, own_ref: OutputReference) -> Bool {
  list.all(
    inputs,
    fn(input) {
      input.output_reference == own_ref || when
        input.output.address.payment_credential
      is {
        KeyCredential(_) -> True
        Script(_) -> False
      }
    },
  )
}

fn valid_redeem_window(range: Interval, pool_end: Int, expiry: Int) -> Bool {
  let limit =
    if pool_end <= expiry {
      pool_end
    } else {
      expiry
    }
  let lo_ok =
    when range.lower_bound.bound_type is {
      Finite(lo) -> is_uint(lo) && lo < limit
      _ -> False
    }
  let hi_ok =
    when (range.lower_bound.bound_type, range.upper_bound) is {
      (
        Finite(lo),
        IntervalBound { bound_type: Finite(hi), is_inclusive: True },
      ) -> is_uint(hi) && hi >= lo && hi < limit
      (
        Finite(lo),
        IntervalBound { bound_type: Finite(hi), is_inclusive: False },
      ) -> is_uint(hi) && hi > lo && hi <= limit
      _ -> False
    }
  lo_ok && hi_ok
}

fn after_pool_end(range: Interval, pool_end: Int) -> Bool {
  when range.lower_bound.bound_type is {
    Finite(lo) -> is_uint(lo) && lo >= pool_end
    _ -> False
  }
}

fn payout_carries_exact(output: Output, asset: AssetId, q: Int) -> Bool {
  if asset == ada_asset {
    output.value == assets.from_lovelace(q)
  } else {
    assets.without_lovelace(output.value) == assets.from_asset(
      asset.policy,
      asset.name,
      q,
    )
  }
}

fn extract_beneficiary_payout(
  outputs: List<Output>,
  key: VerificationKeyHash,
  asset: AssetId,
  q: Int,
) -> Option<List<Output>> {
  when outputs is {
    [] -> None
    [o, ..rest] ->
      if o.address.payment_credential == KeyCredential(key) && o.datum == NoDatum && o.reference_script == None && payout_carries_exact(
        o,
        asset,
        q,
      ) {
        Some(rest)
      } else {
        when extract_beneficiary_payout(rest, key, asset, q) is {
          Some(tail) -> Some([o, ..tail])
          None -> None
        }
      }
  }
}

fn first_owner_address(owners: Owners) -> Address {
  expect [first, ..] = owners.keys
  key_address(first)
}

fn sum_direct_payout(outputs: List<Output>, addr: Address) -> Assets {
  list.foldl(
    outputs,
    assets.zero,
    fn(output, acc) {
      if output.address == addr && output.datum == NoDatum && output.reference_script == None {
        assets.merge(acc, output.value)
      } else {
        acc
      }
    },
  )
}

fn params_valid(
  genesis32: ByteArray,
  seed: OutputReference,
  attestor_vk: VerificationKey,
) -> Bool {
  and {
    is_hash32(genesis32),
    is_hash32(seed.transaction_id),
    is_uint(seed.output_index),
    is_hash32(attestor_vk),
  }
}

fn validate_create_pool(
  genesis32: ByteArray,
  seed: OutputReference,
  attestor_vk: VerificationKey,
  own_policy: PolicyId,
  tx: Transaction,
) -> Bool {
  let seed_spent =
    list.any(tx.inputs, fn(input) { input.output_reference == seed })
  let no_own_script_in =
    list.all(
      tx.inputs,
      fn(input) { !pays_to_script(input.output.address, own_policy) },
    )
  expect [pool_out] =
    list.filter(
      tx.outputs,
      fn(output) { pays_to_script(output.address, own_policy) },
    )
  let p = account_state(pool_out, own_policy, attestor_vk)
  and {
    params_valid(genesis32, seed, attestor_vk)?,
    seed_spent?,
    no_own_script_in?,
    mints_exactly(tx.mint, own_policy, 1)?,
    is_positive_uint(p.remaining)?,
    (p.used_hashes == [])?,
    (p.revoked_hashes == [])?,
    threshold_signed(p.owners, tx)?,
    hidden_outflow_logic.no_hidden_outflows(tx)?,
    (tx.withdrawals == [])?,
    (tx.votes == [])?,
  }
}

fn validate_burn_pool(
  genesis32: ByteArray,
  seed: OutputReference,
  attestor_vk: VerificationKey,
  own_policy: PolicyId,
  tx: Transaction,
) -> Bool {
  let library_burn = wallet_mint.validate_burn(own_policy, tx)
  expect [pool_input] =
    list.filter(
      tx.inputs,
      fn(input) { pays_to_script(input.output.address, own_policy) },
    )
  let current = account_state(pool_input.output, own_policy, attestor_vk)
  expect Some(raw_redeemer) =
    pairs.get_first(tx.redeemers, Spend(pool_input.output_reference))
  expect action: Reward = raw_redeemer
  and {
    params_valid(genesis32, seed, attestor_vk)?,
    is_hash32(current.id)?,
    library_burn?,
    mints_exactly(tx.mint, own_policy, -1)?,
    (action == Close)?,
    list.all(
      tx.outputs,
      fn(output) { !pays_to_script(output.address, own_policy) },
    )?,
  }
}

fn validate_redeem(
  genesis32: ByteArray,
  attestor_vk: VerificationKey,
  h: PolicyId,
  own_ref: OutputReference,
  current: Pool,
  event: ByteArray,
  key: VerificationKeyHash,
  q: Int,
  expiry: Int,
  signature: ByteArray,
  tx: Transaction,
) -> Bool {
  expect is_hash32(event)
  expect is_hash28(key)
  expect is_positive_uint(q)
  expect is_uint(expiry)
  expect is_sig64(signature)
  expect q <= current.remaining
  expect tx.mint == assets.zero

  let msg = attestation_message(genesis32, current.id, event, key, q, expiry)
  let nullifier = compute_nullifier(current.id, event, key)

  expect [successor] =
    list.filter(tx.outputs, fn(o) { pays_to_script(o.address, h) })
  let next = account_state(successor, h, attestor_vk)
  let next_used = insert_sorted_hash(current.used_hashes, nullifier)

  let ext_inputs =
    list.filter(tx.inputs, fn(i) { i.output_reference != own_ref })
  let ext_inputs_ada_only =
    list.all(
      ext_inputs,
      fn(i) { assets.without_lovelace(i.output.value) == assets.zero },
    )
  let ext_addrs =
    list.unique(list.map(ext_inputs, fn(i) { i.output.address }))
  let non_script_outputs =
    list.filter(tx.outputs, fn(o) { !pays_to_script(o.address, h) })
  expect Some(change_outputs) =
    extract_beneficiary_payout(non_script_outputs, key, current.asset, q)
  let change_ok =
    list.all(
      change_outputs,
      fn(o) {
        and {
          list.has(ext_addrs, o.address),
          o.datum == NoDatum,
          o.reference_script == None,
          assets.without_lovelace(o.value) == assets.zero,
        }
      },
    )

  and {
    valid_redeem_window(tx.validity_range, current.end, expiry)?,
    list.has(tx.extra_signatories, key)?,
    verify_ed25519_signature(attestor_vk, msg, signature)?,
    (!list.has(current.used_hashes, nullifier))?,
    (!list.has(current.revoked_hashes, nullifier))?,
    (list.length(current.used_hashes) + list.length(current.revoked_hashes) < max_nullifiers)?,
    ext_inputs_ada_only?,
    change_ok?,
    (next == Pool {
      ..current,
      remaining: current.remaining - q,
      used_hashes: next_used,
    })?,
  }
}

fn validate_revoke(
  attestor_vk: VerificationKey,
  h: PolicyId,
  own_ref: OutputReference,
  current: Pool,
  hash: ByteArray,
  tx: Transaction,
) -> Bool {
  expect is_hash32(hash)
  expect tx.mint == assets.zero

  expect [successor] =
    list.filter(tx.outputs, fn(o) { pays_to_script(o.address, h) })
  let next = account_state(successor, h, attestor_vk)
  let next_revoked = insert_sorted_hash(current.revoked_hashes, hash)

  let ext_inputs =
    list.filter(tx.inputs, fn(i) { i.output_reference != own_ref })
  let ext_inputs_ada_only =
    list.all(
      ext_inputs,
      fn(i) { assets.without_lovelace(i.output.value) == assets.zero },
    )
  let ext_addrs =
    list.unique(list.map(ext_inputs, fn(i) { i.output.address }))
  let non_script_outputs =
    list.filter(tx.outputs, fn(o) { !pays_to_script(o.address, h) })
  let change_ok =
    list.all(
      non_script_outputs,
      fn(o) {
        and {
          list.has(ext_addrs, o.address),
          o.datum == NoDatum,
          o.reference_script == None,
          assets.without_lovelace(o.value) == assets.zero,
        }
      },
    )

  and {
    threshold_signed(current.owners, tx)?,
    (!list.has(current.used_hashes, hash))?,
    (!list.has(current.revoked_hashes, hash))?,
    (list.length(current.used_hashes) + list.length(current.revoked_hashes) < max_nullifiers)?,
    ext_inputs_ada_only?,
    change_ok?,
    (next == Pool { ..current, revoked_hashes: next_revoked })?,
  }
}

fn validate_close(h: PolicyId, current: Pool, tx: Transaction) -> Bool {
  let owner_addr = first_owner_address(current.owners)
  let owner_paid = sum_direct_payout(tx.outputs, owner_addr)
  let expected =
    assets.from_lovelace(current.reserve)
      |> assets.add(current.asset.policy, current.asset.name, current.remaining)
  let time_or_exhausted =
    current.remaining == 0 || after_pool_end(tx.validity_range, current.end)
  and {
    threshold_signed(current.owners, tx)?,
    time_or_exhausted?,
    wallet_mint.validate_burn(h, tx)?,
    mints_exactly(tx.mint, h, -1)?,
    list.all(tx.outputs, fn(o) { !pays_to_script(o.address, h) })?,
    assets.match(owner_paid, expected, >=)?,
  }
}

validator rewards(
  genesis32: ByteArray,
  seed: OutputReference,
  attestor_vk: VerificationKey,
) {
  mint(redeemer: MintAction, own_policy: PolicyId, tx: Transaction) {
    when redeemer is {
      CreatePool ->
        validate_create_pool(genesis32, seed, attestor_vk, own_policy, tx)
      BurnPool ->
        validate_burn_pool(genesis32, seed, attestor_vk, own_policy, tx)
    }
  }

  spend(
    datum: Option<Pool>,
    redeemer: Reward,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect params_valid(genesis32, seed, attestor_vk)
    expect Some(own_input) = find_input(tx.inputs, own_ref)
    expect Script(h) = own_input.output.address.payment_credential
    let current = account_state(own_input.output, h, attestor_vk)
    expect Some(witnessed) = datum
    expect witnessed == current
    expect only_own_script_input(tx.inputs, own_ref)
    expect hidden_outflow_logic.no_hidden_outflows(tx)
    expect tx.withdrawals == []
    expect tx.votes == []
    when redeemer is {
      Redeem { event, key, q, expiry, signature } ->
        validate_redeem(
          genesis32,
          attestor_vk,
          h,
          own_ref,
          current,
          event,
          key,
          q,
          expiry,
          signature,
          tx,
        )
      Revoke { hash } ->
        validate_revoke(attestor_vk, h, own_ref, current, hash, tx)
      Close -> validate_close(h, current, tx)
    }
  }

  else(_) {
    fail
  }
}

// ------------------------------------------------------------ unit tests ---

const test_genesis: ByteArray =
  #"9999999999999999999999999999999999999999999999999999999999999999"

const test_policy: ByteArray =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const test_pool_id: ByteArray =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa00000000"

const test_seed_tx: ByteArray =
  #"4444444444444444444444444444444444444444444444444444444444444444"

const test_own_tx: ByteArray =
  #"7777777777777777777777777777777777777777777777777777777777777777"

const test_owner1: ByteArray =
  #"11111111111111111111111111111111111111111111111111111111"

const test_owner2: ByteArray =
  #"33333333333333333333333333333333333333333333333333333333"

const test_owner3: ByteArray =
  #"55555555555555555555555555555555555555555555555555555555"

const test_ben_key: ByteArray =
  #"22222222222222222222222222222222222222222222222222222222"

const test_attacker_key: ByteArray =
  #"88888888888888888888888888888888888888888888888888888888"

const test_attestor_vk: ByteArray =
  #"2152f8d19b791d24453242e15f2eab6cb7cffa7b6a5ed30097960e069881db12"

const test_attestor_kh: ByteArray =
  #"93c191b1094746961f6f00fba27f3d8eff6a66490baf806d4e179fd8"

const test_event: ByteArray =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const test_sig_10_from_40: ByteArray =
  #"ef091cf3ba1cc358388ee7f1d1be625f98b6cd2ef7a37131c5f2fad4a566cb7aaf5b7ad119c44d3b8b4615ee0379db49c288e019cf34239d93a0e6cc02d77c0f"

const test_golden_msg_cbor: ByteArray =
  #"9f582099999999999999999999999999999999999999999999999999999999999999995820aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa000000005820cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc581c222222222222222222222222222222222222222222222222222222220a1a004c4b40ff"

const test_golden_nullifier: ByteArray =
  #"b7f923bfc0107b826d0a4ec0ea1c5cc3583210cc1b231691a448c3b66a0d1343"

const test_usdm_policy: ByteArray =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const test_usdm_name: ByteArray = #"5553444d"

fn test_seed() -> OutputReference {
  OutputReference { transaction_id: test_seed_tx, output_index: 0 }
}

fn test_own_ref() -> OutputReference {
  OutputReference { transaction_id: test_own_tx, output_index: 0 }
}

fn test_ext_ref() -> OutputReference {
  OutputReference { transaction_id: test_own_tx, output_index: 1 }
}

fn test_owners() -> Owners {
  Owners { threshold: 2, keys: [test_owner1, test_owner2, test_owner3] }
}

fn test_interval(lo: Int, hi: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound { bound_type: Finite(lo), is_inclusive: True },
    upper_bound: IntervalBound { bound_type: Finite(hi), is_inclusive: False },
  }
}

fn test_pool(
  asset: AssetId,
  remaining: Int,
  end: Int,
  used_hashes: List<ByteArray>,
  revoked_hashes: List<ByteArray>,
  reserve: Int,
) -> Pool {
  Pool {
    id: test_pool_id,
    owners: test_owners(),
    attestor_key: test_attestor_kh,
    asset,
    remaining,
    end,
    used_hashes,
    revoked_hashes,
    reserve,
  }
}

fn pool_output(p: Pool) -> Output {
  let raw: Data = p
  Output {
    address: account_address(test_policy),
    value: expected_value(test_policy, p),
    datum: InlineDatum(raw),
    reference_script: None,
  }
}

fn pool_input(p: Pool) -> Input {
  Input { output_reference: test_own_ref(), output: pool_output(p) }
}

fn ada_key_out(k: ByteArray, lovelace: Int) -> Output {
  Output {
    address: key_address(k),
    value: assets.from_lovelace(lovelace),
    datum: NoDatum,
    reference_script: None,
  }
}

fn make_32_hashes() -> List<ByteArray> {
  list.range(0, 31)
    |> list.map(
        fn(i) {
          let raw: Data = i
          blake2b_256(cbor.serialise(raw))
        },
      )
    |> list.sort(bytearray.compare)
}

test rewards_golden_cbor_nullifier_and_signature_parity() {
  let msg =
    attestation_message(
      test_genesis,
      test_pool_id,
      test_event,
      test_ben_key,
      10,
      5000000,
    )
  let nul = compute_nullifier(test_pool_id, test_event, test_ben_key)
  and {
    (msg == test_golden_msg_cbor)?,
    (nul == test_golden_nullifier)?,
    (blake2b_224(test_attestor_vk) == test_attestor_kh)?,
    verify_ed25519_signature(test_attestor_vk, msg, test_sig_10_from_40)?,
  }
}

test rewards_golden_datum_and_redeemer_cbor_parity() {
  let usdm = AssetId { policy: test_usdm_policy, name: test_usdm_name }
  let rev_hash =
    #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"
  let p_rich: Data =
    test_pool(usdm, 30, 10000000, [test_golden_nullifier], [rev_hash], 2000000)
  let r_redeem: Data =
    Redeem {
      event: test_event,
      key: test_ben_key,
      q: 10,
      expiry: 5000000,
      signature: test_sig_10_from_40,
    }
  let r_revoke: Data = Revoke { hash: test_golden_nullifier }
  let r_close: Data = Close
  let m_create: Data = CreatePool
  let m_burn: Data = BurnPool
  let expected_pool_cbor =
    #"d8799f5820aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa00000000d8799f029f581c11111111111111111111111111111111111111111111111111111111581c33333333333333333333333333333333333333333333333333333333581c55555555555555555555555555555555555555555555555555555555ffff581c93c191b1094746961f6f00fba27f3d8eff6a66490baf806d4e179fd8d8799f581cbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb445553444dff181e1a009896809f5820b7f923bfc0107b826d0a4ec0ea1c5cc3583210cc1b231691a448c3b66a0d1343ff9f5820ddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddff1a001e8480ff"
  let expected_redeem_cbor =
    #"d8799f5820cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc581c222222222222222222222222222222222222222222222222222222220a1a004c4b405840ef091cf3ba1cc358388ee7f1d1be625f98b6cd2ef7a37131c5f2fad4a566cb7aaf5b7ad119c44d3b8b4615ee0379db49c288e019cf34239d93a0e6cc02d77c0fff"
  let expected_revoke_cbor =
    #"d87a9f5820b7f923bfc0107b826d0a4ec0ea1c5cc3583210cc1b231691a448c3b66a0d1343ff"
  and {
    (cbor.serialise(p_rich) == expected_pool_cbor)?,
    (cbor.serialise(r_redeem) == expected_redeem_cbor)?,
    (cbor.serialise(r_revoke) == expected_revoke_cbor)?,
    (cbor.serialise(r_close) == #"d87b80")?,
    (cbor.serialise(m_create) == #"d87980")?,
    (cbor.serialise(m_burn) == #"d87a80")?,
  }
}

test rewards_mint_create_ok() {
  let p = test_pool(ada_asset, 40, 10000000, [], [], 2000000)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: test_seed(),
          output: ada_key_out(test_owner1, 5000000),
        },
      ],
      outputs: [pool_output(p)],
      mint: assets.from_asset(test_policy, marker_name, 1),
      extra_signatories: [test_owner1, test_owner2],
    }
  rewards.mint(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    CreatePool,
    test_policy,
    tx,
  )
}

test rewards_mint_rejects_missing_seed() fail {
  let p = test_pool(ada_asset, 40, 10000000, [], [], 2000000)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: test_ext_ref(),
          output: ada_key_out(test_owner1, 5000000),
        },
      ],
      outputs: [pool_output(p)],
      mint: assets.from_asset(test_policy, marker_name, 1),
      extra_signatories: [test_owner1, test_owner2],
    }
  rewards.mint(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    CreatePool,
    test_policy,
    tx,
  )
}

test rewards_mint_rejects_wrong_attestor_hash() fail {
  let p =
    Pool {
      ..test_pool(ada_asset, 40, 10000000, [], [], 2000000),
      attestor_key: test_attacker_key,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: test_seed(),
          output: ada_key_out(test_owner1, 5000000),
        },
      ],
      outputs: [pool_output(p)],
      mint: assets.from_asset(test_policy, marker_name, 1),
      extra_signatories: [test_owner1, test_owner2],
    }
  rewards.mint(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    CreatePool,
    test_policy,
    tx,
  )
}

test rewards_mint_rejects_zero_remaining() fail {
  let p = test_pool(ada_asset, 0, 10000000, [], [], 2000000)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: test_seed(),
          output: ada_key_out(test_owner1, 5000000),
        },
      ],
      outputs: [pool_output(p)],
      mint: assets.from_asset(test_policy, marker_name, 1),
      extra_signatories: [test_owner1, test_owner2],
    }
  rewards.mint(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    CreatePool,
    test_policy,
    tx,
  )
}

test rewards_mint_rejects_nonempty_hashes() fail {
  let p =
    test_pool(ada_asset, 40, 10000000, [test_golden_nullifier], [], 2000000)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: test_seed(),
          output: ada_key_out(test_owner1, 5000000),
        },
      ],
      outputs: [pool_output(p)],
      mint: assets.from_asset(test_policy, marker_name, 1),
      extra_signatories: [test_owner1, test_owner2],
    }
  rewards.mint(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    CreatePool,
    test_policy,
    tx,
  )
}

test rewards_redeem_10_from_40_leaves_30_ok() {
  let p0 = test_pool(ada_asset, 40, 10000000, [], [], 2000000)
  let p1 =
    test_pool(ada_asset, 30, 10000000, [test_golden_nullifier], [], 2000000)
  let r =
    Redeem {
      event: test_event,
      key: test_ben_key,
      q: 10,
      expiry: 5000000,
      signature: test_sig_10_from_40,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1), ada_key_out(test_ben_key, 10)],
      validity_range: test_interval(1000000, 5000000),
      extra_signatories: [test_ben_key],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    r,
    test_own_ref(),
    tx,
  )
}

test rewards_redeem_native_asset_with_sponsor_ok() {
  let usdm = AssetId { policy: test_usdm_policy, name: test_usdm_name }
  let p0 = test_pool(usdm, 40, 10000000, [], [], 2000000)
  let p1 = test_pool(usdm, 30, 10000000, [test_golden_nullifier], [], 2000000)
  let r =
    Redeem {
      event: test_event,
      key: test_ben_key,
      q: 10,
      expiry: 5000000,
      signature: test_sig_10_from_40,
    }
  let sponsor_in =
    Input {
      output_reference: test_ext_ref(),
      output: ada_key_out(test_owner1, 5000000),
    }
  let ben_out =
    Output {
      address: key_address(test_ben_key),
      value: assets.from_lovelace(1500000)
        |> assets.add(test_usdm_policy, test_usdm_name, 10),
      datum: NoDatum,
      reference_script: None,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0), sponsor_in],
      outputs: [
        pool_output(p1),
        ben_out,
        ada_key_out(test_owner1, 3200000),
      ],
      fee: 300000,
      validity_range: test_interval(1000000, 4000000),
      extra_signatories: [test_ben_key],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    r,
    test_own_ref(),
    tx,
  )
}

test rewards_redeem_exhausts_pool_ok() {
  let p0 = test_pool(ada_asset, 10, 10000000, [], [], 2000000)
  let p1 =
    test_pool(ada_asset, 0, 10000000, [test_golden_nullifier], [], 2000000)
  let r =
    Redeem {
      event: test_event,
      key: test_ben_key,
      q: 10,
      expiry: 5000000,
      signature: test_sig_10_from_40,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1), ada_key_out(test_ben_key, 10)],
      validity_range: test_interval(1000000, 4000000),
      extra_signatories: [test_ben_key],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    r,
    test_own_ref(),
    tx,
  )
}

test rewards_redeem_rejects_bad_signature() fail {
  let p0 = test_pool(ada_asset, 40, 10000000, [], [], 2000000)
  let p1 =
    test_pool(ada_asset, 30, 10000000, [test_golden_nullifier], [], 2000000)
  let bad_sig =
    #"ff091cf3ba1cc358388ee7f1d1be625f98b6cd2ef7a37131c5f2fad4a566cb7aaf5b7ad119c44d3b8b4615ee0379db49c288e019cf34239d93a0e6cc02d77c0f"
  let r =
    Redeem {
      event: test_event,
      key: test_ben_key,
      q: 10,
      expiry: 5000000,
      signature: bad_sig,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1), ada_key_out(test_ben_key, 10)],
      validity_range: test_interval(1000000, 4000000),
      extra_signatories: [test_ben_key],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    r,
    test_own_ref(),
    tx,
  )
}

test rewards_redeem_rejects_wrong_beneficiary_signer() fail {
  let p0 = test_pool(ada_asset, 40, 10000000, [], [], 2000000)
  let p1 =
    test_pool(ada_asset, 30, 10000000, [test_golden_nullifier], [], 2000000)
  let r =
    Redeem {
      event: test_event,
      key: test_ben_key,
      q: 10,
      expiry: 5000000,
      signature: test_sig_10_from_40,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1), ada_key_out(test_ben_key, 10)],
      validity_range: test_interval(1000000, 4000000),
      extra_signatories: [test_attacker_key],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    r,
    test_own_ref(),
    tx,
  )
}

test rewards_redeem_rejects_wrong_payout_address() fail {
  let p0 = test_pool(ada_asset, 40, 10000000, [], [], 2000000)
  let p1 =
    test_pool(ada_asset, 30, 10000000, [test_golden_nullifier], [], 2000000)
  let r =
    Redeem {
      event: test_event,
      key: test_ben_key,
      q: 10,
      expiry: 5000000,
      signature: test_sig_10_from_40,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1), ada_key_out(test_attacker_key, 10)],
      validity_range: test_interval(1000000, 4000000),
      extra_signatories: [test_ben_key],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    r,
    test_own_ref(),
    tx,
  )
}

test rewards_redeem_rejects_duplicate_nullifier() fail {
  let p0 =
    test_pool(ada_asset, 40, 10000000, [test_golden_nullifier], [], 2000000)
  let p1 =
    test_pool(ada_asset, 30, 10000000, [test_golden_nullifier], [], 2000000)
  let r =
    Redeem {
      event: test_event,
      key: test_ben_key,
      q: 10,
      expiry: 5000000,
      signature: test_sig_10_from_40,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1), ada_key_out(test_ben_key, 10)],
      validity_range: test_interval(1000000, 4000000),
      extra_signatories: [test_ben_key],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    r,
    test_own_ref(),
    tx,
  )
}

test rewards_redeem_rejects_revoked_nullifier() fail {
  let p0 =
    test_pool(ada_asset, 40, 10000000, [], [test_golden_nullifier], 2000000)
  let p1 =
    test_pool(
      ada_asset,
      30,
      10000000,
      [test_golden_nullifier],
      [test_golden_nullifier],
      2000000,
    )
  let r =
    Redeem {
      event: test_event,
      key: test_ben_key,
      q: 10,
      expiry: 5000000,
      signature: test_sig_10_from_40,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1), ada_key_out(test_ben_key, 10)],
      validity_range: test_interval(1000000, 4000000),
      extra_signatories: [test_ben_key],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    r,
    test_own_ref(),
    tx,
  )
}

test rewards_redeem_rejects_past_attestation_expiry() fail {
  let p0 = test_pool(ada_asset, 40, 10000000, [], [], 2000000)
  let p1 =
    test_pool(ada_asset, 30, 10000000, [test_golden_nullifier], [], 2000000)
  let r =
    Redeem {
      event: test_event,
      key: test_ben_key,
      q: 10,
      expiry: 5000000,
      signature: test_sig_10_from_40,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1), ada_key_out(test_ben_key, 10)],
      validity_range: test_interval(1000000, 5000001),
      extra_signatories: [test_ben_key],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    r,
    test_own_ref(),
    tx,
  )
}

test rewards_redeem_rejects_past_pool_end() fail {
  let p0 = test_pool(ada_asset, 40, 3000000, [], [], 2000000)
  let p1 =
    test_pool(ada_asset, 30, 3000000, [test_golden_nullifier], [], 2000000)
  let r =
    Redeem {
      event: test_event,
      key: test_ben_key,
      q: 10,
      expiry: 5000000,
      signature: test_sig_10_from_40,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1), ada_key_out(test_ben_key, 10)],
      validity_range: test_interval(1000000, 3000001),
      extra_signatories: [test_ben_key],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    r,
    test_own_ref(),
    tx,
  )
}

test rewards_redeem_rejects_unbounded_validity_range() fail {
  let p0 = test_pool(ada_asset, 40, 10000000, [], [], 2000000)
  let p1 =
    test_pool(ada_asset, 30, 10000000, [test_golden_nullifier], [], 2000000)
  let r =
    Redeem {
      event: test_event,
      key: test_ben_key,
      q: 10,
      expiry: 5000000,
      signature: test_sig_10_from_40,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1), ada_key_out(test_ben_key, 10)],
      extra_signatories: [test_ben_key],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    r,
    test_own_ref(),
    tx,
  )
}

test rewards_redeem_rejects_over_remaining() fail {
  let p0 = test_pool(ada_asset, 9, 10000000, [], [], 2000000)
  let p1 =
    test_pool(ada_asset, 0, 10000000, [test_golden_nullifier], [], 2000000)
  let r =
    Redeem {
      event: test_event,
      key: test_ben_key,
      q: 10,
      expiry: 5000000,
      signature: test_sig_10_from_40,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1), ada_key_out(test_ben_key, 10)],
      validity_range: test_interval(1000000, 4000000),
      extra_signatories: [test_ben_key],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    r,
    test_own_ref(),
    tx,
  )
}

test rewards_redeem_rejects_non_conserved_pool() fail {
  let p0 = test_pool(ada_asset, 40, 10000000, [], [], 2000000)
  // Tamper: claims 10 but leaves 35 instead of 30
  let p1 =
    test_pool(ada_asset, 35, 10000000, [test_golden_nullifier], [], 2000000)
  let r =
    Redeem {
      event: test_event,
      key: test_ben_key,
      q: 10,
      expiry: 5000000,
      signature: test_sig_10_from_40,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1), ada_key_out(test_ben_key, 10)],
      validity_range: test_interval(1000000, 4000000),
      extra_signatories: [test_ben_key],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    r,
    test_own_ref(),
    tx,
  )
}

test rewards_redeem_rejects_capacity_32_exceeded() fail {
  let full32 = make_32_hashes()
  let p0 = test_pool(ada_asset, 40, 10000000, full32, [], 2000000)
  let p1 =
    test_pool(
      ada_asset,
      30,
      10000000,
      list.sort([test_golden_nullifier, ..full32], bytearray.compare),
      [],
      2000000,
    )
  let r =
    Redeem {
      event: test_event,
      key: test_ben_key,
      q: 10,
      expiry: 5000000,
      signature: test_sig_10_from_40,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1), ada_key_out(test_ben_key, 10)],
      validity_range: test_interval(1000000, 4000000),
      extra_signatories: [test_ben_key],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    r,
    test_own_ref(),
    tx,
  )
}

test rewards_revoke_before_use_ok() {
  let p0 = test_pool(ada_asset, 40, 10000000, [], [], 2000000)
  let p1 =
    test_pool(ada_asset, 40, 10000000, [], [test_golden_nullifier], 2000000)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1)],
      extra_signatories: [test_owner1, test_owner3],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    Revoke { hash: test_golden_nullifier },
    test_own_ref(),
    tx,
  )
}

test rewards_revoke_rejects_non_threshold_owner() fail {
  let p0 = test_pool(ada_asset, 40, 10000000, [], [], 2000000)
  let p1 =
    test_pool(ada_asset, 40, 10000000, [], [test_golden_nullifier], 2000000)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1)],
      extra_signatories: [test_owner1],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    Revoke { hash: test_golden_nullifier },
    test_own_ref(),
    tx,
  )
}

test rewards_revoke_rejects_already_used() fail {
  let p0 =
    test_pool(ada_asset, 30, 10000000, [test_golden_nullifier], [], 2000000)
  let p1 =
    test_pool(
      ada_asset,
      30,
      10000000,
      [test_golden_nullifier],
      [test_golden_nullifier],
      2000000,
    )
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1)],
      extra_signatories: [test_owner1, test_owner2],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    Revoke { hash: test_golden_nullifier },
    test_own_ref(),
    tx,
  )
}

test rewards_close_after_end_ok() {
  let p0 =
    test_pool(ada_asset, 30, 10000000, [test_golden_nullifier], [], 2000000)
  let close_raw: Data = Close
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [ada_key_out(test_owner1, 2000030)],
      mint: assets.from_asset(test_policy, marker_name, -1),
      validity_range: test_interval(10000000, 10060000),
      extra_signatories: [test_owner1, test_owner2],
      redeemers: [Pair(Spend(test_own_ref()), close_raw)],
    }
  rewards.mint(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    BurnPool,
    test_policy,
    tx,
  ) && rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    Close,
    test_own_ref(),
    tx,
  )
}

test rewards_close_when_exhausted_before_end_ok() {
  let p0 =
    test_pool(ada_asset, 0, 10000000, [test_golden_nullifier], [], 2000000)
  let close_raw: Data = Close
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [ada_key_out(test_owner1, 2000000)],
      mint: assets.from_asset(test_policy, marker_name, -1),
      validity_range: test_interval(1000000, 1060000),
      extra_signatories: [test_owner1, test_owner2],
      redeemers: [Pair(Spend(test_own_ref()), close_raw)],
    }
  rewards.mint(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    BurnPool,
    test_policy,
    tx,
  ) && rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    Close,
    test_own_ref(),
    tx,
  )
}

test rewards_close_rejects_before_end_when_nonempty() fail {
  let p0 = test_pool(ada_asset, 30, 10000000, [], [], 2000000)
  let close_raw: Data = Close
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [ada_key_out(test_owner1, 2000030)],
      mint: assets.from_asset(test_policy, marker_name, -1),
      validity_range: test_interval(9999999, 10060000),
      extra_signatories: [test_owner1, test_owner2],
      redeemers: [Pair(Spend(test_own_ref()), close_raw)],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    Close,
    test_own_ref(),
    tx,
  )
}

test rewards_close_rejects_missing_nft_burn() fail {
  let p0 = test_pool(ada_asset, 30, 10000000, [], [], 2000000)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [ada_key_out(test_owner1, 2000030)],
      validity_range: test_interval(10000000, 10060000),
      extra_signatories: [test_owner1, test_owner2],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    Close,
    test_own_ref(),
    tx,
  )
}

test rewards_close_rejects_short_payout() fail {
  let p0 = test_pool(ada_asset, 30, 10000000, [], [], 2000000)
  let close_raw: Data = Close
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [ada_key_out(test_owner1, 2000029)],
      mint: assets.from_asset(test_policy, marker_name, -1),
      validity_range: test_interval(10000000, 10060000),
      extra_signatories: [test_owner1, test_owner2],
      redeemers: [Pair(Spend(test_own_ref()), close_raw)],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    Close,
    test_own_ref(),
    tx,
  )
}

test rewards_redeem_rejects_wrong_attestor_vk() fail {
  let other_vk =
    #"0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20"
  let p0 = test_pool(ada_asset, 40, 10000000, [], [], 2000000)
  let p1 =
    test_pool(ada_asset, 30, 10000000, [test_golden_nullifier], [], 2000000)
  let r =
    Redeem {
      event: test_event,
      key: test_ben_key,
      q: 10,
      expiry: 5000000,
      signature: test_sig_10_from_40,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1), ada_key_out(test_ben_key, 10)],
      validity_range: test_interval(1000000, 4000000),
      extra_signatories: [test_ben_key],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    other_vk,
    Some(p0),
    r,
    test_own_ref(),
    tx,
  )
}

test rewards_redeem_rejects_zero_q() fail {
  let p0 = test_pool(ada_asset, 40, 10000000, [], [], 2000000)
  let p1 =
    test_pool(ada_asset, 40, 10000000, [test_golden_nullifier], [], 2000000)
  let r =
    Redeem {
      event: test_event,
      key: test_ben_key,
      q: 0,
      expiry: 5000000,
      signature: test_sig_10_from_40,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1)],
      validity_range: test_interval(1000000, 4000000),
      extra_signatories: [test_ben_key],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    r,
    test_own_ref(),
    tx,
  )
}

test rewards_revoke_rejects_duplicate_revoke() fail {
  let p0 =
    test_pool(ada_asset, 40, 10000000, [], [test_golden_nullifier], 2000000)
  let p1 =
    test_pool(ada_asset, 40, 10000000, [], [test_golden_nullifier], 2000000)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1)],
      extra_signatories: [test_owner1, test_owner2],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    Revoke { hash: test_golden_nullifier },
    test_own_ref(),
    tx,
  )
}

test rewards_revoke_rejects_capacity_32_exceeded() fail {
  let full32 = make_32_hashes()
  let p0 = test_pool(ada_asset, 40, 10000000, full32, [], 2000000)
  let p1 =
    test_pool(ada_asset, 40, 10000000, full32, [test_golden_nullifier], 2000000)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [pool_output(p1)],
      extra_signatories: [test_owner1, test_owner2],
    }
  rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    Revoke { hash: test_golden_nullifier },
    test_own_ref(),
    tx,
  )
}

test rewards_close_native_asset_after_end_ok() {
  let usdm = AssetId { policy: test_usdm_policy, name: test_usdm_name }
  let p0 =
    test_pool(usdm, 30, 10000000, [test_golden_nullifier], [], 2000000)
  let close_raw: Data = Close
  let owner_out =
    Output {
      address: key_address(test_owner1),
      value: assets.from_lovelace(2000000)
        |> assets.add(test_usdm_policy, test_usdm_name, 30),
      datum: NoDatum,
      reference_script: None,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [owner_out],
      mint: assets.from_asset(test_policy, marker_name, -1),
      validity_range: test_interval(10000000, 10060000),
      extra_signatories: [test_owner1, test_owner2],
      redeemers: [Pair(Spend(test_own_ref()), close_raw)],
    }
  rewards.mint(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    BurnPool,
    test_policy,
    tx,
  ) && rewards.spend(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    Some(p0),
    Close,
    test_own_ref(),
    tx,
  )
}

test rewards_mint_rejects_burn_without_spend_close() fail {
  let p0 = test_pool(ada_asset, 30, 10000000, [], [], 2000000)
  let bad_raw: Data = Revoke { hash: test_golden_nullifier }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [pool_input(p0)],
      outputs: [ada_key_out(test_owner1, 2000030)],
      mint: assets.from_asset(test_policy, marker_name, -1),
      extra_signatories: [test_owner1, test_owner2],
      redeemers: [Pair(Spend(test_own_ref()), bad_raw)],
    }
  rewards.mint(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    BurnPool,
    test_policy,
    tx,
  )
}

test rewards_rejects_withdraw_purpose() fail {
  let raw: Data = Void
  rewards.else(
    test_genesis,
    test_seed(),
    test_attestor_vk,
    ScriptContext {
      transaction: placeholder,
      redeemer: raw,
      info: Withdrawing(KeyCredential(test_owner1)),
    },
  )
}
