// E01-T01 • Mint and burn composition (P0-01 library_origin, WP-09 distinct_instances).
// Environment: local Aiken toolchain only (no devnet, no network transaction).
// Runs the team Aiken suite, the pinned upstream ContractsLibrary suite and the
// compiled blueprint parameter application; asserts actual results.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  AIKEN_VERSION, ON_CHAIN, ROOT, aikenCheck, aikenVersion, applyParams, buildBlueprint,
  bytesParam, fixtureGuard, outRefParam, printCases, run, strippedBlueprint, testsOf, upstreamCheck,
} from './aiken.mjs';

const read = (p) => readFileSync(join(ROOT, p), 'utf8');
console.log(`E01-T01 environment: node ${process.version}, ${aikenVersion()}, ${process.platform}-${process.arch}`);

const team = aikenCheck(ON_CHAIN);
const teamCases = testsOf(team);
printCases('aiken check (on-chain)', teamCases);
const blueprint = buildBlueprint();

const REQUIRED = {
  library_origin: [
    'create_ok', 'create_zero_principal_ok', 'create_requires_owner_signature', 'create_rejects_foreign_signer_only',
    'create_requires_seed', 'create_rejects_quantity_two', 'create_rejects_wrong_name', 'create_rejects_second_name',
    'create_rejects_other_policy_mint', 'create_rejects_burn', 'create_rejects_staked_address',
    'create_rejects_marker_to_key_address', 'create_rejects_two_account_outputs', 'create_rejects_nonzero_seq',
    'create_rejects_preset_spent', 'create_rejects_preset_grant', 'create_rejects_wrong_version',
    'create_rejects_reserve_above_value', 'create_rejects_negative_reserve', 'create_rejects_datum_hash',
    'create_rejects_missing_datum', 'create_rejects_malformed_datum', 'create_rejects_reference_script',
    'create_rejects_extra_token', 'destroy_ok', 'close_ok', 'destroy_requires_close_action', 'destroy_requires_owner',
    'destroy_rejects_double_burn', 'destroy_rejects_extra_mint', 'destroy_rejects_successor',
    'destroy_requires_account_input', 'close_requires_burn', 'close_requires_owner', 'close_requires_full_payout',
    'close_rejects_payout_to_other_key', 'close_rejects_payout_with_datum', 'close_rejects_other_script_input',
    'close_rejects_witness_datum_mismatch', 'close_rejects_missing_datum', 'handler_create',
    'handler_create_other_seed_instance', 'handler_destroy', 'handler_close', 'handler_close_other_owner_instance',
    'handler_rejects_withdraw_purpose', 'handler_rejects_publish_purpose',
  ],
  distinct_instances: [
    'seed_bound', 'owner_bound', 'create_other_instance_address', 'mixed_marker_input',
    'two_accounts_in_close', 'burn_other_marker', 'independent_creates',
  ],
};

function assertNamed(prefix) {
  const ids = [];
  for (const suffix of REQUIRED[prefix]) {
    const title = `${prefix}_${suffix}`;
    const hit = teamCases.filter((c) => c.title === title);
    assert.equal(hit.length, 1, `missing or duplicate team case ${title}`);
    assert.equal(hit[0].status, 'pass', `${title} did not pass: ${hit[0].traces.join(' / ')}`);
    ids.push(`${hit[0].module}.${title}`);
  }
  console.log(`${prefix}: ${ids.length} team cases passed`);
  return ids;
}

test('library_origin', async (t) => {
  await t.test('event root is the recorded cardano-init scaffold commit', () => {
    const registry = JSON.parse(read('tools/ownership/registry.json'));
    const roots = run('git', ['rev-list', '--max-parents=0', 'HEAD'], ROOT).stdout.trim().split('\n');
    assert.deepEqual(roots, [registry.scaffoldSha]);
    const subject = run('git', ['log', '-1', '--format=%s', registry.scaffoldSha], ROOT).stdout.trim();
    assert.equal(subject, 'chore: scaffold project with cardano-init');
  });

  await t.test('toolchain and ContractsLibrary pins', () => {
    assert.match(aikenVersion(), new RegExp(`^aiken v${AIKEN_VERSION.replaceAll('.', '\\.')}\\+`));
    const toml = read('on-chain/aiken.toml');
    const lock = read('on-chain/aiken.lock');
    assert.match(toml, /compiler = "v1\.1\.24"/);
    assert.match(toml, /plutus = "v3"/);
    for (const text of [toml, lock]) {
      assert.match(text, /name = "input-output-hk\/contracts-library-aiken"\nversion = "v0\.2\.0"/);
      assert.match(text, /name = "aiken-lang\/stdlib"\nversion = "v4\.0\.0"/);
    }
  });

  await t.test('deployed predicates call the library and keep upstream notices', () => {
    const identity = read('on-chain/lib/warppact/identity.ak');
    for (const site of ['vault_nft.validate(', 'vault_nft.nft_of(', 'wallet_mint.validate_burn(', 'VaultNftParams { authority: VerificationKey(owner) }']) {
      assert.ok(identity.includes(site), `identity.ak lacks library call site ${site}`);
    }
    const account = read('on-chain/validators/account.ak');
    assert.match(account, /validator account\(owner: VerificationKeyHash, seed: OutputReference\)/);
    assert.match(account, /Create -> identity\.validate_create\(owner, seed, own_policy, tx\)/);
    assert.match(account, /Destroy -> identity\.validate_destroy\(owner, own_policy, tx\)/);
    fixtureGuard();
    const notices = read('on-chain/THIRD-PARTY-NOTICES.md');
    assert.match(notices, /contracts-library-aiken/);
    assert.match(notices, /14845802e638f57c1a241a667fcc3fda1ba042fe/);
    assert.match(notices, /Apache-2\.0/);
    const license = read('on-chain/build/packages/input-output-hk-contracts-library-aiken/LICENSE');
    assert.match(license, /Apache License\s+Version 2\.0/);
  });

  await t.test('compiled blueprint: one V3 multi-purpose account, parameters (owner, seed), scaffold example kept', () => {
    const bp = blueprint.json;
    assert.equal(bp.preamble.plutusVersion, 'v3');
    const acct = bp.validators.filter((v) => v.title.startsWith('account.account.'));
    assert.deepEqual(acct.map((v) => v.title).sort(), ['account.account.else', 'account.account.mint', 'account.account.spend']);
    assert.equal(new Set(acct.map((v) => v.hash)).size, 1);
    assert.equal(new Set(acct.map((v) => v.compiledCode)).size, 1);
    for (const v of acct) {
      assert.deepEqual(v.parameters.map((p) => [p.title, p.schema.$ref]), [
        ['owner', '#/definitions/aiken~1crypto~1VerificationKeyHash'],
        ['seed', '#/definitions/cardano~1transaction~1OutputReference'],
      ]);
    }
    for (const title of ['giftcard.gift_card.mint', 'giftcard.redeem.spend']) {
      assert.ok(bp.validators.some((v) => v.title === title), `scaffold example ${title} missing`);
    }
    console.log(`account unapplied hash ${acct[0].hash}, compiledCode ${acct[0].compiledCode.length / 2} bytes`);
  });

  await t.test('test-only fixtures do not reach the compiled account script', () => {
    const full = blueprint.json.validators.filter((v) => v.title.startsWith('account.account.'));
    const stripped = strippedBlueprint().validators.filter((v) => v.title.startsWith('account.account.'));
    assert.deepEqual(stripped.map((v) => v.title), full.map((v) => v.title));
    stripped.forEach((v, i) => {
      assert.equal(v.hash, full[i].hash, `${v.title} hash changes without fixtures`);
      assert.equal(v.compiledCode, full[i].compiledCode, `${v.title} code changes without fixtures`);
    });
    console.log(`fixture isolation: account hash ${full[0].hash} identical with testkit, *.test.ak and direct tests removed`);
  });

  await t.test('team Aiken suite passes, scaffold example tests preserved', () => {
    assert.equal(team.exitCode, 0);
    assert.equal(team.summary.failed, 0);
    assert.equal(team.summary.passed, team.summary.total);
    const scaffold = teamCases.filter((c) => c.module === 'giftcard');
    assert.equal(scaffold.length, 7);
    assert.ok(scaffold.every((c) => c.status === 'pass'));
    assertNamed('library_origin');
  });

  await t.test('pinned upstream ContractsLibrary cases execute and pass', () => {
    const {toml, report} = upstreamCheck();
    assert.match(toml, /name = "input-output-hk\/contracts-library-aiken"\nversion = "0\.2\.0"/);
    assert.equal(report.exitCode, 0);
    assert.equal(report.summary.failed, 0);
    const cases = testsOf(report);
    const want = {
      'contracts_library/event_triggered/vault_nft.test': ['mint_ok', 'rejects_without_authority', 'rejects_wrong_quantity', 'rejects_two_names', 'rejects_burn'],
      'contracts_library/smart_wallet/mint.test': ['burn_ok', 'rejects_burn_wrong_quantity', 'rejects_burn_wrong_direction'],
    };
    const ran = [];
    for (const [module, titles] of Object.entries(want)) {
      for (const title of titles) {
        const hit = cases.find((c) => c.module === module && c.title === title);
        assert.ok(hit, `upstream case ${module}.${title} not found`);
        assert.equal(hit.status, 'pass');
        ran.push(hit);
      }
    }
    printCases(`upstream contracts-library-aiken 0.2.0 (suite total ${report.summary.total}, passed ${report.summary.passed})`, ran);
  });
});

test('distinct_instances', async (t) => {
  await t.test('team isolation cases pass', () => {
    assertNamed('distinct_instances');
  });

  await t.test('applied parameters give distinct, deterministic account identities', () => {
    const SEED_TX = '44'.repeat(32);
    const inst = {
      ownerA_seed0: [bytesParam('11'.repeat(28)), outRefParam(SEED_TX, 0)],
      ownerA_seed1: [bytesParam('11'.repeat(28)), outRefParam(SEED_TX, 1)],
      ownerB_seed0: [bytesParam('66'.repeat(28)), outRefParam(SEED_TX, 0)],
    };
    const hashOf = (params) => {
      const applied = applyParams(blueprint.text, 'account', 'account', params);
      const vs = applied.validators.filter((v) => v.title.startsWith('account.account.'));
      assert.equal(new Set(vs.map((v) => v.hash)).size, 1, 'mint and spend must share the applied hash');
      assert.ok(vs.every((v) => !v.parameters || v.parameters.length === 0), 'all parameters applied');
      return vs[0].hash;
    };
    const hashes = Object.fromEntries(Object.entries(inst).map(([k, p]) => [k, hashOf(p)]));
    const unapplied = blueprint.json.validators.find((v) => v.title === 'account.account.mint').hash;
    console.log('applied account hashes', hashes);
    assert.equal(new Set([...Object.values(hashes), unapplied]).size, 4, 'seed and owner each change identity');
    assert.equal(hashOf(inst.ownerA_seed0), hashes.ownerA_seed0, 'parameter application is deterministic');
    for (const h of Object.values(hashes)) assert.match(h, /^[0-9a-f]{56}$/);
  });
});
