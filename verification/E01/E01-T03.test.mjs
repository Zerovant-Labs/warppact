// E01-T03 • G1 validator artifact (P0-01/P0-03/P0-04 handoff, WP-14 ledger_policy).
// Environment: local Aiken toolchain only (no devnet, no network transaction).
// Verifies that the published G1 files are exactly what two clean builds and
// the shared ABI fixture produce, that every script hash follows the Plutus V3
// rule, that the ABI golden CBOR is what the compiled validator consumes, and
// that the compiled validator alone refuses forbidden purchases.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  ABI_PATH, ACCOUNT_VALIDATOR, D, G1_FILES, MARKER_NAME, NONE, ON_CHAIN, ROOT, aikenCheck, aikenVersion,
  applyParams, blake2b, bytesParam, cleanBuild, evalScript, finiteRange, fromCbor, g1Artifacts, input,
  inline, keyAddress, mintingCtx, outRef, outRefParam, output, plutusV3Hash, scriptAddress, sha256,
  some, spendingCtx, toCbor, toJsonData, txInfo, value,
} from './aiken.mjs';

console.log(`E01-T03 environment: node ${process.version}, ${aikenVersion()}, ${process.platform}-${process.arch}`);

const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const committed = {blueprint: read(G1_FILES.blueprint), sha256: read(G1_FILES.sha256), vectors: read(G1_FILES.vectors)};
const V = JSON.parse(committed.vectors);
const abi = JSON.parse(read(ABI_PATH));
const build1 = cleanBuild();
const build2 = cleanBuild();

test('G1 artifacts are reproducible from two clean builds', async (t) => {
  await t.test('two clean aiken builds are byte-identical', () => {
    assert.equal(sha256(build1), sha256(build2));
    assert.equal(build1, build2);
    console.log(`clean builds: 2 identical, sha256 ${sha256(build1)}`);
  });
  await t.test('published blueprint equals the clean build byte-for-byte', () => {
    assert.equal(committed.blueprint, build1, `${G1_FILES.blueprint} differs from aiken build`);
  });
  await t.test('published SHA-256 line matches the blueprint bytes', () => {
    assert.match(committed.sha256, /^[0-9a-f]{64} {2}warppact-v1\.json\n$/);
    assert.equal(committed.sha256.slice(0, 64), sha256(committed.blueprint));
    assert.equal(V.blueprint.sha256, sha256(committed.blueprint));
  });
  await t.test('published vectors equal a fresh derivation byte-for-byte', () => {
    const fresh = g1Artifacts(build1);
    assert.equal(committed.vectors, fresh.vectors);
    assert.equal(committed.sha256, fresh.sha256);
  });
  await t.test('versioned CIP-57 preamble', () => {
    const bp = JSON.parse(committed.blueprint);
    assert.equal(bp.preamble.version, '1.0.0');
    assert.equal(bp.preamble.plutusVersion, 'v3');
    assert.equal(bp.preamble.compiler.version, 'v1.1.24+bacbeb3');
    assert.equal(V.blueprint.preambleVersion, '1.0.0');
    assert.deepEqual(Object.keys(bp), ['preamble', 'validators', 'definitions']);
    for (const p of ['mint', 'spend', 'else']) {
      const v = bp.validators.find((x) => x.title === `${ACCOUNT_VALIDATOR}.${p}`);
      assert.ok(v, `${p} handler present`);
      assert.deepEqual(v.parameters.map((x) => x.title), ['owner', 'seed']);
    }
    // The scaffold example is preserved alongside the account validator.
    assert.equal(bp.validators.filter((x) => x.title.startsWith('giftcard.')).length, 4);
  });
});

test('script identities follow the Plutus V3 hash rule', async (t) => {
  await t.test('harness BLAKE2b matches Node blake2b512 and the empty-input 224-bit digest', () => {
    for (const n of [0, 1, 127, 128, 129, 1000, 6000]) {
      const d = randomBytes(n);
      assert.equal(blake2b(d, 64), createHash('blake2b512').update(d).digest('hex'), `length ${n}`);
    }
    assert.equal(blake2b(Buffer.alloc(0), 28), '836cc68931c2e4e3e838602eca1902591d216837bafddfe6f0c8cb07');
  });
  await t.test('every blueprint validator hash = blake2b-224(0x03 || compiledCode)', () => {
    const bp = JSON.parse(committed.blueprint);
    for (const v of bp.validators) assert.equal(plutusV3Hash(v.compiledCode), v.hash, v.title);
    const acct = bp.validators.find((x) => x.title === `${ACCOUNT_VALIDATOR}.mint`);
    assert.equal(V.unapplied.scriptHash, acct.hash);
    assert.equal(V.unapplied.compiledCodeSha256, sha256(Buffer.from(acct.compiledCode, 'hex')));
    assert.equal(V.unapplied.sizeBytes, acct.compiledCode.length / 2);
    console.log(`unapplied ${ACCOUNT_VALIDATOR}: ${acct.hash} (${acct.compiledCode.length / 2} bytes)`);
  });
  await t.test('applied instances re-derive from the published blueprint and parameter CBOR', () => {
    assert.deepEqual(V.parameters.order, ['ownerKeyHash', 'seedRef']);
    assert.equal(V.instances.length, 2);
    for (const inst of V.instances) {
      const [tx, ix] = inst.seedRef.split('#');
      assert.deepEqual(inst.parametersCbor, [bytesParam(inst.ownerKeyHash), outRefParam(tx, Number(ix))]);
      const applied = applyParams(committed.blueprint, 'account', 'account', inst.parametersCbor).validators;
      const handlers = applied.filter((v) => v.title.startsWith(`${ACCOUNT_VALIDATOR}.`));
      assert.equal(handlers.length, 3);
      for (const h of handlers) assert.equal(h.hash, inst.scriptHash, `${inst.name} ${h.title}`);
      const code = handlers[0].compiledCode;
      assert.equal(plutusV3Hash(code), inst.scriptHash);
      assert.equal(inst.appliedCompiledCodeSha256, sha256(Buffer.from(code, 'hex')));
      if (inst.appliedCompiledCode !== undefined) assert.equal(inst.appliedCompiledCode, code);
      assert.equal(inst.markerPolicyId, inst.scriptHash);
      assert.equal(inst.markerAssetNameHex, MARKER_NAME);
      assert.equal(inst.accountId, `preprod:${inst.scriptHash}.${MARKER_NAME}`);
      assert.equal(inst.testnetEnterpriseAddressHex, `70${inst.scriptHash}`);
      console.log(`instance ${inst.name}: owner ${inst.ownerKeyHash.slice(0, 4)}.., seed ${inst.seedRef.slice(0, 4)}..#${ix} -> ${inst.scriptHash}`);
    }
    assert.notEqual(V.instances[0].scriptHash, V.instances[1].scriptHash, 'distinct instances');
    assert.notEqual(V.instances[0].scriptHash, V.unapplied.scriptHash);
  });
  await t.test('ABI fixture instance uses the shared ABI parameter bytes', () => {
    assert.deepEqual(V.instances[0].parametersCbor, abi.parameters);
  });
});

test('codec golden vectors equal the shared ABI', async (t) => {
  await t.test('vectors reference the exact ABI file bytes', () => {
    assert.equal(V.abi.sha256, sha256(read(ABI_PATH)));
    assert.equal(V.abi.schemaVersion, abi.schemaVersion);
    assert.deepEqual(V.vectors.datum.datumOrder, abi.datumOrder);
  });
  const golden = [
    ['datum.initial', V.vectors.datum.initial, abi.initialDatum],
    ['datum.active', V.vectors.datum.active, abi.activeDatum],
    ...Object.entries(abi.actions).map(([k, hex]) => [`spend.${k}`, V.vectors.spend[k], hex]),
    ...Object.entries(abi.mint).map(([k, hex]) => [`mint.${k}`, V.vectors.mint[k], hex]),
  ];
  await t.test('every golden CBOR equals the ABI and round-trips through the strict decoder', () => {
    assert.equal(golden.length, 10);
    for (const [name, vec, hex] of golden) {
      assert.ok(vec, `${name} present`);
      assert.equal(vec.cbor, hex, `${name} CBOR differs from ABI`);
      const d = fromCbor(hex);
      assert.equal(toCbor(d), hex, `${name} is not canonical definite-length CBOR`);
      assert.deepEqual(vec.data, toJsonData(d), `${name} Data JSON`);
    }
    for (const hex of abi.parameters) assert.equal(toCbor(fromCbor(hex)), hex);
    console.log(`golden vectors: ${golden.map(([n]) => n).join(', ')}`);
  });
  await t.test('constructor tags follow 04 (spend 0..5, mint 0..1)', () => {
    const spend = {Fund: 0, Set: 1, Pay: 2, Revoke: 3, Withdraw: 4, Close: 5};
    for (const [k, tag] of Object.entries(spend)) {
      assert.equal(V.vectors.spend[k].tag, tag);
      assert.equal(fromCbor(V.vectors.spend[k].cbor).c, tag);
    }
    assert.equal(fromCbor(V.vectors.mint.Create.cbor).c, 0);
    assert.equal(fromCbor(V.vectors.mint.Destroy.cbor).c, 1);
  });
  await t.test('the strict decoder rejects non-canonical forms', () => {
    for (const bad of ['d8799f01ff', '9f01ff', 'c249010000000000000000', 'd88080', '0101', 'd87a', '']) {
      assert.throws(() => fromCbor(bad), /CBOR/, `accepted ${bad || '(empty)'}`);
    }
  });
});

// ------------------------------------ compiled validator on the golden vectors
const ADA = 1000000n;
const INST = V.instances[0];
const CODE = INST.appliedCompiledCode;
const H = INST.scriptHash;
const OWNER = INST.ownerKeyHash;
const DELEGATE = '22'.repeat(28);
const MERCHANT = '33'.repeat(28);
const OTHER = '99'.repeat(28);
const [SEED_TX] = INST.seedRef.split('#');
const EXPIRY = 1797163200000n;
const RANGE = finiteRange(1797150000000n, 1797159600000n);
const ACCOUNT = scriptAddress(H);
const ACC_REF = outRef('77'.repeat(32), 0);
const WALLET_REF = outRef('88'.repeat(32), 0);
const marker = (q) => [H, MARKER_NAME, q];

const g = (vec) => fromCbor(vec.cbor);
const INITIAL = g(V.vectors.datum.initial);
const ACTIVE = g(V.vectors.datum.active);
const S = Object.fromEntries(Object.keys(V.vectors.spend).map((k) => [k, g(V.vectors.spend[k])]));
const M = Object.fromEntries(Object.keys(V.vectors.mint).map((k) => [k, g(V.vectors.mint[k])]));
const FIELD = Object.fromEntries(abi.datumOrder.map((k, i) => [k, i]));
/** Copy a datum with named fields replaced (Data values). */
const withFields = (d, patch) => D.c(0, d.f.map((x, i) => {
  const k = abi.datumOrder[i];
  return k in patch ? patch[k] : x;
}));
const nextSeq = (d) => D.i(d.f[FIELD.seq].i + 1n);

const accountOut = (lovelace, d) => output(ACCOUNT, value(lovelace, [marker(1)]), inline(d));
function spendCtx(redeemer, {current, lovelace = 105n * ADA, outputs, signer, payer = signer, mint = [], range = RANGE}) {
  const tx = txInfo({
    inputs: [input(ACC_REF, accountOut(lovelace, current)), input(WALLET_REF, output(keyAddress(payer), value(20n * ADA)))],
    outputs, mint, signatories: [signer], range, redeemers: [[D.c(1, [ACC_REF]), redeemer]],
  });
  return spendingCtx(tx, redeemer, ACC_REF, some(current));
}
const accept = (name, ctx) => {
  const r = evalScript(CODE, ctx);
  assert.ok(r.ok, `${name} refused: ${r.out}`);
};
const refuse = (name, ctx) => {
  const r = evalScript(CODE, ctx);
  assert.equal(r.ok, false, `${name} accepted by the compiled validator`);
};

test('compiled validator accepts the golden vectors through the V1 lifecycle', async (t) => {
  await t.test('Create mints the marker with the golden initial datum', () => {
    const tx = txInfo({
      inputs: [input(outRef(SEED_TX, 0), output(keyAddress(OWNER), value(200n * ADA)))],
      outputs: [accountOut(105n * ADA, INITIAL), output(keyAddress(OWNER), value(90n * ADA))],
      mint: [marker(1)], signatories: [OWNER], redeemers: [[D.c(0, [D.b(H)]), M.Create]],
    });
    accept('Create', mintingCtx(tx, M.Create, H));
  });
  await t.test('Fund (golden) on the initial datum', () => {
    accept('Fund', spendCtx(S.Fund, {current: INITIAL, signer: OWNER,
      outputs: [accountOut(115n * ADA, withFields(INITIAL, {seq: nextSeq(INITIAL)}))]}));
  });
  await t.test('Set (golden) turns the golden initial datum into exactly the golden active datum', () => {
    accept('Set', spendCtx(S.Set, {current: INITIAL, signer: OWNER, outputs: [accountOut(105n * ADA, ACTIVE)]}));
  });
  await t.test('Pay (golden) from the golden active datum', () => {
    accept('Pay', spendCtx(S.Pay, {current: ACTIVE, signer: DELEGATE, outputs: [
      accountOut(102n * ADA, withFields(ACTIVE, {seq: nextSeq(ACTIVE), spent: D.i(3n * ADA)})),
      output(keyAddress(MERCHANT), value(3n * ADA)),
      output(keyAddress(DELEGATE), value(19n * ADA)),
    ]}));
  });
  await t.test('Revoke (golden) from the golden active datum', () => {
    accept('Revoke', spendCtx(S.Revoke, {current: ACTIVE, signer: OWNER, outputs: [accountOut(105n * ADA, withFields(ACTIVE, {
      seq: nextSeq(ACTIVE), enabled: D.i(0), delegate: NONE, cap: D.i(0), merchant: NONE, expiryMs: D.i(0)}))]}));
  });
  await t.test('Withdraw (golden) from the golden active datum', () => {
    accept('Withdraw', spendCtx(S.Withdraw, {current: ACTIVE, signer: OWNER, outputs: [
      accountOut(104n * ADA, withFields(ACTIVE, {seq: nextSeq(ACTIVE)})), output(keyAddress(OWNER), value(1n * ADA))]}));
  });
  await t.test('Close (golden) with Destroy (golden) burning the marker', () => {
    const ctx = spendCtx(S.Close, {current: ACTIVE, signer: OWNER, mint: [marker(-1)], outputs: [output(keyAddress(OWNER), value(105n * ADA))]});
    accept('Close', ctx);
    accept('Destroy', mintingCtx(ctx.f[0], M.Destroy, H));
  });
  console.log('compiled golden lifecycle: Create, Fund, Set, Pay, Revoke, Withdraw, Close, Destroy accepted');
});

// WP-14 ledger_policy: the compiled validator on its own (no engine, gateway,
// SDK or merchant code is loaded by this file) refuses each forbidden purchase.
test('ledger_policy: compiled validator refuses forbidden purchases independently of any client', async (t) => {
  const paid = (a, extra = {}) => withFields(ACTIVE, {seq: nextSeq(ACTIVE), spent: D.i(ACTIVE.f[FIELD.spent].i + a), ...extra});
  // The fee input always belongs to the delegate, so signature cases isolate the signature check.
  const pay = (a, {current = ACTIVE, signer = DELEGATE, successor, merchantOuts, range} = {}) => spendCtx(D.c(2, [D.i(a)]), {
    current, signer, payer: DELEGATE, range,
    outputs: [accountOut(105n * ADA - a, successor ?? paid(a)), ...(merchantOuts ?? [output(keyAddress(MERCHANT), value(a))])],
  });
  const FOREIGN = 'cc'.repeat(28);
  const cases = {
    above_cap: pay(5n * ADA + 1n),
    above_remaining_lifetime: (() => {
      const nearlySpent = withFields(ACTIVE, {spent: D.i(24n * ADA)});
      return pay(3n * ADA, {current: nearlySpent, successor: withFields(nearlySpent, {seq: nextSeq(nearlySpent), spent: D.i(27n * ADA)})});
    })(),
    // from_lovelace(0) is the empty value, so the merchant-output equation holds and only amount > 0 refuses.
    zero_amount: pay(0n, {merchantOuts: [output(keyAddress(MERCHANT), D.m([]))]}),
    unapproved_merchant: pay(3n * ADA, {merchantOuts: [output(keyAddress(OTHER), value(3n * ADA))]}),
    split_merchant_outputs: pay(3n * ADA, {merchantOuts: [output(keyAddress(MERCHANT), value(2n * ADA)), output(keyAddress(MERCHANT), value(1n * ADA))]}),
    native_asset_to_merchant: pay(3n * ADA, {merchantOuts: [output(keyAddress(MERCHANT), value(3n * ADA, [[FOREIGN, '01', 1n]]))]}),
    at_or_after_expiry: pay(3n * ADA, {range: finiteRange(1797150000000n, EXPIRY)}),
    disabled_mandate: (() => {
      const disabled = withFields(ACTIVE, {enabled: D.i(0)});
      return pay(3n * ADA, {current: disabled, successor: withFields(disabled, {seq: nextSeq(disabled), spent: D.i(3n * ADA)})});
    })(),
    after_revoke: (() => {
      const revoked = withFields(ACTIVE, {enabled: D.i(0), delegate: NONE, cap: D.i(0), merchant: NONE, expiryMs: D.i(0)});
      return pay(3n * ADA, {current: revoked, successor: withFields(revoked, {seq: nextSeq(revoked), spent: D.i(3n * ADA)})});
    })(),
    signed_by_owner_not_delegate: pay(3n * ADA, {signer: OWNER}),
    signed_by_other_key: pay(3n * ADA, {signer: OTHER}),
    successor_resets_budget: pay(3n * ADA, {successor: withFields(ACTIVE, {seq: nextSeq(ACTIVE)})}),
    successor_raises_ceiling: pay(3n * ADA, {successor: paid(3n * ADA, {ceiling: some(D.i(50n * ADA))})}),
    successor_redirects_merchant: pay(3n * ADA, {successor: paid(3n * ADA, {merchant: some(keyAddress(OTHER))})}),
  };
  await t.test('control: the golden Pay is accepted', () => accept('Pay control', pay(3n * ADA)));
  for (const [name, ctx] of Object.entries(cases)) {
    await t.test(`ledger_policy_${name}`, () => refuse(name, ctx));
  }
  console.log(`ledger_policy: ${Object.keys(cases).length} forbidden purchases refused by the compiled validator`);
});

test('team Aiken suite passes independently of the engine', () => {
  const report = aikenCheck(ON_CHAIN);
  assert.equal(report.exitCode, 0);
  assert.equal(report.summary.failed, 0);
  assert.ok(report.summary.total >= 193, `expected >= 193 team and scaffold cases, got ${report.summary.total}`);
  console.log(`aiken check: ${report.summary.passed}/${report.summary.total}`);
});
