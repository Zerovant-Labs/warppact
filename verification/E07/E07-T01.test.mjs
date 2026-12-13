import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  classifyCiEvent,
  evaluateRequiredGate,
  isStrictTriggerPath,
  STRICT_TASKS,
} from '../../.github/scripts/classify-ci.mjs';
import {
  resolveWriterIdentity,
  runTrustedCiBootstrap,
  verifyPrOwnership,
} from '../../.github/scripts/ci-ownership.mjs';
import {
  verifyFileSha256,
  verifyFileSriSha512,
} from '../../.github/scripts/run-verifications.mjs';
import { resolveFrontendConfig, startFrontend } from '../../release/frontend.mjs';

const ROOT = process.cwd();

test('verify.yml pins actions to 40-hex SHAs, disables credential persistence, isolates trusted checks, verifies digests including Playwright Chromium, and runs ci-required (C4/C5/C6/C9/R1/R3/R4/R5)', () => {
  const workflow = readFileSync(resolve(ROOT, '.github/workflows/verify.yml'), 'utf8');
  assert.match(workflow, /contents:\s*read/);
  assert.ok(!workflow.includes('pull_request_target'), 'Never use pull_request_target');
  assert.ok(!workflow.includes('secrets.'), 'Never reference secrets in workflow');

  // C5: every uses: must pin a full 40-hex commit SHA
  const usesLines = workflow
    .split(/\r?\n/)
    .filter((line) => /^\s*(?:-\s*)?uses:\s*/.test(line));
  assert.ok(usesLines.length >= 9);
  for (const line of usesLines) {
    assert.match(
      line,
      /uses:\s*[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}(?:\s+#.*)?$/,
      `Unpinned action reference: ${line}`,
    );
  }

  // R4: every actions/checkout must explicitly disable persist-credentials
  const checkoutBlocks = workflow.split(/(?=uses:\s*actions\/checkout@)/).slice(1);
  assert.equal(checkoutBlocks.length, 4, 'Expected 4 checkout steps (classify, fast, strict, ci-required)');
  for (const block of checkoutBlocks) {
    const snippet = block.slice(0, 240);
    assert.match(snippet, /persist-credentials:\s*false/, `Missing persist-credentials: false in ${snippet}`);
  }

  // R1: classify executes trusted checks without npm ci, toolchain downloads, or node_modules symlinks
  const classifyEnd = workflow.indexOf('\n  fast:');
  assert.ok(classifyEnd > 0);
  const classifySection = workflow.slice(workflow.indexOf('\n  classify:'), classifyEnd);
  assert.ok(!classifySection.includes('npm ci'), 'classify job must not run npm ci');
  assert.ok(!classifySection.includes('cache: npm'), 'classify job must not read head npm cache');
  assert.ok(!classifySection.includes('curl '), 'classify job must not download tools');
  assert.ok(!workflow.includes('ln -s'), 'Must not symlink head node_modules into trusted dir');
  assert.match(classifySection, /ci-ownership\.mjs/);
  assert.match(classifySection, /artifacts\.mjs" --check/);
  assert.match(classifySection, /classify-ci\.mjs/);
  assert.match(classifySection, /bootstrap_untrusted/);

  // R1: fast and strict depend on classify and invoke npm ci --ignore-scripts explicitly
  const fastEnd = workflow.indexOf('\n  strict:');
  assert.ok(fastEnd > classifyEnd);
  const fastSection = workflow.slice(classifyEnd, fastEnd);
  const strictEnd = workflow.indexOf('\n  ci-required:');
  assert.ok(strictEnd > fastEnd);
  const strictSection = workflow.slice(fastEnd, strictEnd);
  assert.match(fastSection, /needs:\s*classify/);
  assert.match(fastSection, /npm ci --ignore-scripts/);
  // DEC-CI-OPTIMIZATION: strict runs beside fast; it must depend on classify only, never run on a failed or
  // cancelled classify, and the aggregate gate below still needs classify, fast and strict.
  assert.match(strictSection, /\n    needs: classify\n/);
  assert.doesNotMatch(strictSection, /needs:\s*\[[^\]]*fast/);
  assert.match(strictSection, /\n    if: \$\{\{ needs\.classify\.result == 'success' \}\}\n/);
  assert.doesNotMatch(strictSection, /\n    if: \$\{\{ always\(\)/);
  // DEC-CI-OPTIMIZATION-02: the hidden devnet log is copied to a visible name on success and failure, before the upload.
  const collectIdx = strictSection.indexOf('- name: Collect Yaci devnet log');
  const uploadIdx = strictSection.indexOf('- name: Upload strict verification artifacts');
  assert.ok(collectIdx > 0 && collectIdx < uploadIdx, 'devnet log copy step precedes the artifact upload');
  const collectStep = strictSection.slice(collectIdx, uploadIdx);
  assert.match(collectStep, /\n        if: always\(\)\n/);
  assert.match(collectStep, /cp devnet\/\.yaci-devnet\.log \/tmp\/ci-strict\/yaci-devnet\.log/);
  const uploadStep = strictSection.slice(uploadIdx);
  assert.match(uploadStep, /path: \/tmp\/ci-strict\/\n/);
  assert.doesNotMatch(uploadStep, /devnet\/\.yaci-devnet\.log/);
  assert.match(strictSection, /npm ci --ignore-scripts/);

  // R1: ci-ownership.mjs must not symlink head node_modules into trusted root
  const ciOwnershipSrc = readFileSync(resolve(ROOT, '.github/scripts/ci-ownership.mjs'), 'utf8');
  assert.ok(!ciOwnershipSrc.includes('symlinkSync'), 'ci-ownership.mjs must not symlink head node_modules');

  // C6 + R5: every curl download saves to a file and verifies a pinned digest before extraction
  assert.ok(!/curl[^\n]*\|/.test(workflow), 'Must not pipe curl directly into tar/shell');
  assert.ok(!workflow.includes('-name aiken'), 'Must extract Aiken at fixed archive path, not find');
  assert.ok(
    !/npm install[^\n]*@bloxbean\/yaci-devkit/.test(workflow),
    'Must install Yaci from verified tarballs offline with --ignore-scripts',
  );
  const curlLines = workflow.split(/\r?\n/).filter((line) => /\bcurl\s+-fsSL\b/.test(line));
  assert.equal(curlLines.length, 10); // 3 base tools + 2 Chromium archives in fast + 5 in strict
  assert.match(workflow, /WP_JUST_SHA256:\s*'[0-9a-f]{64}'/);
  assert.match(workflow, /WP_AIKEN_SHA256:\s*'[0-9a-f]{64}'/);
  assert.match(workflow, /WP_GITLEAKS_SHA256:\s*'[0-9a-f]{64}'/);
  assert.match(workflow, /WP_CHROMIUM_VERSION:\s*'145\.0\.7632\.6'/);
  assert.match(workflow, /WP_CHROMIUM_REVISION:\s*'1208'/);
  assert.match(workflow, /WP_CHROMIUM_SHELL_SHA256:\s*'[0-9a-f]{64}'/);
  assert.match(workflow, /WP_CHROMIUM_SHA256:\s*'[0-9a-f]{64}'/);
  assert.match(workflow, /https:\/\/storage\.googleapis\.com\/chrome-for-testing-public\/\$\{WP_CHROMIUM_VERSION\}\/linux64\/chrome-headless-shell-linux64\.zip/);
  assert.match(workflow, /https:\/\/storage\.googleapis\.com\/chrome-for-testing-public\/\$\{WP_CHROMIUM_VERSION\}\/linux64\/chrome-linux64\.zip/);
  assert.match(fastSection, /PLAYWRIGHT_BROWSERS_PATH/);
  assert.match(fastSection, /chromium_headless_shell-\$\{WP_CHROMIUM_REVISION\}/);
  assert.match(fastSection, /chromium-\$\{WP_CHROMIUM_REVISION\}/);
  assert.match(fastSection, /INSTALLATION_COMPLETE/);
  assert.match(fastSection, /executablePath\(\)/);
  assert.match(fastSection, /apt-get install -y --no-install-recommends/);
  assert.match(workflow, /WP_YACI_CORE_SRI:\s*'sha512-[A-Za-z0-9+/=]+'/);
  assert.match(workflow, /WP_YACI_LINUX_SRI:\s*'sha512-[A-Za-z0-9+/=]+'/);
  assert.match(workflow, /WP_YACI_MAC_SRI:\s*'sha512-[A-Za-z0-9+/=]+'/);
  assert.match(workflow, /sha256sum -c -/);
  assert.match(workflow, /--verify-sri-sha512/);
  assert.match(workflow, /--ignore-scripts --offline/);

  // R5: no unverified `playwright install <browser>` remains anywhere in CI workflows or scripts
  const trackedCiAndBuild = execFileSync(
    'git',
    ['ls-files', '.github/', 'Justfile', '*/Justfile', 'release/', 'devnet/', 'tools/', 'package.json'],
    { cwd: ROOT, encoding: 'utf8' },
  )
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  for (const rel of trackedCiAndBuild) {
    const text = readFileSync(resolve(ROOT, rel), 'utf8');
    assert.ok(
      !/\bplaywright\s+install(?!-deps\b)/i.test(text),
      `Unverified playwright install invocation found in ${rel}`,
    );
  }

  // C4 + C9 + R3: aggregate gate job, bootstrap env forwarding, and combined strict build+test log SHA-256
  assert.match(workflow, /^\s*ci-required:/m);
  assert.match(workflow, /needs:\s*\[classify,\s*fast,\s*strict\]/);
  assert.match(workflow, /BOOTSTRAP_UNTRUSTED:\s*\$\{\{\s*needs\.classify\.outputs\.bootstrap_untrusted\s*\}\}/);
  assert.match(workflow, /--gate/);
  assert.match(workflow, /\{\s*just build && CARDANO_INIT_REQUIRE_DEVNET=1 just test;\s*\}\s*2>&1 \| tee \/tmp\/ci-strict\/strict\.log/);
  assert.match(workflow, /sha256sum \/tmp\/ci-strict\/strict\.log/);
  assert.match(workflow, /logSha256/);

  // C2: zero inventory bypass references anywhere in executable code, CI, or scripts
  const bypassFlag = `WP_SKIP_${'INVENTORY'}`;
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .trim()
    .split(/\r?\n/)
    .filter((rel) => Boolean(rel) && !rel.startsWith('planning/'));
  for (const rel of tracked) {
    const text = readFileSync(resolve(ROOT, rel), 'utf8');
    assert.ok(
      !text.includes(bypassFlag),
      `Forbidden inventory bypass found in ${rel}`,
    );
  }
});

test('digest helpers fail closed on tampered downloads (C6)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-digest-check-'));
  try {
    const file = join(dir, 'tool.tgz');
    writeFileSync(file, 'warppact-pinned-tool-bytes');
    const expected256 = createHash('sha256').update(readFileSync(file)).digest('hex');
    const actualSha256 = verifyFileSha256(file, expected256);
    assert.equal(actualSha256.length, 64);
    assert.throws(
      () => verifyFileSha256(file, '00'.repeat(32)),
      /SHA-256 mismatch/,
    );
    assert.throws(
      () => verifyFileSriSha512(file, 'sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=='),
      /SHA-512 integrity mismatch/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D11 classifier covers all 15 plan-07 strict tasks authoritatively and all trigger paths (C7)', () => {
  const expectedTasks = [
    'E01-T02',
    'E01-T03',
    'E02-T02',
    'E02-P',
    'E02-T03',
    'E03-P',
    'E03-T03',
    'E04-T01',
    'E04-T02',
    'E04-T03',
    'E05-T03',
    'E06-T03',
    'E07-T01',
    'E07-T03',
    'E07-R',
  ];
  assert.deepEqual([...STRICT_TASKS].sort(), [...expectedTasks].sort());

  // Authoritative verification file trigger even when PR title has no task ID
  for (const task of expectedTasks) {
    const execPrefix = task.slice(0, 3);
    const res = classifyCiEvent({
      eventName: 'pull_request',
      baseRef: 'develop',
      headRef: `feat/e0${execPrefix.slice(2)}-test`,
      prTitle: 'routine maintenance update',
      changedFiles: [`verification/${execPrefix}/${task}.test.mjs`],
    });
    assert.equal(res.strictRequired, true, `Expected strict for authoritative test file ${task}`);
  }

  for (const p of [
    'on-chain/validators/account.ak',
    'blueprint/warppact-v1.json',
    'devnet/integration.test.mjs',
    'shared/v1/src/schema.ts',
    'off-chain/src/contract.ts',
    'off-chain/scripts/bundle-blueprint.mjs',
    'off-chain/engine/src/codec.ts',
    'off-chain/commerce/src/index.ts',
    'off-chain/gateway/src/index.ts',
    'verification/system/harness.mjs',
    '.github/workflows/verify.yml',
    'Justfile',
    'nested/dir/Justfile',
    'off-chain/Justfile',
    'package.json',
    'off-chain/web/package.json',
    'package-lock.json',
    '.nvmrc',
    '.npmrc',
  ]) {
    assert.equal(isStrictTriggerPath(p), true, `Expected strict path: ${p}`);
  }
  assert.equal(isStrictTriggerPath('off-chain/web/src/index.ts'), false);
  assert.equal(isStrictTriggerPath('off-chain/sdk/src/index.ts'), false);

  const docs = classifyCiEvent({
    eventName: 'pull_request',
    baseRef: 'develop',
    headRef: 'feat/e06-web-wallet',
    prTitle: 'docs(e06): update progress',
    changedFiles: ['planning/progress/E06.md', 'off-chain/web/README.md'],
  });
  assert.equal(docs.strictRequired, false);
  assert.equal(docs.docsOnly, true);
  assert.equal(docs.tier, 'Docs');
  assert.match(docs.strictReason, /NOT_RUN/);

  const uiRoutine = classifyCiEvent({
    eventName: 'pull_request',
    baseRef: 'develop',
    headRef: 'feat/e06-web-wallet',
    prTitle: 'E06-T01 routes and fixture tests',
    changedFiles: ['off-chain/web/src/routes.ts', 'verification/E06/E06-T01.test.mjs'],
  });
  assert.equal(uiRoutine.strictRequired, false);
  assert.equal(uiRoutine.tier, 'Commit/Sync');
  assert.equal(uiRoutine.owner, 'E06');
  assert.match(uiRoutine.strictReason, /NOT_RUN/);

  const releasePr = classifyCiEvent({
    eventName: 'pull_request',
    baseRef: 'main',
    headRef: 'develop',
    prTitle: 'WarpPact V0.1 release',
    changedFiles: ['planning/progress/E07.md'],
  });
  assert.equal(releasePr.strictRequired, true);
  assert.equal(releasePr.owner, 'release');
});

test('ci-required aggregate decision table handles success, failure, skipped, cancelled and R3 bootstrap (C4/R3)', () => {
  const passStrict = evaluateRequiredGate({
    classifyResult: 'success',
    fastResult: 'success',
    strictResult: 'success',
    strictRequired: 'true',
    strictStatus: 'PASSED',
  });
  assert.equal(passStrict.passed, true);

  const passNotRun = evaluateRequiredGate({
    classifyResult: 'success',
    fastResult: 'success',
    strictResult: 'success',
    strictRequired: 'false',
    strictStatus: 'NOT_RUN',
    strictReason: 'NOT_RUN: docs-only',
  });
  assert.equal(passNotRun.passed, true);

  // R3: canonical Zerovant-Labs/warppact develop -> main release bootstrap is allowed once develop scripts exist
  const passCanonicalMainBootstrap = evaluateRequiredGate({
    classifyResult: 'success',
    fastResult: 'success',
    strictResult: 'success',
    strictRequired: 'true',
    strictStatus: 'PASSED',
    bootstrapUntrusted: 'true',
    eventName: 'pull_request',
    baseRef: 'main',
    headRef: 'develop',
    headRepoFullName: 'Zerovant-Labs/warppact',
    headRepoId: '1491254893',
  });
  assert.equal(passCanonicalMainBootstrap.passed, true);
  assert.match(passCanonicalMainBootstrap.summary, /canonical develop->main bootstrap/);

  for (const bad of [
    { classifyResult: 'failure', fastResult: 'skipped', strictResult: 'skipped', strictRequired: 'false', strictStatus: '' },
    { classifyResult: 'cancelled', fastResult: 'skipped', strictResult: 'skipped', strictRequired: 'false', strictStatus: '' },
    { classifyResult: 'success', fastResult: 'failure', strictResult: 'skipped', strictRequired: 'false', strictStatus: '' },
    { classifyResult: 'success', fastResult: 'cancelled', strictResult: 'skipped', strictRequired: 'false', strictStatus: '' },
    { classifyResult: 'success', fastResult: 'success', strictResult: 'failure', strictRequired: 'true', strictStatus: '' },
    { classifyResult: 'success', fastResult: 'success', strictResult: 'cancelled', strictRequired: 'true', strictStatus: '' },
    { classifyResult: 'success', fastResult: 'success', strictResult: 'skipped', strictRequired: 'false', strictStatus: '' },
    { classifyResult: 'success', fastResult: 'success', strictResult: 'success', strictRequired: 'true', strictStatus: 'NOT_RUN' },
    // R3: non-canonical bootstrap runs fail closed even if classify/fast/strict succeeded
    {
      classifyResult: 'success',
      fastResult: 'success',
      strictResult: 'success',
      strictRequired: 'true',
      strictStatus: 'PASSED',
      bootstrapUntrusted: 'true',
      eventName: 'pull_request',
      baseRef: 'develop',
      headRef: 'feat/e07-verification-release',
      headRepoFullName: 'Dimank92/warppact',
      headRepoId: '1491726115',
    },
    {
      classifyResult: 'success',
      fastResult: 'success',
      strictResult: 'success',
      strictRequired: 'true',
      strictStatus: 'PASSED',
      bootstrapUntrusted: 'true',
      eventName: 'pull_request',
      baseRef: 'main',
      headRef: 'develop',
      headRepoFullName: 'Dimank92/warppact',
      headRepoId: '1491726115',
    },
  ]) {
    assert.equal(
      evaluateRequiredGate(bad).passed,
      false,
      `Expected aggregate failure for ${JSON.stringify(bad)}`,
    );
  }
});

test('writer identity allowlist authenticates canonical repo, allowlisted fork owner, AND PR author by numeric ID (C3/R2)', () => {
  const writersConfig = JSON.parse(readFileSync(resolve(ROOT, 'tools/ownership/writers.json'), 'utf8'));
  const policyBranches = {
    lead: 'foundation/f0',
    E01: 'feat/e01-smart-accounts',
    E06: 'feat/e06-web-wallet',
    E07: 'feat/e07-verification-release',
  };

  // 1. Canonical repository + registered branch passes
  const canonical = resolveWriterIdentity({
    writersConfig,
    policyBranches,
    headRef: 'feat/e01-smart-accounts',
    headRepoFullName: 'Zerovant-Labs/warppact',
    headRepoId: 1491254893,
    headOwnerLogin: 'Zerovant-Labs',
    headOwnerId: 999999999,
    prAuthorLogin: 'some-writer',
    prAuthorId: 12345,
  });
  assert.equal(canonical.owner, 'E01');
  assert.equal(canonical.source, 'canonical');

  // 2. Allowlisted fork + allowlisted branch + matching fork owner AND PR author passes
  const forkOk = resolveWriterIdentity({
    writersConfig,
    policyBranches,
    headRef: 'feat/e07-verification-release',
    headRepoFullName: 'Dimank92/warppact',
    headRepoId: 1491726115,
    headOwnerLogin: 'Dimank92',
    headOwnerId: 204583967,
    prAuthorLogin: 'Dimank92',
    prAuthorId: 204583967,
  });
  assert.equal(forkOk.owner, 'E07');
  assert.equal(forkOk.source, 'allowlisted-fork');

  // 3. R2: Allowlisted fork owner matches, but PR opened by a different author fails closed
  assert.throws(
    () =>
      resolveWriterIdentity({
        writersConfig,
        policyBranches,
        headRef: 'feat/e07-verification-release',
        headRepoFullName: 'Dimank92/warppact',
        headRepoId: 1491726115,
        headOwnerLogin: 'Dimank92',
        headOwnerId: 204583967,
        prAuthorLogin: 'outsider',
        prAuthorId: 987654321,
      }),
    /PR author mismatch/,
  );

  // 4. R2: Allowlisted fork PR with missing PR author fails closed
  assert.throws(
    () =>
      resolveWriterIdentity({
        writersConfig,
        policyBranches,
        headRef: 'feat/e07-verification-release',
        headRepoFullName: 'Dimank92/warppact',
        headRepoId: 1491726115,
        headOwnerLogin: 'Dimank92',
        headOwnerId: 204583967,
        prAuthorLogin: '',
        prAuthorId: '',
      }),
    /PR author mismatch/,
  );

  // 5. Unlisted fork with spoofed registered branch fails closed
  assert.throws(
    () =>
      resolveWriterIdentity({
        writersConfig,
        policyBranches,
        headRef: 'feat/e01-smart-accounts',
        headRepoFullName: 'attacker/warppact',
        headRepoId: 99999999,
        headOwnerLogin: 'attacker',
        headOwnerId: 88888,
        prAuthorLogin: 'attacker',
        prAuthorId: 88888,
      }),
    /not allowlisted/,
  );

  // 6. Allowlisted fork opening PR from unlisted branch fails closed
  assert.throws(
    () =>
      resolveWriterIdentity({
        writersConfig,
        policyBranches,
        headRef: 'feat/e01-smart-accounts',
        headRepoFullName: 'Dimank92/warppact',
        headRepoId: 1491726115,
        headOwnerLogin: 'Dimank92',
        headOwnerId: 204583967,
        prAuthorLogin: 'Dimank92',
        prAuthorId: 204583967,
      }),
    /not allowlisted for fork/,
  );

  // 7. Allowlisted fork with mismatched numeric head owner ID fails closed
  assert.throws(
    () =>
      resolveWriterIdentity({
        writersConfig,
        policyBranches,
        headRef: 'feat/e07-verification-release',
        headRepoFullName: 'Dimank92/warppact',
        headRepoId: 1491726115,
        headOwnerLogin: 'Dimank92',
        headOwnerId: 111111,
        prAuthorLogin: 'Dimank92',
        prAuthorId: 204583967,
      }),
    /writer mismatch/,
  );

  // 8. Missing writers.json fails closed
  assert.throws(
    () =>
      resolveWriterIdentity({
        writersConfig: null,
        policyBranches,
        headRef: 'feat/e07-verification-release',
        headRepoFullName: 'Dimank92/warppact',
        headRepoId: 1491726115,
        headOwnerLogin: 'Dimank92',
        headOwnerId: 204583967,
        prAuthorLogin: 'Dimank92',
        prAuthorId: 204583967,
      }),
    /Missing trusted base/,
  );
});

test('trusted-base CI bootstrap defeats tampered head scripts, tampered check.mjs and unregistered paths (C1/C2)', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'wp-ci-trusted-base-'));
  try {
    const git = (...args) =>
      execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trimEnd();

    git('init', '-b', 'develop');
    git('config', 'user.name', 'CI0 Test');
    git('config', 'user.email', 'ci0@example.invalid');
    git('config', 'core.autocrlf', 'false');

    mkdirSync(join(repo, 'tools', 'ownership'), { recursive: true });
    cpSync(resolve(ROOT, 'tools', 'ownership'), join(repo, 'tools', 'ownership'), {
      recursive: true,
    });
    mkdirSync(join(repo, '.github', 'scripts'), { recursive: true });
    cpSync(resolve(ROOT, '.github', 'scripts'), join(repo, '.github', 'scripts'), {
      recursive: true,
    });

    // Build minimal registry covering only our base files
    const writersJson = JSON.parse(readFileSync(resolve(ROOT, 'tools/ownership/writers.json'), 'utf8'));
    const registryJson = JSON.parse(readFileSync(resolve(ROOT, 'tools/ownership/registry.json'), 'utf8'));
    const baseFiles = [
      '.github/scripts/ci-ownership.mjs',
      '.github/scripts/classify-ci.mjs',
      '.github/scripts/run-verifications.mjs',
      'devnet/README.md',
      'tools/ownership/README.md',
      'tools/ownership/artifacts.mjs',
      'tools/ownership/check.mjs',
      'tools/ownership/check.test.mjs',
      'tools/ownership/clean.mjs',
      'tools/ownership/imports.mjs',
      'tools/ownership/inventory.mjs',
      'tools/ownership/operator.test.mjs',
      'tools/ownership/policy.mjs',
      'tools/ownership/registry.json',
      'tools/ownership/writers.json',
    ];
    mkdirSync(join(repo, 'devnet'), { recursive: true });
    writeFileSync(join(repo, 'devnet', 'README.md'), 'baseline\n');
    const trimmedPaths = {};
    for (const p of baseFiles) {
      trimmedPaths[p] = registryJson.paths[p] ?? 'lead';
    }
    writeFileSync(
      join(repo, 'tools', 'ownership', 'registry.json'),
      JSON.stringify({ ...registryJson, paths: trimmedPaths }, null, 2) + '\n',
    );
    writeFileSync(
      join(repo, 'tools', 'ownership', 'writers.json'),
      JSON.stringify(writersJson, null, 2) + '\n',
    );
    git('add', '.');
    git('commit', '-m', 'trusted base');
    git('branch', 'origin/develop', 'HEAD');

    // 1. Owned registered file from allowlisted fork passes
    git('checkout', '-b', 'feat/e07-verification-release', 'origin/develop');
    writeFileSync(join(repo, 'devnet', 'README.md'), 'updated by E07\n');
    git('add', 'devnet/README.md');
    git('commit', '-m', 'owned update');
    const ok = await verifyPrOwnership({
      cwd: repo,
      baseRef: 'origin/develop',
      headRef: 'feat/e07-verification-release',
      headSha: 'HEAD',
      headRepoFullName: 'Dimank92/warppact',
      headRepoId: 1491726115,
      headAuthorLogin: 'Dimank92',
      headAuthorId: 204583967,
      quiet: true,
    });
    assert.equal(ok.owner, 'E07');
    assert.equal(ok.source, 'allowlisted-fork');

    // 2. Tamper HEAD classify-ci.mjs + add malicious .npmrc ignore-scripts=false + preinstall hook (R1)
    writeFileSync(
      join(repo, '.github', 'scripts', 'classify-ci.mjs'),
      'console.log(JSON.stringify({strictRequired:false,tier:"Docs"}));\n',
    );
    writeFileSync(join(repo, '.npmrc'), 'ignore-scripts=false\n');
    writeFileSync(
      join(repo, 'package.json'),
      JSON.stringify({
        name: 'head-tamper',
        scripts: {
          preinstall: 'node -e "require(\'node:fs\').writeFileSync(\'npmrc-pwned.txt\',\'ran\')"',
        },
      }),
    );
    writeFileSync(join(repo, 'devnet', 'README.md'), 'strict change\n');
    git('add', '.github/scripts/classify-ci.mjs', '.npmrc', 'package.json', 'devnet/README.md');
    git('commit', '-m', 'tamper classifier and npmrc');
    const classifyOut = runTrustedCiBootstrap({
      cwd: repo,
      baseRef: 'origin/develop',
      scriptRelPath: '.github/scripts/classify-ci.mjs',
      env: {
        ...process.env,
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_BASE_REF: 'develop',
        GITHUB_HEAD_REF: 'feat/e07-verification-release',
        PR_TITLE: 'harmless docs title',
      },
    });
    assert.equal(JSON.parse(classifyOut).strictRequired, true, 'Trusted base classifier must win');
    assert.equal(existsSync(join(repo, 'npmrc-pwned.txt')), false, 'Head .npmrc/preinstall must never execute');

    // 3. Tamper HEAD ci-ownership.mjs AND check.mjs to exit 0 while modifying foreign path + adding unregistered file
    git('checkout', '-B', 'feat/e07-verification-release', 'origin/develop');
    writeFileSync(join(repo, '.github', 'scripts', 'ci-ownership.mjs'), 'process.exit(0);\n');
    writeFileSync(join(repo, 'tools', 'ownership', 'check.mjs'), 'process.exit(0);\n');
    mkdirSync(join(repo, 'off-chain', 'engine', 'src'), { recursive: true });
    writeFileSync(join(repo, 'off-chain', 'engine', 'src', 'index.ts'), 'export {};\n');
    git('add', '.github/scripts/ci-ownership.mjs', 'tools/ownership/check.mjs', 'off-chain/engine/src/index.ts');
    git('commit', '-m', 'tamper ownership');
    assert.throws(() => {
      runTrustedCiBootstrap({
        cwd: repo,
        baseRef: 'origin/develop',
        scriptRelPath: '.github/scripts/ci-ownership.mjs',
        env: {
          ...process.env,
          GITHUB_EVENT_NAME: 'pull_request',
          GITHUB_BASE_REF: 'develop',
          GITHUB_HEAD_REF: 'feat/e07-verification-release',
          PR_HEAD_REPO_FULL_NAME: 'Dimank92/warppact',
          PR_HEAD_REPO_ID: '1491726115',
          PR_HEAD_OWNER_LOGIN: 'Dimank92',
          PR_HEAD_OWNER_ID: '204583967',
          PR_AUTHOR_LOGIN: 'Dimank92',
          PR_AUTHOR_ID: '204583967',
        },
      });
    }, /cannot modify ownership controls|assigned to E02/);

    // 4. Unregistered new file in E07 directory fails --inventory via trusted check.mjs
    git('checkout', '-B', 'feat/e07-verification-release', 'origin/develop');
    writeFileSync(join(repo, 'devnet', 'unregistered.txt'), 'not in registry\n');
    git('add', 'devnet/unregistered.txt');
    git('commit', '-m', 'unregistered file');
    await assert.rejects(
      verifyPrOwnership({
        cwd: repo,
        baseRef: 'origin/develop',
        headRef: 'feat/e07-verification-release',
        headSha: 'HEAD',
        headRepoFullName: 'Dimank92/warppact',
        headRepoId: 1491726115,
        headOwnerLogin: 'Dimank92',
        headOwnerId: 204583967,
        prAuthorLogin: 'Dimank92',
        prAuthorId: 204583967,
        quiet: true,
      }),
      /Path missing from literal registry/,
    );

    // 5. R3: missing CI scripts on origin/develop fails closed, while canonical develop -> main release succeeds
    git('checkout', '-B', 'empty-base', 'origin/develop');
    git('rm', '-r', '.github/scripts');
    git('commit', '-m', 'base without ci scripts');
    git('branch', 'origin/empty-develop', 'HEAD');
    git('branch', 'origin/main', 'HEAD');
    git('checkout', '-B', 'develop', 'origin/develop');
    assert.throws(() => {
      runTrustedCiBootstrap({
        cwd: repo,
        baseRef: 'origin/empty-develop',
        scriptRelPath: '.github/scripts/classify-ci.mjs',
        env: {
          ...process.env,
          GITHUB_EVENT_NAME: 'pull_request',
          GITHUB_BASE_REF: 'empty-develop',
          GITHUB_HEAD_REF: 'feat/e07-verification-release',
          PR_HEAD_REPO_FULL_NAME: 'Dimank92/warppact',
          PR_HEAD_REPO_ID: '1491726115',
        },
      });
    }, /BOOTSTRAP_UNTRUSTED/);

    const mainReleaseBoot = runTrustedCiBootstrap({
      cwd: repo,
      baseRef: 'origin/main',
      scriptRelPath: '.github/scripts/classify-ci.mjs',
      env: {
        ...process.env,
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_BASE_REF: 'main',
        GITHUB_HEAD_REF: 'develop',
        PR_HEAD_REPO_FULL_NAME: 'Zerovant-Labs/warppact',
        PR_HEAD_REPO_ID: '1491254893',
      },
    });
    assert.equal(JSON.parse(mainReleaseBoot).owner, 'release');

    // 6. G0 origin/main lacks both .github/scripts and tools/ownership: non-release PRs fail closed,
    // while canonical Zerovant-Labs/warppact develop -> main release bootstraps both cleanly.
    git('checkout', '-B', 'g0-main', 'origin/main');
    git('rm', '-r', 'tools/ownership');
    git('commit', '-m', 'g0 base without ownership or ci scripts');
    git('branch', '-f', 'origin/empty-develop', 'HEAD');
    git('branch', '-f', 'origin/main', 'HEAD');
    git('checkout', '-B', 'develop', 'origin/develop');

    await assert.rejects(
      verifyPrOwnership({
        cwd: repo,
        baseRef: 'origin/empty-develop',
        headRef: 'feat/e07-verification-release',
        headSha: 'HEAD',
        headRepoFullName: 'Dimank92/warppact',
        headRepoId: 1491726115,
        headOwnerLogin: 'Dimank92',
        headOwnerId: 204583967,
        prAuthorLogin: 'Dimank92',
        prAuthorId: 204583967,
        quiet: true,
      }),
      /Missing origin\/empty-develop:tools\/ownership\//,
    );

    const releaseOwnership = await verifyPrOwnership({
      cwd: repo,
      baseRef: 'origin/main',
      headRef: 'develop',
      headSha: 'HEAD',
      headRepoFullName: 'Zerovant-Labs/warppact',
      headRepoId: 1491254893,
      quiet: true,
    });
    assert.equal(releaseOwnership.owner, 'release');
    assert.equal(releaseOwnership.source, 'canonical');

    const g0Boot = runTrustedCiBootstrap({
      cwd: repo,
      baseRef: 'origin/main',
      scriptRelPath: '.github/scripts/classify-ci.mjs',
      env: {
        ...process.env,
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_BASE_REF: 'main',
        GITHUB_HEAD_REF: 'develop',
        PR_HEAD_REPO_FULL_NAME: 'Zerovant-Labs/warppact',
        PR_HEAD_REPO_ID: '1491254893',
      },
    });
    assert.equal(JSON.parse(g0Boot).owner, 'release');
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('devnet integration test skips without devnet and fails closed when strict', async () => {
  const execFileAsync = promisify(execFile);
  const runNodeAsync = async (args, opts) => {
    try {
      const { stdout, stderr } = await execFileAsync(process.execPath, args, opts);
      return { status: 0, stdout, stderr };
    } catch (err) {
      return { status: err.code ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
    }
  };
  const sandbox = mkdtempSync(join(tmpdir(), 'wp-devnet-probe-'));
  let server;
  try {
    mkdirSync(join(sandbox, 'devnet'), { recursive: true });
    cpSync(
      resolve(ROOT, 'devnet', 'integration.test.mjs'),
      join(sandbox, 'devnet', 'integration.test.mjs'),
    );

    const cleanEnv = { ...process.env };
    delete cleanEnv.INDEXER_URL;
    delete cleanEnv.CARDANO_INIT_REQUIRE_DEVNET;
    const skipRes = await runNodeAsync(['devnet/integration.test.mjs'], {
      cwd: sandbox,
      env: cleanEnv,
      encoding: 'utf8',
    });
    assert.equal(skipRes.status, 0, skipRes.stdout + skipRes.stderr);

    const strictMissing = await runNodeAsync(['devnet/integration.test.mjs'], {
      cwd: sandbox,
      env: { ...cleanEnv, CARDANO_INIT_REQUIRE_DEVNET: '1' },
      encoding: 'utf8',
    });
    assert.notEqual(strictMissing.status, 0);

    let blockResponse = { hash: 'aa'.repeat(32), height: 0, slot: 0 };
    server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(blockResponse));
    });
    await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const { port } = server.address();
    const indexerUrl = `http://127.0.0.1:${port}/api/v1/`;

    const genesisFail = await runNodeAsync(['devnet/integration.test.mjs'], {
      cwd: sandbox,
      env: { ...cleanEnv, INDEXER_URL: indexerUrl, CARDANO_INIT_REQUIRE_DEVNET: '1' },
      encoding: 'utf8',
    });
    assert.notEqual(genesisFail.status, 0);
    assert.match(genesisFail.stderr, /advancing blocks/);

    blockResponse = { hash: 'bb'.repeat(32), height: 5, slot: 120 };
    const noBlueprint = await runNodeAsync(['devnet/integration.test.mjs'], {
      cwd: sandbox,
      env: { ...cleanEnv, INDEXER_URL: indexerUrl, CARDANO_INIT_REQUIRE_DEVNET: '1' },
      encoding: 'utf8',
    });
    assert.notEqual(noBlueprint.status, 0);
    assert.match(noBlueprint.stderr, /plutus\.json/);

    mkdirSync(join(sandbox, 'blueprint'), { recursive: true });
    writeFileSync(
      join(sandbox, 'blueprint', 'plutus.json'),
      JSON.stringify({ validators: [{ title: 'giftcard.giftcard.mint' }] }),
    );
    const strictOk = await runNodeAsync(['devnet/integration.test.mjs'], {
      cwd: sandbox,
      env: { ...cleanEnv, INDEXER_URL: indexerUrl, CARDANO_INIT_REQUIRE_DEVNET: '1' },
      encoding: 'utf8',
    });
    assert.equal(strictOk.status, 0, strictOk.stdout + strictOk.stderr);
  } finally {
    if (server) server.close();
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('Justfile, off-chain freshness check (C8), and fail-closed frontend with secret redaction', async () => {
  const justfile = readFileSync(resolve(ROOT, 'Justfile'), 'utf8');
  for (const recipe of [
    'build:',
    'test:',
    'clean:',
    'build-on-chain:',
    'test-on-chain:',
    'build-off-chain:',
    'test-off-chain:',
    'test-integration:',
    'build-foundation:',
    'build-packages:',
    'test-foundation:',
    'verify-ownership',
    'verify-fast:',
    'verify-strict:',
    'frontend',
    'recover-owner:',
    'deploy-preprod:',
  ]) {
    assert.ok(justfile.includes(recipe), `Missing Justfile recipe: ${recipe}`);
  }

  const offChainJustfile = readFileSync(resolve(ROOT, 'off-chain/Justfile'), 'utf8');
  assert.match(offChainJustfile, /\.\.\/package-lock\.json -nt \.\.\/node_modules\/\.package-lock\.json/);
  assert.match(offChainJustfile, /npm ci/);
  assert.match(offChainJustfile, /@npm run --silent test\n/);
  const offChainPackage = JSON.parse(readFileSync(resolve(ROOT, 'off-chain/package.json'), 'utf8'));
  assert.match(offChainPackage.scripts.test, /vitest run --dir src\b/);
  assert.match(offChainJustfile, /--test/);

  // Negative check: failing node:test file fails closed under node --test (not swallowed by vitest)
  const negDir = mkdtempSync(join(tmpdir(), 'wp-nodetest-fail-'));
  try {
    const negFile = join(negDir, 'fail.test.mjs');
    writeFileSync(
      negFile,
      "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('fails closed', () => assert.equal(1, 2));\n",
    );
    const negEnv = { ...process.env };
    delete negEnv.NODE_TEST_CONTEXT;
    const negRes = spawnSync(process.execPath, ['--test', 'fail.test.mjs'], {
      cwd: negDir,
      env: negEnv,
      encoding: 'utf8',
    });
    assert.notEqual(negRes.status, 0, 'Failing node:test suite must exit non-zero');
    assert.match(negRes.stdout, /# fail 1\b/);
  } finally {
    rmSync(negDir, { recursive: true, force: true });
  }

  const readme = readFileSync(resolve(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /ci-required/);
  assert.match(readme, /npm ci/);

  assert.throws(
    () => resolveFrontendConfig({}, ROOT),
    (err) => err.code === 'PROVIDER_UNAVAILABLE',
  );

  const dir = mkdtempSync(join(tmpdir(), 'wp-frontend-preflight-'));
  try {
    const manifestPath = join(dir, 'manifest.json');
    const descPath = join(dir, 'descriptor.json');
    const hash = 'aa'.repeat(32);
    writeFileSync(
      manifestPath,
      JSON.stringify({ network: 'preprod', genesisHash: hash }),
    );
    writeFileSync(
      descPath,
      JSON.stringify({
        accountId: `preprod:${'11'.repeat(28)}.5750`,
        ownerKeyHash: '11'.repeat(28),
        seedRef: `${'44'.repeat(32)}#0`,
        genesisHash: hash,
      }),
    );

    const secretSentinel = 'bf_secret_sentinel_do_not_leak';
    const env = {
      WP_NETWORK: 'preprod',
      WP_MANIFEST: manifestPath,
      WP_OWNER_DESCRIPTOR: descPath,
      WP_PROVIDER_URL: 'https://cardano-preprod.blockfrost.io/api/v0',
      BLOCKFROST_PROJECT_ID: secretSentinel,
      WP_WEB_PORT: '8571',
      WP_OWNER_PORT: '8572',
      WP_GATEWAY_PORT: '8573',
    };

    const cfg = resolveFrontendConfig(env, ROOT);
    assert.equal(cfg.network, 'preprod');
    assert.equal(cfg.ports.webPort, 8571);

    await assert.rejects(startFrontend({ env, repoRoot: ROOT }), {
      code: 'PROVIDER_UNAVAILABLE',
    });

    const cli = spawnSync(process.execPath, ['release/frontend.mjs'], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      encoding: 'utf8',
    });
    assert.notEqual(cli.status, 0);
    assert.ok(!cli.stdout.includes(secretSentinel), 'Secret leaked to stdout');
    assert.ok(!cli.stderr.includes(secretSentinel), 'Secret leaked to stderr');

    const badEnv = join(ROOT, '.env.bad-test');
    assert.throws(
      () => resolveFrontendConfig({ WP_OPERATOR_ENV: badEnv }, ROOT),
      (err) => err.code === 'INVALID_INPUT',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('devnet-test.sh refuses skip when CARDANO_INIT_REQUIRE_DEVNET=1 and yaci-devkit is absent', () => {
  const shCheck = spawnSync('sh', ['-c', 'echo ok'], { encoding: 'utf8' });
  if (shCheck.status !== 0) {
    return;
  }
  const res = spawnSync('sh', ['scripts/devnet-test.sh'], {
    cwd: resolve(ROOT, 'devnet'),
    env: {
      PATH: '/usr/bin:/bin:/c/Program Files/Git/usr/bin:/c/nvm4w/nodejs',
      HOME: tmpdir(),
      CARDANO_INIT_REQUIRE_DEVNET: '1',
    },
    encoding: 'utf8',
  });
  const hasYaci = spawnSync('sh', ['-c', 'command -v yaci-devkit'], {
    env: { PATH: '/usr/bin:/bin:/c/Program Files/Git/usr/bin:/c/nvm4w/nodejs' },
  }).status === 0;
  if (!hasYaci) {
    assert.notEqual(res.status, 0);
  }
  assert.ok(existsSync(resolve(ROOT, 'devnet/scripts/devnet-test.sh')));
});

test('CLI scripts execute main() fail-closed when invoked through a symlinked path (R6)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-r6-symlink-'));
  try {
    const repoLink = join(dir, 'repo-link');
    symlinkSync(ROOT, repoLink, 'junction');

    const badFile = join(dir, 'sample.bin');
    writeFileSync(badFile, 'r6-symlink-test');

    const runViaLink = (relScript, args = [], extraEnv = {}) =>
      spawnSync(process.execPath, [join(repoLink, relScript), ...args], {
        cwd: repoLink,
        env: { ...process.env, ...extraEnv },
        encoding: 'utf8',
      });

    // 1. release/frontend.mjs fails closed instead of exiting 0 silently
    const cleanFrontendEnv = { ...process.env };
    delete cleanFrontendEnv.WP_NETWORK;
    delete cleanFrontendEnv.WP_OPERATOR_ENV;
    const feRes = spawnSync(process.execPath, [join(repoLink, 'release/frontend.mjs')], {
      cwd: repoLink,
      env: cleanFrontendEnv,
      encoding: 'utf8',
    });
    assert.notEqual(feRes.status, 0, 'frontend.mjs must not silently exit 0 via symlink');
    assert.match(feRes.stderr, /PROVIDER_UNAVAILABLE/);

    // 2. .github/scripts/run-verifications.mjs enforces digest failure via symlink
    const rvRes = runViaLink('.github/scripts/run-verifications.mjs', [
      '--verify-sha256',
      badFile,
      '00'.repeat(32),
    ]);
    assert.notEqual(rvRes.status, 0, 'run-verifications.mjs must not silently exit 0 via symlink');
    assert.match(rvRes.stderr, /SHA-256 mismatch/);

    // 3. .github/scripts/classify-ci.mjs --gate fails closed via symlink
    const clRes = runViaLink('.github/scripts/classify-ci.mjs', ['--gate'], {
      EVENT_NAME: 'pull_request',
      BASE_BRANCH: 'develop',
      HEAD_BRANCH: 'feat/e07-verification-release',
      PR_HEAD_REPO_FULL_NAME: 'Zerovant-Labs/warppact',
      PR_HEAD_REPO_ID: '1491254893',
      BOOTSTRAP_UNTRUSTED: 'false',
      CLASSIFY_RESULT: 'success',
      FAST_RESULT: 'failure',
      STRICT_RESULT: 'skipped',
      STRICT_REQUIRED: 'true',
      STRICT_STATUS: '',
    });
    assert.notEqual(clRes.status, 0, 'classify-ci.mjs must not silently exit 0 via symlink');
    assert.match(clRes.stdout, /ci-required FAILED/);

    // 4. .github/scripts/ci-ownership.mjs rejects missing PR identity via symlink
    const coRes = runViaLink('.github/scripts/ci-ownership.mjs', [], {
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_BASE_REF: 'develop',
      GITHUB_HEAD_REF: 'feat/e07-verification-release',
      PR_HEAD_REPO_FULL_NAME: '',
      PR_HEAD_REPO_ID: '',
    });
    assert.notEqual(coRes.status, 0, 'ci-ownership.mjs must not silently exit 0 via symlink');
    assert.match(coRes.stderr, /PR head repository name/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
