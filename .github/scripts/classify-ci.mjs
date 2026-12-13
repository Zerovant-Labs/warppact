import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const STRICT_PREFIXES = [
  'on-chain/',
  'blueprint/',
  'devnet/',
  'shared/v1/',
  'shared/v2/',
  'off-chain/src/',
  'off-chain/scripts/',
  'off-chain/engine/',
  'off-chain/commerce/',
  'off-chain/gateway/',
  'off-chain/org/',
  'off-chain/payroll/',
  'off-chain/rewards/',
  'off-chain/governance/',
  'deploy/v2/',
  'verification/system/',
  'verification/v2/',
  '.github/',
];

export const STRICT_EXACT = new Set([
  'package-lock.json',
  '.nvmrc',
  '.npmrc',
  'Justfile',
  'package.json',
]);

export const STRICT_TASKS = [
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

export const BRANCH_OWNERS = {
  'foundation/f0': 'lead',
  'v2/integration': 'lead',
  'feat/e01-smart-accounts': 'E01',
  'feat/e02-wallet-engine': 'E02',
  'feat/e03-x402-commerce': 'E03',
  'feat/e04-agent-gateway': 'E04',
  'feat/e05-sdk-mcp': 'E05',
  'feat/e06-web-wallet': 'E06',
  'feat/e07-verification-release': 'E07',
};

const STRICT_TASK_RE = new RegExp(
  `\\b(?:CI0|G[1-8]|${STRICT_TASKS.join('|')})\\b`,
  'i',
);

const STRICT_VERIFICATION_RE = new RegExp(
  `^verification/E0[1-7]/(${STRICT_TASKS.join('|')})\\.test\\.mjs$`,
);

export function normalizeRepoPath(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.\//, '');
}

export function isStrictTriggerPath(filePath) {
  const p = normalizeRepoPath(filePath);
  if (!p) return false;
  if (STRICT_EXACT.has(p)) return true;
  if (p.endsWith('/Justfile') || p.endsWith('/package.json')) return true;
  return STRICT_PREFIXES.some((prefix) => p.startsWith(prefix) || p === prefix.slice(0, -1));
}

export function isDocsOnly(changedFiles) {
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) return false;
  return changedFiles.every((raw) => {
    const p = normalizeRepoPath(raw);
    return p.startsWith('planning/') || p.endsWith('.md');
  });
}

export function classifyCiEvent(input) {
  const eventName = input.eventName ?? '';
  const baseRef = input.baseRef ?? 'develop';
  const headRef = input.headRef ?? '';
  const prTitle = input.prTitle ?? '';
  const prLabels = Array.isArray(input.prLabels) ? input.prLabels : [];
  const changedFiles = (Array.isArray(input.changedFiles) ? input.changedFiles : []).map(normalizeRepoPath);
  const forceStrict = Boolean(input.forceStrict);

  const owner = Object.hasOwn(BRANCH_OWNERS, headRef)
    ? BRANCH_OWNERS[headRef]
    : headRef === 'develop' && baseRef === 'main'
      ? 'release'
      : 'unknown';

  const docsOnly = isDocsOnly(changedFiles);
  const strictPaths = changedFiles.filter(isStrictTriggerPath);
  const strictVerificationFiles = changedFiles.filter((p) => STRICT_VERIFICATION_RE.test(p));
  const titleMatch = STRICT_TASK_RE.exec(prTitle)?.[0] ?? null;
  const hasStrictLabel = prLabels.some((l) => String(l).toLowerCase() === 'strict');

  if (eventName === 'push') {
    return {
      tier: 'Strict',
      strictRequired: true,
      strictReason: `push to protected branch ${headRef || baseRef}`,
      docsOnly,
      owner,
      strictPaths,
    };
  }

  if (eventName === 'workflow_dispatch') {
    return {
      tier: forceStrict ? 'Strict' : 'Fast',
      strictRequired: forceStrict,
      strictReason: forceStrict
        ? 'manual workflow_dispatch requested strict run'
        : 'NOT_RUN: manual workflow_dispatch without force_strict (D11)',
      docsOnly,
      owner,
      strictPaths,
    };
  }

  if (baseRef === 'main') {
    return {
      tier: 'Strict',
      strictRequired: true,
      strictReason: 'release PR targeting main requires strict acceptance (D11 / SETUP §5)',
      docsOnly,
      owner,
      strictPaths,
    };
  }

  if (strictPaths.length > 0) {
    return {
      tier: 'Strict',
      strictRequired: true,
      strictReason: `touches D11 strict trigger paths: ${strictPaths.slice(0, 5).join(', ')}`,
      docsOnly,
      owner,
      strictPaths,
    };
  }

  if (strictVerificationFiles.length > 0) {
    return {
      tier: 'Strict',
      strictRequired: true,
      strictReason: `touches authoritative strict gate/checkpoint test ${strictVerificationFiles.join(', ')} (D11)`,
      docsOnly,
      owner,
      strictPaths,
    };
  }

  if (hasStrictLabel) {
    return {
      tier: 'Strict',
      strictRequired: true,
      strictReason: 'PR carries strict label (D11)',
      docsOnly,
      owner,
      strictPaths,
    };
  }

  if (titleMatch) {
    return {
      tier: 'Strict',
      strictRequired: true,
      strictReason: `PR title names strict gate/checkpoint ${titleMatch} (D11)`,
      docsOnly,
      owner,
      strictPaths,
    };
  }

  return {
    tier: docsOnly ? 'Docs' : 'Commit/Sync',
    strictRequired: false,
    strictReason: docsOnly
      ? 'NOT_RUN: docs-only PR under planning/ or *.md touches no D11 strict trigger path or gate'
      : 'NOT_RUN: PR touches no D11 strict trigger path and is not a gate-producing PR or strict checkpoint',
    docsOnly,
    owner,
    strictPaths,
  };
}

export function evaluateRequiredGate({
  classifyResult,
  fastResult,
  strictResult,
  strictRequired,
  strictStatus,
  strictReason = '',
  bootstrapUntrusted = false,
  eventName = '',
  baseRef = '',
  headRef = '',
  headRepoFullName = '',
  headRepoId = '',
}) {
  if (classifyResult !== 'success') {
    return {
      passed: false,
      summary: `ci-required FAILED: classify concluded ${classifyResult}`,
    };
  }
  const isBootstrap = bootstrapUntrusted === true || bootstrapUntrusted === 'true';
  let bootstrapNote = '';
  if (isBootstrap) {
    const parsedRepoId = Number(headRepoId);
    const canonicalReleaseBootstrap =
      eventName === 'pull_request' &&
      baseRef === 'main' &&
      headRef === 'develop' &&
      headRepoFullName === 'Zerovant-Labs/warppact' &&
      parsedRepoId === 1491254893;
    if (!canonicalReleaseBootstrap) {
      return {
        passed: false,
        summary: `ci-required FAILED: BOOTSTRAP_UNTRUSTED bootstrap run (origin/${baseRef || 'develop'} lacks trusted CI scripts)`,
      };
    }
    bootstrapNote = '; canonical develop->main bootstrap';
  }
  if (fastResult !== 'success') {
    return {
      passed: false,
      summary: `ci-required FAILED: fast concluded ${fastResult}`,
    };
  }
  if (strictResult !== 'success') {
    return {
      passed: false,
      summary: `ci-required FAILED: strict concluded ${strictResult}`,
    };
  }
  const needsStrict = strictRequired === true || strictRequired === 'true';
  if (needsStrict && strictStatus !== 'PASSED') {
    return {
      passed: false,
      summary: `ci-required FAILED: D11 requires strict pass, got strict_status=${strictStatus || 'empty'}`,
    };
  }
  if (!needsStrict && strictStatus !== 'NOT_RUN' && strictStatus !== 'PASSED') {
    return {
      passed: false,
      summary: `ci-required FAILED: unexpected strict_status=${strictStatus || 'empty'} when strict_required=false`,
    };
  }
  const detail = needsStrict ? 'PASSED (strict devnet passed)' : `PASSED (${strictReason || 'strict NOT_RUN per D11'})`;
  return { passed: true, summary: `ci-required ${detail}${bootstrapNote}` };
}

function readChangedFilesFromGit(eventName, baseRef) {
  if (eventName === 'pull_request') {
    const raw = execFileSync(
      'git',
      ['diff', '--name-only', '--no-renames', '-z', `origin/${baseRef}...HEAD`],
      { encoding: 'utf8' },
    );
    return raw.split('\0').filter(Boolean);
  }
  if (eventName === 'push') {
    const before = process.env.GITHUB_BEFORE_SHA ?? '';
    if (before && !/^0+$/.test(before)) {
      const raw = execFileSync(
        'git',
        ['diff', '--name-only', '--no-renames', '-z', `${before}..HEAD`],
        { encoding: 'utf8' },
      );
      return raw.split('\0').filter(Boolean);
    }
  }
  return [];
}

function runGateCli() {
  const verdict = evaluateRequiredGate({
    classifyResult: process.env.CLASSIFY_RESULT ?? '',
    fastResult: process.env.FAST_RESULT ?? '',
    strictResult: process.env.STRICT_RESULT ?? '',
    strictRequired: process.env.STRICT_REQUIRED ?? '',
    strictStatus: process.env.STRICT_STATUS ?? '',
    strictReason: process.env.STRICT_REASON ?? '',
    bootstrapUntrusted: process.env.BOOTSTRAP_UNTRUSTED ?? '',
    eventName: process.env.EVENT_NAME ?? '',
    baseRef: process.env.BASE_BRANCH ?? '',
    headRef: process.env.HEAD_BRANCH ?? '',
    headRepoFullName: process.env.PR_HEAD_REPO_FULL_NAME ?? '',
    headRepoId: process.env.PR_HEAD_REPO_ID ?? '',
  });
  console.log(verdict.summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Aggregate Gate\n\n- ${verdict.summary}\n`);
  }
  if (!verdict.passed) {
    process.exit(1);
  }
}

function main() {
  if (process.argv.includes('--gate')) {
    runGateCli();
    return;
  }

  const eventName = process.env.GITHUB_EVENT_NAME ?? 'pull_request';
  const baseRef = process.env.GITHUB_BASE_REF || 'develop';
  const headRef = process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME || '';
  const prTitle = process.env.PR_TITLE ?? '';
  const prLabels = (process.env.PR_LABELS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const forceStrict = process.env.FORCE_STRICT === 'true';

  const changedFiles = readChangedFilesFromGit(eventName, baseRef);
  const result = classifyCiEvent({
    eventName,
    baseRef,
    headRef,
    prTitle,
    prLabels,
    changedFiles,
    forceStrict,
  });

  if (process.env.GITHUB_OUTPUT) {
    const lines = [
      `strict_required=${result.strictRequired}`,
      `strict_reason=${result.strictReason}`,
      `tier=${result.tier}`,
      `docs_only=${result.docsOnly}`,
      `owner=${result.owner}`,
    ];
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
  }

  console.log(JSON.stringify(result, null, 2));
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  main();
}
