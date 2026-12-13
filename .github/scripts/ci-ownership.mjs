import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trimEnd();
}

function readGitFile(cwd, ref, relPath) {
  try {
    return execFileSync('git', ['show', `${ref}:${relPath}`], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return null;
  }
}

export function resolveWriterIdentity({
  writersConfig,
  policyBranches,
  headRef,
  headRepoFullName,
  headRepoId,
  headOwnerLogin,
  headOwnerId,
  prAuthorLogin,
  prAuthorId,
  headAuthorLogin,
  headAuthorId,
  baseRef = 'origin/develop',
}) {
  if (!writersConfig || typeof writersConfig !== 'object') {
    throw new Error('Missing trusted base tools/ownership/writers.json');
  }
  const canonical = writersConfig.canonicalRepository;
  if (!canonical || typeof canonical.fullName !== 'string' || !Number.isInteger(canonical.id)) {
    throw new Error('Invalid canonicalRepository in trusted writers.json');
  }
  const parsedRepoId = Number(headRepoId);
  const effectiveHeadOwnerLogin = headOwnerLogin ?? headAuthorLogin ?? '';
  const effectiveHeadOwnerId = headOwnerId ?? headAuthorId ?? '';
  const effectivePrAuthorLogin = prAuthorLogin ?? headAuthorLogin ?? '';
  const effectivePrAuthorId = prAuthorId ?? headAuthorId ?? '';
  const parsedHeadOwnerId = Number(effectiveHeadOwnerId);
  const parsedPrAuthorId = Number(effectivePrAuthorId);
  if (!headRepoFullName || !Number.isInteger(parsedRepoId)) {
    throw new Error('PR head repository name and numeric id are required');
  }
  if (!headRef) {
    throw new Error('PR headRef is required');
  }

  if (
    (headRef === 'develop' && (baseRef === 'origin/main' || baseRef === 'main')) ||
    (headRef === 'v2/integration' && (baseRef === 'origin/develop' || baseRef === 'develop'))
  ) {
    if (headRepoFullName !== canonical.fullName || parsedRepoId !== canonical.id) {
      throw new Error(`Release PR must come from ${canonical.fullName} (${canonical.id})`);
    }
    return {
      owner: 'release',
      source: 'canonical',
      headRepoFullName,
      headRepoId: parsedRepoId,
      headOwnerLogin: effectiveHeadOwnerLogin || 'unknown',
      headOwnerId: effectiveHeadOwnerId !== '' && Number.isInteger(parsedHeadOwnerId) ? parsedHeadOwnerId : null,
      headAuthorLogin: effectivePrAuthorLogin || effectiveHeadOwnerLogin || 'unknown',
      headAuthorId: effectivePrAuthorId !== '' && Number.isInteger(parsedPrAuthorId) ? parsedPrAuthorId : null,
      headRef,
    };
  }

  const policyOwner = Object.keys(policyBranches).find((k) => policyBranches[k] === headRef);
  if (!policyOwner) {
    throw new Error(`Branch ${headRef} has no registered owner in trusted base policy`);
  }

  if (headRepoFullName === canonical.fullName && parsedRepoId === canonical.id) {
    return {
      owner: policyOwner,
      source: 'canonical',
      headRepoFullName,
      headRepoId: parsedRepoId,
      headOwnerLogin: effectiveHeadOwnerLogin || 'unknown',
      headOwnerId: effectiveHeadOwnerId !== '' && Number.isInteger(parsedHeadOwnerId) ? parsedHeadOwnerId : null,
      headAuthorLogin: effectivePrAuthorLogin || effectiveHeadOwnerLogin || 'unknown',
      headAuthorId: effectivePrAuthorId !== '' && Number.isInteger(parsedPrAuthorId) ? parsedPrAuthorId : null,
      headRef,
    };
  }

  const forks = Array.isArray(writersConfig.forks) ? writersConfig.forks : [];
  const fork = forks.find(
    (entry) => entry && entry.id === parsedRepoId && entry.fullName === headRepoFullName,
  );
  if (!fork) {
    throw new Error(
      `Untrusted fork PR repository ${headRepoFullName} (id=${parsedRepoId}) is not allowlisted in trusted writers.json`,
    );
  }
  if (fork.parentId !== canonical.id) {
    throw new Error(`Fork ${headRepoFullName} parentId does not match canonical repository`);
  }
  if (
    !fork.owner ||
    !Number.isInteger(fork.owner.id) ||
    effectiveHeadOwnerId === '' ||
    !Number.isInteger(parsedHeadOwnerId) ||
    parsedHeadOwnerId !== fork.owner.id ||
    effectiveHeadOwnerLogin !== fork.owner.login
  ) {
    throw new Error(
      `Fork writer mismatch for ${headRepoFullName}: got head owner ${effectiveHeadOwnerLogin} (${effectiveHeadOwnerId}), expected ${fork.owner?.login} (${fork.owner?.id})`,
    );
  }
  if (
    effectivePrAuthorId === '' ||
    !Number.isInteger(parsedPrAuthorId) ||
    parsedPrAuthorId !== fork.owner.id ||
    effectivePrAuthorLogin !== fork.owner.login
  ) {
    throw new Error(
      `PR author mismatch for ${headRepoFullName}: got PR author ${effectivePrAuthorLogin} (${effectivePrAuthorId}), expected ${fork.owner.login} (${fork.owner.id})`,
    );
  }
  if (!fork.branches || !Object.hasOwn(fork.branches, headRef)) {
    throw new Error(`Branch ${headRef} is not allowlisted for fork ${headRepoFullName}`);
  }
  const listedExecutor = fork.branches[headRef];
  if (listedExecutor !== policyOwner) {
    throw new Error(
      `Fork branch ${headRef} executor ${listedExecutor} disagrees with policy owner ${policyOwner}`,
    );
  }

  return {
    owner: policyOwner,
    source: 'allowlisted-fork',
    headRepoFullName,
    headRepoId: parsedRepoId,
    headOwnerLogin: effectiveHeadOwnerLogin,
    headOwnerId: parsedHeadOwnerId,
    headAuthorLogin: effectivePrAuthorLogin,
    headAuthorId: parsedPrAuthorId,
    headRef,
  };
}

export async function verifyPrOwnership({
  cwd = process.cwd(),
  baseRef = 'origin/develop',
  headRef,
  headSha = 'HEAD',
  headRepoFullName,
  headRepoId,
  headOwnerLogin,
  headOwnerId,
  prAuthorLogin,
  prAuthorId,
  headAuthorLogin,
  headAuthorId,
  quiet = false,
}) {
  if (!headRef) {
    throw new Error('headRef is required to derive branch ownership');
  }

  const sandbox = mkdtempSync(join(tmpdir(), 'wp-trusted-ownership-'));
  try {
    const trustedDir = join(sandbox, 'tools', 'ownership');
    mkdirSync(trustedDir, { recursive: true });

    const canonicalMainReleaseBootstrap =
      (baseRef === 'origin/main' || baseRef === 'main') &&
      headRef === 'develop' &&
      headRepoFullName === 'Zerovant-Labs/warppact' &&
      Number(headRepoId) === 1491254893;

    for (const file of ['policy.mjs', 'check.mjs', 'registry.json']) {
      let content = readGitFile(cwd, baseRef, `tools/ownership/${file}`);
      if (content === null) {
        const localFile = resolve(cwd, 'tools', 'ownership', file);
        if (canonicalMainReleaseBootstrap && existsSync(localFile)) {
          content = readFileSync(localFile, 'utf8');
        } else {
          throw new Error(`Missing ${baseRef}:tools/ownership/${file}`);
        }
      }
      writeFileSync(join(trustedDir, file), content, 'utf8');
    }

    let baseWritersRaw = readGitFile(cwd, baseRef, 'tools/ownership/writers.json');
    if (baseWritersRaw === null && canonicalMainReleaseBootstrap) {
      const localWriters = resolve(cwd, 'tools', 'ownership', 'writers.json');
      if (existsSync(localWriters)) {
        baseWritersRaw = readFileSync(localWriters, 'utf8');
      }
    }
    const writersConfig = baseWritersRaw ? JSON.parse(baseWritersRaw) : null;

    const policyUrl = pathToFileURL(join(trustedDir, 'policy.mjs')).href;
    const { BRANCHES, ownerFor, normalized } = await import(policyUrl);
    const baseRegistry = JSON.parse(readFileSync(join(trustedDir, 'registry.json'), 'utf8'));

    const identity = resolveWriterIdentity({
      writersConfig,
      policyBranches: BRANCHES,
      headRef,
      headRepoFullName,
      headRepoId,
      headOwnerLogin,
      headOwnerId,
      prAuthorLogin,
      prAuthorId,
      headAuthorLogin,
      headAuthorId,
      baseRef,
    });

    if (identity.owner === 'release') {
      execFileSync(process.execPath, [join(trustedDir, 'check.mjs'), '--inventory'], {
        cwd,
        stdio: quiet ? 'pipe' : 'inherit',
      });
      return { ...identity, checkedPaths: 0 };
    }

    const owner = identity.owner;
    const raw = execFileSync(
      'git',
      ['diff', '--name-status', '--no-renames', '-z', `${baseRef}...${headSha}`],
      { cwd, encoding: 'utf8' },
    );
    const tokens = raw.split('\0').filter(Boolean);
    const violations = [];
    let checkedPaths = 0;

    for (let i = 0; i < tokens.length; i += 2) {
      const status = tokens[i];
      const filePath = tokens[i + 1];
      if (!/^[AMDT]$/.test(status) || !filePath) {
        throw new Error(`Unsupported diff entry: ${status} ${filePath}`);
      }
      normalized(filePath);
      if (owner !== 'lead' && filePath.startsWith('tools/ownership/')) {
        violations.push(`${filePath}: executor ${owner} cannot modify ownership controls`);
        continue;
      }
      const assigned = ownerFor(filePath, baseRegistry.scaffoldPaths);
      if (!assigned || assigned !== owner) {
        violations.push(`${filePath}: assigned to ${assigned ?? 'UNASSIGNED'}, branch owner is ${owner}`);
      }
      checkedPaths++;
    }

    if (violations.length > 0) {
      throw new Error(violations.join('\n'));
    }

    const currentBranch = git(cwd, 'branch', '--show-current');
    if (currentBranch !== headRef) {
      throw new Error(`Current branch ${currentBranch || '(detached)'} does not match ${headRef}`);
    }

    if (owner !== 'lead') {
      const baseRegistryRaw = readFileSync(join(trustedDir, 'registry.json'), 'utf8');
      const headRegistryPath = join(cwd, 'tools', 'ownership', 'registry.json');
      if (!existsSync(headRegistryPath) || readFileSync(headRegistryPath, 'utf8') !== baseRegistryRaw) {
        throw new Error('Executor PR head registry.json diverges from trusted base');
      }
      execFileSync(
        process.execPath,
        [join(trustedDir, 'check.mjs'), '--base', baseRef, '--head', headSha, '--owner', owner],
        { cwd, stdio: quiet ? 'pipe' : 'inherit' },
      );
    }

    // Inventory always uses trusted base check.mjs + policy.mjs; executor PRs use base registry,
    // while foundation/f0 lead PRs verify the proposed head registry against tracked files.
    execFileSync(process.execPath, [join(trustedDir, 'check.mjs'), '--inventory'], {
      cwd,
      stdio: quiet ? 'pipe' : 'inherit',
    });

    return { ...identity, checkedPaths };
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

export function runTrustedCiBootstrap({
  cwd = process.cwd(),
  baseRef = 'origin/develop',
  scriptRelPath,
  scriptArgs = [],
  env = process.env,
  summaryFile = env.GITHUB_STEP_SUMMARY ?? '',
  allowUntrustedBootstrap = false,
}) {
  const normalizedScript = scriptRelPath.replace(/\\/g, '/');
  const sandbox = mkdtempSync(join(tmpdir(), 'wp-ci-trusted-'));
  try {
    const trustedFiles = [
      'tools/ownership/policy.mjs',
      'tools/ownership/check.mjs',
      'tools/ownership/registry.json',
      'tools/ownership/writers.json',
      'tools/ownership/artifacts.mjs',
    ];
    const untrustedBoot = [];
    for (const rel of trustedFiles) {
      let content = readGitFile(cwd, baseRef, rel);
      if (content === null) {
        const localFile = resolve(cwd, rel);
        if (!existsSync(localFile)) {
          throw new Error(`Missing trusted file ${rel} on both ${baseRef} and HEAD`);
        }
        content = readFileSync(localFile, 'utf8');
        untrustedBoot.push(rel);
      }
      const dest = join(sandbox, rel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content, 'utf8');
    }

    const ciScripts = [
      '.github/scripts/classify-ci.mjs',
      '.github/scripts/ci-ownership.mjs',
      '.github/scripts/run-verifications.mjs',
    ];
    for (const rel of ciScripts) {
      let content = readGitFile(cwd, baseRef, rel);
      if (content === null) {
        const localFile = resolve(cwd, rel);
        if (!existsSync(localFile)) {
          throw new Error(`Missing CI script ${rel} on both ${baseRef} and HEAD`);
        }
        content = readFileSync(localFile, 'utf8');
        untrustedBoot.push(rel);
      }
      const dest = join(sandbox, rel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content, 'utf8');
    }

    if (untrustedBoot.length > 0) {
      const normalizedBase = baseRef.replace(/^origin\//, '');
      const canonicalReleaseBootstrap =
        (env.GITHUB_EVENT_NAME ?? 'pull_request') === 'pull_request' &&
        normalizedBase === 'main' &&
        (env.GITHUB_HEAD_REF || '') === 'develop' &&
        env.PR_HEAD_REPO_FULL_NAME === 'Zerovant-Labs/warppact' &&
        Number(env.PR_HEAD_REPO_ID) === 1491254893;
      const notice = `BOOTSTRAP_UNTRUSTED: ${baseRef} lacks ${untrustedBoot.join(', ')}; canonicalReleaseBootstrap=${canonicalReleaseBootstrap}`;
      console.log(notice);
      if (summaryFile) {
        appendFileSync(summaryFile, `- ${notice}\n`);
      }
      if (!canonicalReleaseBootstrap && !allowUntrustedBootstrap) {
        throw new Error(
          `BOOTSTRAP_UNTRUSTED: ${baseRef} lacks ${untrustedBoot.join(', ')}; failing closed outside canonical develop->main release`,
        );
      }
    }

    const scriptTarget = join(sandbox, normalizedScript);
    if (!existsSync(scriptTarget)) {
      throw new Error(`Trusted target missing: ${normalizedScript}`);
    }

    return execFileSync(process.execPath, [scriptTarget, ...scriptArgs], {
      cwd,
      env: { ...env, WP_TRUSTED_ROOT: sandbox },
      encoding: 'utf8',
    });
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

async function main() {
  const eventName = process.env.GITHUB_EVENT_NAME ?? 'pull_request';
  if (eventName !== 'pull_request') {
    execFileSync(process.execPath, ['tools/ownership/check.mjs', '--inventory'], {
      stdio: 'inherit',
    });
    return;
  }

  const baseBranch = process.env.GITHUB_BASE_REF || 'develop';
  const headRef = process.env.GITHUB_HEAD_REF || '';
  const result = await verifyPrOwnership({
    cwd: process.cwd(),
    baseRef: `origin/${baseBranch}`,
    headRef,
    headSha: 'HEAD',
    headRepoFullName: process.env.PR_HEAD_REPO_FULL_NAME || '',
    headRepoId: process.env.PR_HEAD_REPO_ID || '',
    headOwnerLogin: process.env.PR_HEAD_OWNER_LOGIN || '',
    headOwnerId: process.env.PR_HEAD_OWNER_ID || '',
    prAuthorLogin: process.env.PR_AUTHOR_LOGIN || '',
    prAuthorId: process.env.PR_AUTHOR_ID || '',
  });

  const summary = `Resolved writer identity: owner=${result.owner}, source=${result.source}, repo=${result.headRepoFullName} (${result.headRepoId}), headOwner=${result.headOwnerLogin} (${result.headOwnerId}), prAuthor=${result.headAuthorLogin} (${result.headAuthorId}), branch=${result.headRef}, paths=${result.checkedPaths}`;
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Ownership and Writer Identity\n\n- ${summary}\n`);
  }
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
