// Shared helpers for E01 verification wrappers. Executes the real Aiken
// toolchain; never substitutes fixtures for compiler or test results.
import {spawnSync} from 'node:child_process';
import {cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, existsSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ON_CHAIN = join(ROOT, 'on-chain');
export const AIKEN_VERSION = '1.1.24';
const ENV = {...process.env, _ZO_DOCTOR: '0', NO_COLOR: '1'};

export function run(cmd, args, cwd, {allowFail = false} = {}) {
  const started = Date.now();
  const r = spawnSync(cmd, args, {cwd, env: ENV, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024});
  const line = `$ (cd ${cwd.replace(ROOT, '<repo>')} && ${cmd} ${args.join(' ')}) -> exit ${r.status ?? r.error?.code} in ${Date.now() - started}ms`;
  console.log(line);
  if (r.error) throw new Error(`BLOCKED: cannot execute ${cmd}: ${r.error.message}`);
  if (!allowFail && r.status !== 0) throw new Error(`${line}\n${r.stderr.slice(-4000)}`);
  return r;
}

export function aikenVersion() {
  const out = run('aiken', ['--version'], ROOT).stdout.trim();
  return out;
}

/** Run `aiken check` in `dir` and return the parsed JSON report. */
export function aikenCheck(dir, extra = []) {
  const r = run('aiken', ['check', ...extra], dir, {allowFail: true});
  let report;
  try { report = JSON.parse(r.stdout); } catch {
    throw new Error(`aiken check produced no JSON report (exit ${r.status}):\n${r.stderr.slice(-4000)}`);
  }
  report.exitCode = r.status;
  return report;
}

/** Flatten an aiken check report into {module,title,status,traces}. */
export function testsOf(report) {
  return report.modules.flatMap((m) => m.tests.map((t) => ({module: m.name, title: t.title, status: t.status, traces: t.traces ?? []})));
}

export function printCases(label, cases) {
  console.log(`${label}: ${cases.length} cases`);
  for (const c of cases) console.log(`  ${c.status.padEnd(4)} ${c.module}.${c.title}`);
}

/** Build the project blueprint into a temporary file and return it parsed. */
export function buildBlueprint() {
  const dir = mkdtempSync(join(tmpdir(), 'wp-e01-bp-'));
  try {
    const out = join(dir, 'plutus.json');
    run('aiken', ['build', '--out', out], ON_CHAIN);
    return {text: readFileSync(out, 'utf8'), json: JSON.parse(readFileSync(out, 'utf8'))};
  } finally { rmSync(dir, {recursive: true, force: true}); }
}

/** Apply CBOR-hex parameters in order to validator module.name of `blueprintText`. */
export function applyParams(blueprintText, module, validator, paramsHex) {
  const dir = mkdtempSync(join(tmpdir(), 'wp-e01-apply-'));
  try {
    let current = join(dir, 'in.json');
    writeFileSync(current, blueprintText);
    paramsHex.forEach((hex, i) => {
      const next = join(dir, `step${i}.json`);
      run('aiken', ['blueprint', 'apply', '-i', current, '-m', module, '-v', validator, '-o', next, hex], dir);
      current = next;
    });
    return JSON.parse(readFileSync(current, 'utf8'));
  } finally { rmSync(dir, {recursive: true, force: true}); }
}

/** Run the pinned upstream ContractsLibrary test suite from a scratch copy. */
export function upstreamCheck() {
  const pkg = join(ON_CHAIN, 'build', 'packages', 'input-output-hk-contracts-library-aiken');
  if (!existsSync(join(pkg, 'aiken.toml'))) throw new Error('BLOCKED: upstream package not resolved; run aiken check in on-chain first');
  const dir = mkdtempSync(join(tmpdir(), 'wp-e01-upstream-'));
  try {
    cpSync(pkg, join(dir, 'lib'), {recursive: true, filter: (p) => !p.includes(`${join(pkg, 'build')}`)});
    const toml = readFileSync(join(dir, 'lib', 'aiken.toml'), 'utf8');
    return {toml, report: aikenCheck(join(dir, 'lib'))};
  } finally { rmSync(dir, {recursive: true, force: true}); }
}

// Plutus Data CBOR for the account parameters (definite-length).
export const bytesParam = (hex) => {
  if (!/^([0-9a-f]{2}){28}$/.test(hex)) throw new Error('expected 28-byte hex');
  return `581c${hex}`;
};
export const outRefParam = (txHex, index) => {
  if (!/^([0-9a-f]{2}){32}$/.test(txHex) || !Number.isInteger(index) || index < 0 || index > 23) throw new Error('bad outref');
  return `d879825820${txHex}${index.toString(16).padStart(2, '0')}`;
};

// ------------------------------------------------ fixture isolation (T01 finding 2)

const TEST_MARKER = '// ------------------------------------------------ direct validator tests ---';

/**
 * Static guard: protocol modules never use the test-only fixtures; in
 * validators/account.ak only test blocks after TEST_MARKER may use them.
 * Returns {handlers, tests} line counts for reporting.
 */
export function fixtureGuard() {
  for (const m of ['state', 'identity', 'transition']) {
    const src = readFileSync(join(ON_CHAIN, 'lib', 'warppact', `${m}.ak`), 'utf8');
    if (/warppact\/testkit/.test(src)) throw new Error(`${m}.ak imports warppact/testkit`);
  }
  const account = readFileSync(join(ON_CHAIN, 'validators', 'account.ak'), 'utf8');
  const at = account.indexOf(TEST_MARKER);
  if (at < 0) throw new Error('account.ak lacks the direct-test marker');
  const handlers = account.slice(0, at);
  const body = handlers.replace(/^use warppact\/testkit as k$/m, '');
  if (/\bk\./.test(body) || /testkit/.test(body.replace(/^\/\/.*$/gm, ''))) {
    throw new Error('validator handlers reference test-only fixtures');
  }
  if (/^\s*test\s/m.test(handlers)) throw new Error('test block above the direct-test marker');
  return {account, at};
}

/**
 * Build a copy of the on-chain project with every test-only artifact removed
 * (testkit.ak, *.test.ak, the testkit import and all direct tests in
 * account.ak) and return its blueprint; the account script must be identical.
 */
export function strippedBlueprint() {
  const {account, at} = fixtureGuard();
  const dir = mkdtempSync(join(tmpdir(), 'wp-e01-strip-'));
  try {
    const copy = join(dir, 'on-chain');
    cpSync(ON_CHAIN, copy, {recursive: true, filter: (p) => !p.startsWith(join(ON_CHAIN, 'build', 'aiken-compile')) && !p.endsWith('plutus.json')});
    rmSync(join(copy, 'lib', 'warppact', 'testkit.ak'));
    for (const t of ['identity.test.ak', 'transition.test.ak']) rmSync(join(copy, 'lib', 'warppact', t), {force: true});
    const stripped = account.slice(0, at).replace(/^\/\/ Test-only fixtures:.*\n/m, '').replace(/^use warppact\/testkit as k\n/m, '');
    writeFileSync(join(copy, 'validators', 'account.ak'), stripped);
    const out = join(dir, 'plutus.json');
    run('aiken', ['build', '--out', out], copy);
    return JSON.parse(readFileSync(out, 'utf8'));
  } finally { rmSync(dir, {recursive: true, force: true}); }
}

// ------------------------------------- PlutusData and compiled-entry evaluation

export const D = {
  i: (n) => ({i: BigInt(n)}),
  b: (hex) => ({b: hex}),
  c: (n, f = []) => ({c: n, f}),
  l: (xs) => ({l: xs}),
  m: (kvs) => ({m: kvs}),
};
export const NONE = D.c(1);
export const some = (x) => D.c(0, [x]);
export const TRUE = D.c(1);

export function toUplc(d) {
  if ('i' in d) return `I ${d.i}`;
  if ('b' in d) return `B #${d.b}`;
  if ('c' in d) return `Constr ${d.c} [${d.f.map(toUplc).join(', ')}]`;
  if ('l' in d) return `List [${d.l.map(toUplc).join(', ')}]`;
  if ('m' in d) return `Map [${d.m.map(([k, v]) => `(${toUplc(k)}, ${toUplc(v)})`).join(', ')}]`;
  throw new Error('bad data');
}

/** Definite-length Plutus Data CBOR (constructors 0..6 as tags 121..127). */
export function toCbor(d) {
  const head = (major, n) => {
    n = BigInt(n);
    if (n < 24n) return [(major << 5) | Number(n)];
    if (n < 256n) return [(major << 5) | 24, Number(n)];
    if (n < 65536n) return [(major << 5) | 25, Number(n >> 8n), Number(n & 255n)];
    if (n < 4294967296n) return [(major << 5) | 26, ...[24n, 16n, 8n, 0n].map((s) => Number((n >> s) & 255n))];
    if (n < 18446744073709551616n) return [(major << 5) | 27, ...[56n, 48n, 40n, 32n, 24n, 16n, 8n, 0n].map((s) => Number((n >> s) & 255n))];
    throw new Error('integer out of CBOR head range');
  };
  const enc = (x) => {
    if ('i' in x) return x.i >= 0n ? head(0, x.i) : head(1, -x.i - 1n);
    if ('b' in x) {
      const bytes = Buffer.from(x.b, 'hex');
      if (bytes.length > 64) throw new Error('chunked bytes not needed for V1 vectors');
      return [...head(2, bytes.length), ...bytes];
    }
    if ('c' in x) {
      if (x.c < 0 || x.c > 6) throw new Error('constructor outside 0..6');
      return [...head(6, 121 + x.c), ...head(4, x.f.length), ...x.f.flatMap(enc)];
    }
    if ('l' in x) return [...head(4, x.l.length), ...x.l.flatMap(enc)];
    if ('m' in x) return [...head(5, x.m.length), ...x.m.flatMap(([k, v]) => [...enc(k), ...enc(v)])];
    throw new Error('bad data');
  };
  return Buffer.from(enc(d)).toString('hex');
}

// ------------------------------------------- independent script-hash check

const B2_IV = [
  0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
];
const B2_SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4], [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13], [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11], [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5], [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
];
const M64 = (1n << 64n) - 1n;
const rotr = (x, n) => ((x >> n) | (x << (64n - n))) & M64;

/**
 * Unkeyed BLAKE2b (RFC 7693) with digest length `outLen` bytes. Kept in the
 * harness so the script-hash check is independent of Aiken and Mesh; it is
 * self-tested against Node's built-in blake2b512 at outLen 64.
 */
export function blake2b(data, outLen) {
  if (!Number.isInteger(outLen) || outLen < 1 || outLen > 64) throw new Error('blake2b: bad length');
  const h = B2_IV.slice();
  h[0] ^= 0x01010000n ^ BigInt(outLen);
  const bytes = Buffer.from(data);
  const blocks = Math.max(1, Math.ceil(bytes.length / 128));
  for (let blk = 0; blk < blocks; blk++) {
    const last = blk === blocks - 1;
    const chunk = Buffer.alloc(128);
    bytes.copy(chunk, 0, blk * 128, Math.min(bytes.length, (blk + 1) * 128));
    const m = Array.from({length: 16}, (_, i) => chunk.readBigUInt64LE(i * 8));
    const t = BigInt(last ? bytes.length : (blk + 1) * 128);
    const v = [...h, ...B2_IV];
    v[12] ^= t & M64; v[13] ^= t >> 64n;
    if (last) v[14] ^= M64;
    const G = (a, b, c, d, x, y) => {
      v[a] = (v[a] + v[b] + x) & M64; v[d] = rotr(v[d] ^ v[a], 32n);
      v[c] = (v[c] + v[d]) & M64; v[b] = rotr(v[b] ^ v[c], 24n);
      v[a] = (v[a] + v[b] + y) & M64; v[d] = rotr(v[d] ^ v[a], 16n);
      v[c] = (v[c] + v[d]) & M64; v[b] = rotr(v[b] ^ v[c], 63n);
    };
    for (let r = 0; r < 12; r++) {
      const s = B2_SIGMA[r % 10];
      G(0, 4, 8, 12, m[s[0]], m[s[1]]); G(1, 5, 9, 13, m[s[2]], m[s[3]]);
      G(2, 6, 10, 14, m[s[4]], m[s[5]]); G(3, 7, 11, 15, m[s[6]], m[s[7]]);
      G(0, 5, 10, 15, m[s[8]], m[s[9]]); G(1, 6, 11, 12, m[s[10]], m[s[11]]);
      G(2, 7, 8, 13, m[s[12]], m[s[13]]); G(3, 4, 9, 14, m[s[14]], m[s[15]]);
    }
    for (let i = 0; i < 8; i++) h[i] ^= v[i] ^ v[i + 8];
  }
  const out = Buffer.alloc(64);
  h.forEach((x, i) => out.writeBigUInt64LE(x, i * 8));
  return out.subarray(0, outLen).toString('hex');
}

/** Cardano script hash: blake2b-224 over the Plutus V3 tag 0x03 and the script bytes. */
export const plutusV3Hash = (compiledHex) => blake2b(Buffer.concat([Buffer.from([3]), Buffer.from(compiledHex, 'hex')]), 28);

/**
 * Strict decoder for definite-length Plutus Data CBOR (the V1 ABI encoding):
 * tags 121..127, uints/nints up to 64 bits, byte strings <= 64 bytes,
 * definite arrays and maps. Anything else (indefinite lengths, bignums,
 * chunked bytes, other tags, trailing bytes) throws.
 */
export function fromCbor(hex) {
  if (typeof hex !== 'string' || !/^([0-9a-f]{2})+$/.test(hex)) throw new Error('CBOR: expected lowercase hex');
  const buf = Buffer.from(hex, 'hex');
  let pos = 0;
  const arg = (info) => {
    if (info < 24) return BigInt(info);
    const n = {24: 1, 25: 2, 26: 4, 27: 8}[info];
    if (!n) throw new Error(`CBOR: unsupported additional info ${info} at ${pos - 1}`);
    if (pos + n > buf.length) throw new Error('CBOR: truncated');
    let v = 0n;
    for (let k = 0; k < n; k++) v = (v << 8n) | BigInt(buf[pos++]);
    return v;
  };
  const item = () => {
    if (pos >= buf.length) throw new Error('CBOR: truncated');
    const b = buf[pos++], major = b >> 5, info = b & 31;
    const n = arg(info);
    switch (major) {
      case 0: return D.i(n);
      case 1: return D.i(-n - 1n);
      case 2: {
        if (n > 64n) throw new Error('CBOR: byte string over 64 bytes');
        const end = pos + Number(n);
        if (end > buf.length) throw new Error('CBOR: truncated bytes');
        const h = buf.subarray(pos, end).toString('hex'); pos = end; return D.b(h);
      }
      case 4: return D.l(Array.from({length: Number(n)}, item));
      case 5: return D.m(Array.from({length: Number(n)}, () => [item(), item()]));
      case 6: {
        if (n < 121n || n > 127n) throw new Error(`CBOR: unsupported tag ${n}`);
        const fields = item();
        if (!('l' in fields)) throw new Error('CBOR: constructor fields must be an array');
        return D.c(Number(n) - 121, fields.l);
      }
      default: throw new Error(`CBOR: unsupported major type ${major}`);
    }
  };
  const d = item();
  if (pos !== buf.length) throw new Error('CBOR: trailing bytes');
  return d;
}

/** Shared-ABI JSON form of Data ({constructor,fields}|{int}|{bytes}|{list}|{map}). */
export function toJsonData(d) {
  if ('i' in d) return {int: d.i.toString()};
  if ('b' in d) return {bytes: d.b};
  if ('c' in d) return {constructor: d.c, fields: d.f.map(toJsonData)};
  if ('l' in d) return {list: d.l.map(toJsonData)};
  if ('m' in d) return {map: d.m.map(([k, v]) => ({k: toJsonData(k), v: toJsonData(v)}))};
  throw new Error('bad data');
}

const keyCred = (h) => D.c(0, [D.b(h)]);
const scriptCred = (h) => D.c(1, [D.b(h)]);
export const enterprise = (cred) => D.c(0, [cred, NONE]);
export const keyAddress = (h) => enterprise(keyCred(h));
export const scriptAddress = (h) => enterprise(scriptCred(h));
/** Value map; `tokens` is a list of [policy, nameHex, qty]. */
export function value(lovelace, tokens = []) {
  const pol = new Map();
  for (const [p, n, q] of tokens) { if (!pol.has(p)) pol.set(p, []); pol.get(p).push([D.b(n), D.i(q)]); }
  return D.m([[D.b(''), D.m([[D.b(''), D.i(lovelace)]])], ...[...pol.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([p, kv]) => [D.b(p), D.m(kv)])]);
}
export function mintValue(tokens) {
  return D.m(tokens.map(([p, n, q]) => [D.b(p), D.m([[D.b(n), D.i(q)]])]));
}
export const outRef = (tx, ix) => D.c(0, [D.b(tx), D.i(ix)]);
export const NO_DATUM = D.c(0);
export const inline = (d) => D.c(2, [d]);
export const output = (address, val, datum = NO_DATUM) => D.c(0, [address, val, datum, NONE]);
export const input = (ref, out) => D.c(0, [ref, out]);
const bound = (t, incl) => D.c(0, [t, incl ? TRUE : D.c(0)]);
export const finiteRange = (lo, hi) => D.c(0, [bound(D.c(1, [D.i(lo)]), true), bound(D.c(1, [D.i(hi)]), true)]);
export const OPEN_RANGE = D.c(0, [bound(D.c(0), true), bound(D.c(2), true)]);

/** V1 account datum (constructor 0, fields in 04 order). */
export function datum({seq = 0n, reserve, ceiling = null, spent = 0n, enabled = 0n, delegate = null, cap = 0n, merchant = null, expiryMs = 0n}) {
  return D.c(0, [D.i(1), D.i(seq), D.i(reserve), ceiling === null ? NONE : some(D.i(ceiling)), D.i(spent), D.i(enabled),
    delegate === null ? NONE : some(D.b(delegate)), D.i(cap), merchant === null ? NONE : some(merchant), D.i(expiryMs)]);
}

/** Plutus V3 TxInfo (16 fields, stdlib Transaction order). */
export function txInfo({inputs, outputs, mint = [], signatories, redeemers = [], range = OPEN_RANGE, id = '99'.repeat(32), fee = 200000}) {
  return D.c(0, [D.l(inputs), D.l([]), D.l(outputs), D.i(fee), mintValue(mint), D.l([]), D.m([]), range,
    D.l(signatories.map(D.b)), D.m(redeemers), D.m([]), D.b(id), D.m([]), D.l([]), NONE, NONE]);
}
export const mintingCtx = (tx, redeemer, policy) => D.c(0, [tx, redeemer, D.c(0, [D.b(policy)])]);
export const spendingCtx = (tx, redeemer, ref, dat) => D.c(0, [tx, redeemer, D.c(1, [ref, dat])]);

/** Evaluate the applied compiled script against one ScriptContext. */
export function evalScript(compiledHex, ctx) {
  const dir = mkdtempSync(join(tmpdir(), 'wp-e01-eval-'));
  try {
    const f = join(dir, 'script.hex');
    writeFileSync(f, compiledHex);
    const r = run('aiken', ['uplc', 'eval', '--cbor', f, `(con data (${toUplc(ctx)}))`], dir, {allowFail: true});
    const out = r.stdout.trim();
    let ok = false;
    try { ok = r.status === 0 && /\(con unit \(\)\)/.test(JSON.parse(out).result); } catch { ok = false; }
    // A refusal must be a genuine script evaluation failure ("Error" banner
    // from the CEK machine), never a parse/decode/harness error.
    const evaluated = r.status !== 0 && /^\s*Error\s*\n-{3,}/.test(r.stderr);
    if (!ok && !evaluated) throw new Error(`HARNESS: uplc eval did not evaluate the script (exit ${r.status}): ${(out + r.stderr).slice(0, 400)}`);
    return {ok, status: r.status, out: (out + r.stderr).slice(0, 600)};
  } finally { rmSync(dir, {recursive: true, force: true}); }
}

// ---------------------------------------------- G1 artifacts (E01-T03)
//
// The G1 handoff is three registered files, all derived here from a fresh
// `aiken build` and the shared ABI fixture; nothing is hand-edited:
//   blueprint/warppact-v1.json    CIP-57 blueprint, byte-identical to aiken build
//   blueprint/warppact-v1.sha256  sha256sum line over those exact bytes
//   blueprint/vectors-v1.json     hashes, parameter application, golden codec vectors
// Publish:  node verification/E01/aiken.mjs publish   (E01 only)
// Verify:   node --test verification/E01/E01-T03.test.mjs

export const G1_FILES = {
  blueprint: 'blueprint/warppact-v1.json',
  sha256: 'blueprint/warppact-v1.sha256',
  vectors: 'blueprint/vectors-v1.json',
};
export const ABI_PATH = 'shared/v1/fixtures/abi-v1.json';
export const ACCOUNT_VALIDATOR = 'account.account';
export const MARKER_NAME = '5750';
export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** Build the blueprint in a fresh copy of on-chain (no shared build state but the fetched packages). */
export function cleanBuild() {
  const dir = mkdtempSync(join(tmpdir(), 'wp-e01-clean-'));
  try {
    cpSync(ON_CHAIN, join(dir, 'on-chain'), {recursive: true,
      filter: (p) => !p.endsWith('plutus.json') && !p.endsWith('aiken-compile.lock')});
    const out = join(dir, 'plutus.json');
    run('aiken', ['build', '--out', out], join(dir, 'on-chain'));
    return readFileSync(out, 'utf8');
  } finally { rmSync(dir, {recursive: true, force: true}); }
}

const datumJson = (hex) => ({cbor: hex, data: toJsonData(fromCbor(hex))});

/** Derive every G1 artifact from one blueprint text and the shared ABI fixture. */
export function g1Artifacts(blueprintText = cleanBuild()) {
  const bp = JSON.parse(blueprintText);
  const abiText = readFileSync(join(ROOT, ABI_PATH), 'utf8');
  const abi = JSON.parse(abiText);
  const purposes = ['mint', 'spend', 'else'];
  const own = purposes.map((p) => bp.validators.find((v) => v.title === `${ACCOUNT_VALIDATOR}.${p}`));
  if (own.some((v) => !v)) throw new Error('account validator missing from blueprint');
  if (new Set(own.map((v) => v.compiledCode)).size !== 1) throw new Error('account handlers must share one script');
  const code = own[0].compiledCode;
  if (plutusV3Hash(code) !== own[0].hash) throw new Error('unapplied hash rule mismatch');
  const instance = (name, owner, seedTx, seedIx, withCode) => {
    const params = [bytesParam(owner), outRefParam(seedTx, seedIx)];
    const applied = applyParams(blueprintText, 'account', 'account', params).validators
      .find((v) => v.title === `${ACCOUNT_VALIDATOR}.mint`);
    if (plutusV3Hash(applied.compiledCode) !== applied.hash) throw new Error('applied hash rule mismatch');
    return {
      name, ownerKeyHash: owner, seedRef: `${seedTx}#${seedIx}`, parametersCbor: params,
      scriptHash: applied.hash, markerPolicyId: applied.hash, markerAssetNameHex: MARKER_NAME,
      accountId: `preprod:${applied.hash}.${MARKER_NAME}`, testnetEnterpriseAddressHex: `70${applied.hash}`,
      appliedCompiledCodeSha256: sha256(Buffer.from(applied.compiledCode, 'hex')),
      appliedSizeBytes: applied.compiledCode.length / 2,
      ...(withCode ? {appliedCompiledCode: applied.compiledCode} : {}),
    };
  };
  const tagged = (obj, tags) => Object.fromEntries(Object.entries(obj).map(([k, hex]) => [k, {tag: tags[k], ...datumJson(hex)}]));
  const vectors = {
    schemaVersion: '1.0.0',
    artifact: 'warppact-v1',
    gate: 'G1',
    producer: 'E01-T03',
    blueprint: {
      path: G1_FILES.blueprint, sha256: sha256(blueprintText), preambleVersion: bp.preamble.version,
      plutusVersion: bp.preamble.plutusVersion, compiler: `${bp.preamble.compiler.name} ${bp.preamble.compiler.version}`,
      validator: ACCOUNT_VALIDATOR, purposes, note: 'Also contains the unmodified scaffold giftcard example validators.',
    },
    dependencies: [
      {name: 'aiken-lang/stdlib', version: 'v4.0.0'},
      {name: 'input-output-hk/contracts-library-aiken', version: 'v0.2.0'},
    ],
    scriptHashRule: 'blake2b-224 over byte 0x03 (Plutus V3) followed by the compiledCode bytes as they appear in the blueprint',
    unapplied: {scriptHash: own[0].hash, compiledCodeSha256: sha256(Buffer.from(code, 'hex')), sizeBytes: code.length / 2},
    parameters: {
      order: abi.parameterOrder,
      encoding: 'Definite-length Plutus Data CBOR; ownerKeyHash as 28-byte bytes, seedRef as Constr 0 [bytes32 txId, int index]',
      application: 'aiken blueprint apply, one parameter per step, in order; both applied before deriving the script hash',
    },
    instances: [
      instance('abi-fixture', '11'.repeat(28), '44'.repeat(32), 0, true),
      instance('second-owner', '66'.repeat(28), '44'.repeat(32), 1, false),
    ],
    abi: {source: ABI_PATH, sha256: sha256(abiText), schemaVersion: abi.schemaVersion, encoding: abi.encoding},
    vectors: {
      datum: {datumOrder: abi.datumOrder, initial: datumJson(abi.initialDatum), active: datumJson(abi.activeDatum)},
      spend: tagged(abi.actions, {Fund: 0, Set: 1, Pay: 2, Revoke: 3, Withdraw: 4, Close: 5}),
      mint: tagged(abi.mint, {Create: 0, Destroy: 1}),
    },
  };
  return {
    blueprint: blueprintText,
    sha256: `${sha256(blueprintText)}  warppact-v1.json\n`,
    vectors: `${JSON.stringify(vectors, null, 2)}\n`,
    parsed: vectors,
  };
}

/** Write the G1 files (E01 publisher only). */
export function publishG1() {
  const a = g1Artifacts();
  writeFileSync(join(ROOT, G1_FILES.blueprint), a.blueprint);
  writeFileSync(join(ROOT, G1_FILES.sha256), a.sha256);
  writeFileSync(join(ROOT, G1_FILES.vectors), a.vectors);
  return a;
}

const isMain = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  if (process.argv[2] !== 'publish') { console.error('usage: node verification/E01/aiken.mjs publish'); process.exit(2); }
  const a = publishG1();
  console.log(`published ${G1_FILES.blueprint} sha256 ${a.parsed.blueprint.sha256}`);
  console.log(`unapplied ${a.parsed.unapplied.scriptHash}; instances ${a.parsed.instances.map((i) => `${i.name}=${i.scriptHash}`).join(', ')}`);
}
