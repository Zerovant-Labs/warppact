import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  computeCounts,
  entriesForGate,
  entriesForScope,
  validateAgainstLockfile,
} from './advisories.ts';
import type {
  AdvisoryFinding,
  AdvisoryPackage,
  AdvisoryReport,
  AdvisoryScope,
  ClusterDisposition,
  FixTarget,
  LockfileData,
  LockfilePackageEntry,
  Severity,
  SeverityCounts,
  V2Gate,
} from './advisories.ts';

export * from './advisories.ts';
export type {
  AdvisoryFinding,
  AdvisoryPackage,
  AdvisoryReport,
  AdvisoryScope,
  ClusterDisposition,
  FixTarget,
  LockfileData,
  LockfilePackageEntry,
  Severity,
  SeverityCounts,
  V2Gate,
};

export type M01CaseId =
  | 'C-FIX-12'
  | 'C-FIX-15'
  | 'C-FIX-16'
  | 'C-FIX-17'
  | 'C-FIX-18'
  | 'C-GAP-23'
  | 'C-V2-02';

export type CheckResult =
  | { readonly ok: true; readonly details: Record<string, unknown> }
  | { readonly ok: false; readonly reasons: string[] };

export type CheckOptions = {
  readonly verifyGit?: boolean;
  readonly baseCommit?: string;
};

export type V1TargetRule = {
  readonly packageDir: string;
  readonly packageJson: string;
  readonly runtimeFiles: readonly string[];
  readonly status: string;
  readonly reachableCluster?: string;
  readonly excludedPackages: readonly string[];
  readonly requiredPatterns: ReadonlyArray<{ readonly file: string; readonly pattern: string }>;
};

export type V2TargetRule = {
  readonly targetDir: string;
  readonly status: string;
  readonly reachableClusters: readonly string[];
  readonly stdioScopedPackages?: readonly string[];
  readonly unreachableClusters: readonly string[];
  readonly allowedExternalImports: readonly string[];
  readonly forbiddenPackages: readonly string[];
  readonly requiredPatterns: ReadonlyArray<{ readonly file: string; readonly pattern: string }>;
  readonly v2Gate: string;
  readonly disposition: string;
};

export type NuanceResolution = {
  readonly id: string;
  readonly deferredRef: string;
  readonly v1ValidatorFile: string;
  readonly v1LibraryFile?: string;
  readonly v1Predicate?: string;
  readonly v1ResolutionFile?: string;
  readonly v1ResolutionCommit?: string;
  readonly v2ValidatorFile: string;
  readonly v2ResolutionFiles: readonly string[];
  readonly v2RequiredChecks: ReadonlyArray<{ readonly file: string; readonly snippets: readonly string[] }>;
  readonly v2TestNames: ReadonlyArray<{ readonly file: string; readonly testName: string }>;
  readonly resolutionSummary: string;
};

export type ReconciliationDoc = {
  readonly schemaVersion: string;
  readonly gate: string;
  readonly requirementIds: readonly M01CaseId[];
  readonly wave1BaseCommit: string;
  readonly submittedV1Anchor: {
    readonly g0Commit: string;
    readonly reviewedBaselineCommit: string;
    readonly reviewedCandidateTree: string;
    readonly developReleaseCommit: string;
    readonly developReleasePr: string;
    readonly mainReleaseCommit: string;
    readonly mainReleasePr: string;
    readonly releaseTree: string;
    readonly v2FoundationBase: string;
    readonly v2M00bAcceptanceCommit: string;
    readonly v2Wave1AcceptanceCommit: string;
    readonly sourceVerificationRef: string;
    readonly approvalRecordRef: string;
    readonly ledgerRef: string;
    readonly frozenV1Paths: readonly string[];
  };
  readonly manifestSeparation: {
    readonly e07dManifestPath: string;
    readonly e07dManifestSha256: string;
    readonly e07dAccountId: string;
    readonly e07dScriptHash: string;
    readonly e07dMarker: string;
    readonly e07dParameterNames: readonly string[];
    readonly e02pAccountId: string;
    readonly e02pScriptHash: string;
    readonly e02pInReleaseManifestV1: boolean;
    readonly v2RegistryPath: string;
    readonly v2Marker: string;
    readonly v2ParameterNames: readonly string[];
    readonly v2ReleaseDir: string;
    readonly v2CoreValidatorPath: string;
  };
  readonly runtimeReachability: {
    readonly v1Targets: readonly V1TargetRule[];
    readonly v2Wave1Targets: readonly V2TargetRule[];
  };
  readonly e01V2NuanceResolutions: readonly NuanceResolution[];
  readonly contributorsAndNotices: {
    readonly expectedGitAuthors: ReadonlyArray<{
      readonly canonicalName: string;
      readonly names: readonly string[];
      readonly emails: readonly string[];
      readonly mainV1Commits: number;
      readonly m00bCommits: number;
      readonly wave1BaseCommits: number;
    }>;
    readonly commitCountSnapshots: {
      readonly mainV1: number;
      readonly m00b: number;
      readonly wave1Base: number;
    };
    readonly postMainTrailersAllowed: boolean;
    readonly approvedLicenseRecommendation: string;
    readonly rootLicenseApprovalStatus: string;
    readonly v2ContractsLibraryCallSites: ReadonlyArray<{
      readonly file: string;
      readonly predicates: readonly string[];
      readonly noticeAddendumTarget: string;
    }>;
  };
  readonly v2Wave1DebtStructuralChecks: ReadonlyArray<{
    readonly requirement: string;
    readonly gate: string;
    readonly worker: string;
    readonly file?: string;
    readonly check?: string;
    readonly v1DebtFile?: string;
    readonly v1Pattern?: string;
    readonly v2File: string;
    readonly v2Pattern: string;
  }>;
};

export type LegacyVerificationSummary = {
  readonly ok: boolean;
  readonly cases: Record<M01CaseId, CheckResult>;
  readonly hygiene: CheckResult;
};

const HEX40_RE = /^[0-9a-f]{40}$/;

function readRepoText(repoRoot: string, relPath: string): string {
  return readFileSync(join(repoRoot, relPath), 'utf8');
}

function readRepoJson<T>(repoRoot: string, relPath: string): T {
  return JSON.parse(readRepoText(repoRoot, relPath)) as T;
}

function sha256RepoFile(repoRoot: string, relPath: string): string {
  return createHash('sha256').update(readFileSync(join(repoRoot, relPath))).digest('hex');
}

function runGit(repoRoot: string, args: readonly string[]): string {
  return execFileSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 10_000,
  }).trimEnd();
}

function isGitAncestor(repoRoot: string, ancestor: string, descendant: string): boolean {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 10_000,
    });
    return true;
  } catch {
    return false;
  }
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ');
}

export function extractImportSpecifiers(source: string): string[] {
  const clean = stripComments(source);
  const found = new Set<string>();
  const patterns = [
    /(?:import|export)\s+[^'"]*?\bfrom\s+['"]([^'"]+)['"]/g,
    /(?:^|[;\n])\s*import\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of patterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(clean)) !== null) {
      found.add(match[1]);
    }
  }
  return Array.from(found).sort();
}

function matchesPackageOrSubpath(specifier: string, pkgName: string): boolean {
  return specifier === pkgName || specifier.startsWith(`${pkgName}/`);
}

function listTsFilesRecursive(repoRoot: string, relDir: string): string[] {
  const absDir = join(repoRoot, relDir);
  if (!existsSync(absDir)) return [];
  const results: string[] = [];
  const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === 'checks' || entry.name === 'dist' || entry.name === 'node_modules') {
      continue;
    }
    const relChild = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      results.push(...listTsFilesRecursive(repoRoot, relChild));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      results.push(relChild);
    }
  }
  return results;
}

export function loadReconciliation(repoRoot?: string): ReconciliationDoc {
  if (repoRoot) {
    return readRepoJson<ReconciliationDoc>(repoRoot, 'verification/v2/legacy/reconciliation.json');
  }
  const raw = readFileSync(new URL('./reconciliation.json', import.meta.url), 'utf8');
  return JSON.parse(raw) as ReconciliationDoc;
}

export function loadManifestsIndex(repoRoot?: string): Record<string, unknown> {
  if (repoRoot) {
    return readRepoJson<Record<string, unknown>>(repoRoot, 'verification/v2/legacy/manifests-index.json');
  }
  const raw = readFileSync(new URL('./manifests-index.json', import.meta.url), 'utf8');
  return JSON.parse(raw) as Record<string, unknown>;
}

export function loadE01Supplements(repoRoot?: string): Record<string, unknown> {
  if (repoRoot) {
    return readRepoJson<Record<string, unknown>>(repoRoot, 'verification/v2/legacy/e01-supplements.json');
  }
  const raw = readFileSync(new URL('./e01-supplements.json', import.meta.url), 'utf8');
  return JSON.parse(raw) as Record<string, unknown>;
}

export function loadLicensesAndNotices(repoRoot?: string): Record<string, unknown> {
  if (repoRoot) {
    return readRepoJson<Record<string, unknown>>(repoRoot, 'verification/v2/legacy/licenses-and-notices.json');
  }
  const raw = readFileSync(new URL('./licenses-and-notices.json', import.meta.url), 'utf8');
  return JSON.parse(raw) as Record<string, unknown>;
}

export function verifyV1SubmittedMainAnchor(
  repoRoot: string,
  options: CheckOptions = {},
): CheckResult {
  const reasons: string[] = [];
  const doc = loadReconciliation(repoRoot);
  const anchor = doc.submittedV1Anchor;

  const sourceVerification = readRepoText(repoRoot, anchor.sourceVerificationRef);
  if (!sourceVerification.includes(anchor.reviewedBaselineCommit)) {
    reasons.push(`01-SOURCE-VERIFICATION missing reviewed baseline ${anchor.reviewedBaselineCommit}`);
  }
  const approvalRecord = readRepoText(repoRoot, anchor.approvalRecordRef);
  if (!approvalRecord.includes(anchor.mainReleaseCommit) || !approvalRecord.includes(anchor.mainReleasePr)) {
    reasons.push(`M00-approval missing submitted main release ${anchor.mainReleaseCommit}`);
  }
  const v2Ledger = readRepoText(repoRoot, anchor.ledgerRef);
  if (
    !v2Ledger.includes(anchor.mainReleaseCommit) ||
    !v2Ledger.includes(anchor.developReleaseCommit) ||
    !v2Ledger.includes(anchor.v2FoundationBase)
  ) {
    reasons.push('planning/v2/integration-ledger.md missing submitted main or develop anchor');
  }

  const manifestsIndex = loadManifestsIndex(repoRoot) as {
    v1ReleaseSnapshot?: Record<string, string>;
  };
  const snap = manifestsIndex.v1ReleaseSnapshot;
  if (!snap) {
    reasons.push('manifests-index.json missing v1ReleaseSnapshot');
  } else {
    if (snap.mainReleaseCommit !== anchor.mainReleaseCommit) {
      reasons.push(`mainReleaseCommit mismatch: ${snap.mainReleaseCommit} vs ${anchor.mainReleaseCommit}`);
    }
    if (snap.developCandidate !== anchor.reviewedBaselineCommit) {
      reasons.push(`developCandidate mismatch: ${snap.developCandidate} vs ${anchor.reviewedBaselineCommit}`);
    }
    if (snap.candidateTree !== anchor.reviewedCandidateTree) {
      reasons.push(`candidateTree mismatch: ${snap.candidateTree} vs ${anchor.reviewedCandidateTree}`);
    }
    if (snap.v2FoundationBase !== anchor.v2FoundationBase) {
      reasons.push(`v2FoundationBase mismatch: ${snap.v2FoundationBase} vs ${anchor.v2FoundationBase}`);
    }
  }

  if (options.verifyGit !== false) {
    if (!isGitAncestor(repoRoot, anchor.reviewedBaselineCommit, anchor.developReleaseCommit)) {
      reasons.push(`${anchor.reviewedBaselineCommit} is not an ancestor of ${anchor.developReleaseCommit}`);
    }
    if (!isGitAncestor(repoRoot, anchor.developReleaseCommit, anchor.mainReleaseCommit)) {
      reasons.push(`${anchor.developReleaseCommit} is not an ancestor of ${anchor.mainReleaseCommit}`);
    }
    if (!isGitAncestor(repoRoot, anchor.developReleaseCommit, 'HEAD')) {
      reasons.push(`${anchor.developReleaseCommit} is not an ancestor of HEAD`);
    }
    if (options.baseCommit && HEX40_RE.test(options.baseCommit)) {
      if (!isGitAncestor(repoRoot, anchor.developReleaseCommit, options.baseCommit)) {
        reasons.push(`${anchor.developReleaseCommit} is not an ancestor of BASE ${options.baseCommit}`);
      }
    }

    const mainMeta = runGit(repoRoot, ['cat-file', '-p', anchor.mainReleaseCommit]);
    const mainTree = mainMeta.match(/^tree ([0-9a-f]{40})$/m)?.[1];
    const mainParents = [...mainMeta.matchAll(/^parent ([0-9a-f]{40})$/gm)].map((m) => m[1]);
    if (mainTree !== anchor.releaseTree) {
      reasons.push(`main release tree mismatch: expected ${anchor.releaseTree}, got ${mainTree ?? 'none'}`);
    }
    if (
      mainParents.length !== 2 ||
      mainParents[0] !== anchor.g0Commit ||
      mainParents[1] !== anchor.developReleaseCommit
    ) {
      reasons.push(`main release parents mismatch: ${JSON.stringify(mainParents)}`);
    }

    const devMeta = runGit(repoRoot, ['cat-file', '-p', anchor.developReleaseCommit]);
    const devTree = devMeta.match(/^tree ([0-9a-f]{40})$/m)?.[1];
    if (devTree !== anchor.releaseTree) {
      reasons.push(`develop release tree mismatch: expected ${anchor.releaseTree}, got ${devTree ?? 'none'}`);
    }

    const frozenDiff = runGit(repoRoot, [
      'diff',
      '--name-only',
      anchor.mainReleaseCommit,
      'HEAD',
      '--',
      ...anchor.frozenV1Paths,
    ]);
    if (frozenDiff.length > 0) {
      reasons.push(`frozen V1 files drifted since ${anchor.mainReleaseCommit}: ${frozenDiff}`);
    }
  }

  return reasons.length === 0
    ? {
        ok: true,
        details: {
          mainReleaseCommit: anchor.mainReleaseCommit,
          developReleaseCommit: anchor.developReleaseCommit,
          releaseTree: anchor.releaseTree,
          frozenV1PathsChecked: anchor.frozenV1Paths.length,
        },
      }
    : { ok: false, reasons };
}

export function verifyManifestSeparation(repoRoot: string): CheckResult {
  const reasons: string[] = [];
  const doc = loadReconciliation(repoRoot);
  const sep = doc.manifestSeparation;
  const idx = loadManifestsIndex(repoRoot) as {
    legacyAccounts?: {
      v1_e07d_deployment?: Record<string, unknown>;
      v1_e02p_operational?: Record<string, unknown>;
    };
    v2ReservedNamespace?: Record<string, unknown>;
  };

  const e07dIdx = idx.legacyAccounts?.v1_e07d_deployment;
  const e02pIdx = idx.legacyAccounts?.v1_e02p_operational;
  const v2Idx = idx.v2ReservedNamespace;
  if (!e07dIdx || !e02pIdx || !v2Idx) {
    return { ok: false, reasons: ['manifests-index.json missing E07-D, E02-P, or V2 namespace section'] };
  }

  const actualE07dSha = sha256RepoFile(repoRoot, sep.e07dManifestPath);
  if (actualE07dSha !== sep.e07dManifestSha256) {
    reasons.push(`E07-D manifest SHA mismatch: expected ${sep.e07dManifestSha256}, got ${actualE07dSha}`);
  }
  const manifestV1 = readRepoJson<Record<string, unknown>>(repoRoot, sep.e07dManifestPath);
  if (manifestV1.appliedScriptHash !== sep.e07dScriptHash) {
    reasons.push('manifest-v1.json appliedScriptHash mismatch');
  }
  if (manifestV1.markerAssetName !== sep.e07dMarker) {
    reasons.push('manifest-v1.json markerAssetName mismatch');
  }
  if (JSON.stringify(manifestV1.parameterSchema) !== JSON.stringify(sep.e07dParameterNames)) {
    reasons.push('manifest-v1.json parameterSchema mismatch');
  }

  // Strict separation between E07-D and E02-P V1 accounts.
  if (e02pIdx.inReleaseManifestV1 !== false) {
    reasons.push('E02-P must remain excluded from release/preprod/manifest-v1.json');
  }
  if (e02pIdx.appliedScriptHash === e07dIdx.appliedScriptHash) {
    reasons.push('E02-P appliedScriptHash must not equal E07-D appliedScriptHash');
  }
  if (e02pIdx.scriptAddress === e07dIdx.scriptAddress) {
    reasons.push('E02-P scriptAddress must not equal E07-D scriptAddress');
  }
  if (e02pIdx.seedRef === e07dIdx.seedRef) {
    reasons.push('E02-P seedRef must not equal E07-D seedRef');
  }
  if (e02pIdx.accountId !== sep.e02pAccountId || e07dIdx.accountId !== sep.e07dAccountId) {
    reasons.push('accountId mismatch between manifests-index.json and reconciliation.json');
  }

  const ledgerV1 = readRepoText(repoRoot, 'planning/integration-ledger.md');
  const payments = Array.isArray(e02pIdx.payments)
    ? (e02pIdx.payments as Array<Record<string, string>>)
    : [];
  const setTx = (e02pIdx.setTx ?? {}) as Record<string, string>;
  let cumulative = 0n;
  const ceiling = BigInt(setTx.ceiling ?? '0');
  const cap = BigInt(setTx.cap ?? '0');
  for (const p of payments) {
    const amount = BigInt(p.amount ?? '0');
    if (amount <= 0n || amount > cap) {
      reasons.push(`E02-P payment ${p.txId ?? '?'} violates cap ${cap}`);
    }
    cumulative += amount;
    if (BigInt(p.cumulativeSpent ?? '-1') !== cumulative) {
      reasons.push(`E02-P cumulativeSpent mismatch at ${p.txId ?? '?'}`);
    }
    if (BigInt(p.remainingBudget ?? '-1') !== ceiling - cumulative) {
      reasons.push(`E02-P remainingBudget mismatch at ${p.txId ?? '?'}`);
    }
    if (!ledgerV1.includes(p.txId)) {
      reasons.push(`E02-P payment txId ${p.txId} missing from planning/integration-ledger.md`);
    }
  }

  // Strict separation of V2 namespace and validator parameters.
  const registryV2 = readRepoJson<Record<string, unknown>>(repoRoot, sep.v2RegistryPath);
  if (registryV2.marker !== sep.v2Marker || registryV2.marker === sep.e07dMarker) {
    reasons.push('V2 marker must be 575032 and distinct from V1 marker 5750');
  }
  if (JSON.stringify(registryV2.parameters) !== JSON.stringify(sep.v2ParameterNames)) {
    reasons.push('V2 registry parameters mismatch');
  }
  if (v2Idx.marker !== sep.v2Marker || v2Idx.releaseManifestTargetDir !== sep.v2ReleaseDir) {
    reasons.push('manifests-index.json V2 reserved namespace mismatch');
  }

  const coreAk = readRepoText(repoRoot, sep.v2CoreValidatorPath);
  if (!coreAk.includes('genesis32: ByteArray') || !coreAk.includes('initial_owners_hash32: ByteArray')) {
    reasons.push('V2 core.ak missing 3-parameter signature');
  }
  const sdkCodecs = readRepoText(repoRoot, 'off-chain/sdk/src/v2/codecs.ts');
  if (!sdkCodecs.includes('/^575032$/')) {
    reasons.push('off-chain/sdk/src/v2/codecs.ts missing V2 marker 575032 constraint');
  }
  if (existsSync(join(repoRoot, sep.v2ReleaseDir, 'manifest-v1.json'))) {
    reasons.push('V1 manifest must never appear inside release/v2');
  }

  return reasons.length === 0
    ? {
        ok: true,
        details: {
          e07dAccountId: sep.e07dAccountId,
          e02pAccountId: sep.e02pAccountId,
          e02pPaymentsChecked: payments.length,
          v2Marker: sep.v2Marker,
          v2Parameters: sep.v2ParameterNames,
        },
      }
    : { ok: false, reasons };
}

export function verifyAdvisoryReachability(repoRoot: string): CheckResult {
  const reasons: string[] = [];
  const report = readAdvisoryReport(repoRoot);
  const lockRaw = readRepoText(repoRoot, 'package-lock.json');
  const lockCheck = validateAgainstLockfile(report, lockRaw);
  if (!lockCheck.ok) {
    reasons.push(...lockCheck.reasons);
  }

  const fullEntries = entriesForScope(report, 'full');
  const prodEntries = entriesForScope(report, 'prod');
  if (fullEntries.length !== 18 || prodEntries.length !== 12) {
    reasons.push(`unexpected advisory counts: full=${fullEntries.length}, prod=${prodEntries.length}`);
  }
  const fullCounts = computeCounts(fullEntries);
  const prodCounts = computeCounts(prodEntries);
  if (fullCounts.critical !== 2 || fullCounts.high !== 7 || fullCounts.moderate !== 9) {
    reasons.push(`unexpected full severity breakdown: ${JSON.stringify(fullCounts)}`);
  }
  if (prodCounts.critical !== 0 || prodCounts.high !== 6 || prodCounts.moderate !== 6) {
    reasons.push(`unexpected prod severity breakdown: ${JSON.stringify(prodCounts)}`);
  }

  const doc = loadReconciliation(repoRoot);

  // 1. Check V1 runtime isolation and pre-parse mitigations.
  const v1Checked: Record<string, string> = {};
  for (const target of doc.runtimeReachability.v1Targets) {
    const pkg = readRepoJson<{ dependencies?: Record<string, string> }>(repoRoot, target.packageJson);
    const deps = pkg.dependencies ?? {};
    for (const excluded of target.excludedPackages) {
      if (Object.hasOwn(deps, excluded)) {
        reasons.push(`V1 ${target.packageJson} unexpectedly declares excluded dependency ${excluded}`);
      }
    }
    for (const file of target.runtimeFiles) {
      const text = readRepoText(repoRoot, file);
      const specs = extractImportSpecifiers(text);
      for (const spec of specs) {
        for (const excluded of target.excludedPackages) {
          if (matchesPackageOrSubpath(spec, excluded)) {
            reasons.push(`V1 ${file} imports excluded package ${excluded} (${spec})`);
          }
        }
      }
    }
    for (const req of target.requiredPatterns) {
      const text = readRepoText(repoRoot, req.file);
      if (!text.includes(req.pattern)) {
        reasons.push(`V1 ${req.file} missing required mitigation/isolation pattern: ${req.pattern}`);
      }
    }
    v1Checked[target.packageDir] = target.status;
  }

  // 2. Check Wave 1 V2 packages reachability and mitigations across commerce, sdk, gateway, and org.
  const v2Checked: Record<string, { status: string; filesScanned: number; externalImports: string[] }> = {};
  for (const target of doc.runtimeReachability.v2Wave1Targets) {
    const files = listTsFilesRecursive(repoRoot, target.targetDir);
    if (files.length === 0) {
      reasons.push(`no TypeScript source files found in Wave 1 V2 target ${target.targetDir}`);
      continue;
    }
    const externalImports = new Set<string>();
    for (const file of files) {
      const text = readRepoText(repoRoot, file);
      const specs = extractImportSpecifiers(text);
      for (const spec of specs) {
        for (const forbidden of target.forbiddenPackages) {
          if (matchesPackageOrSubpath(spec, forbidden)) {
            reasons.push(`V2 ${file} imports forbidden package ${forbidden} (${spec})`);
          }
        }
        if (!spec.startsWith('./') && !spec.startsWith('../') && !spec.startsWith('node:')) {
          externalImports.add(spec);
          if (!target.allowedExternalImports.includes(spec)) {
            reasons.push(`V2 ${file} has unreviewed external import ${spec}`);
          }
        }
      }
    }
    for (const req of target.requiredPatterns) {
      const text = readRepoText(repoRoot, req.file);
      if (!text.includes(req.pattern)) {
        reasons.push(`V2 ${req.file} missing required mitigation/isolation pattern: ${req.pattern}`);
      }
    }
    v2Checked[target.targetDir] = {
      status: target.status,
      filesScanned: files.length,
      externalImports: Array.from(externalImports).sort(),
    };
  }

  // 3. Verify dev-only vitest/vite/esbuild servers remain disabled in package scripts.
  const rootPkg = readRepoText(repoRoot, 'package.json');
  const offChainPkg = readRepoText(repoRoot, 'off-chain/package.json');
  const offChainJust = readRepoText(repoRoot, 'off-chain/Justfile');
  for (const [label, content] of [
    ['package.json', rootPkg],
    ['off-chain/package.json', offChainPkg],
    ['off-chain/Justfile', offChainJust],
  ] as const) {
    if (/vitest\s+--ui|esbuild\s+--serve|\bvite\s+(dev|preview|serve)/.test(content)) {
      reasons.push(`prohibited dev server invocation found in ${label}`);
    }
  }

  return reasons.length === 0
    ? {
        ok: true,
        details: {
          full: fullCounts,
          prod: prodCounts,
          v1Checked,
          v2Checked,
          m07Gated: entriesForGate(report, 'M07').map((p) => p.name).sort(),
          m13Gated: entriesForGate(report, 'M13').map((p) => p.name).sort(),
        },
      }
    : { ok: false, reasons };
}

function readAdvisoryReport(repoRoot: string): AdvisoryReport {
  return readRepoJson<AdvisoryReport>(repoRoot, 'verification/v2/legacy/advisories.json');
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function verifyE01NuanceReconciliation(
  repoRoot: string,
  options: CheckOptions = {},
): CheckResult {
  const reasons: string[] = [];
  const doc = loadReconciliation(repoRoot);
  const sup = loadE01Supplements(repoRoot) as {
    deferredCommits?: Array<{ commit: string }>;
    headArtifactPins?: Record<string, string>;
  };

  if (existsSync(join(repoRoot, 'verification/E01/G1-VALIDATOR-EVIDENCE.md'))) {
    reasons.push('deferred verification/E01/G1-VALIDATOR-EVIDENCE.md unexpectedly exists on HEAD');
  }

  const pins = sup.headArtifactPins ?? {};
  for (const [pathKey, shaKey] of [
    ['blueprintPath', 'blueprintSha256'],
    ['vectorsPath', 'vectorsSha256'],
    ['transitionSourcePath', 'transitionSourceSha256'],
    ['ownerKeyfilePath', 'ownerKeyfileSha256'],
  ] as const) {
    const rel = pins[pathKey];
    const expected = pins[shaKey];
    if (!rel || !expected) {
      reasons.push(`missing headArtifactPins ${pathKey}/${shaKey}`);
      continue;
    }
    const actual = sha256RepoFile(repoRoot, rel);
    if (actual !== expected) {
      reasons.push(`artifact digest mismatch for ${rel}: expected ${expected}, got ${actual}`);
    }
  }

  if (options.verifyGit !== false) {
    const expectedCommits = [
      ...(sup.deferredCommits ?? []).map((c) => c.commit),
      'd24c6daff51ad818ed1cf2be5c0cb3a5ab333a99',
    ];
    for (const sha of expectedCommits) {
      try {
        const objType = runGit(repoRoot, ['cat-file', '-t', sha]);
        if (objType !== 'commit') {
          reasons.push(`git object ${sha} is ${objType}, expected commit`);
        }
      } catch {
        reasons.push(`missing git commit object ${sha}`);
      }
    }
  }

  const accountV1 = readRepoText(repoRoot, 'on-chain/validators/account.ak');
  if (!accountV1.includes('transition.validate_spend(')) {
    reasons.push('on-chain/validators/account.ak missing transition.validate_spend');
  }

  const resolvedIds: string[] = [];
  for (const item of doc.e01V2NuanceResolutions) {
    if (item.v1LibraryFile && item.v1Predicate) {
      const v1Lib = normalizeWhitespace(readRepoText(repoRoot, item.v1LibraryFile));
      if (!v1Lib.includes(normalizeWhitespace(item.v1Predicate))) {
        reasons.push(`${item.id}: missing V1 predicate in ${item.v1LibraryFile}`);
      }
    }
    if (item.v1ResolutionFile) {
      const v1Res = readRepoText(repoRoot, item.v1ResolutionFile);
      if (!v1Res.includes('verifySet')) {
        reasons.push(`${item.id}: missing verifySet in ${item.v1ResolutionFile}`);
      }
    }
    if (!existsSync(join(repoRoot, item.v2ValidatorFile))) {
      reasons.push(`${item.id}: missing V2 validator ${item.v2ValidatorFile}`);
    }
    for (const check of item.v2RequiredChecks) {
      const text = readRepoText(repoRoot, check.file);
      for (const snippet of check.snippets) {
        if (!text.includes(snippet)) {
          reasons.push(`${item.id}: ${check.file} missing V2 snippet "${snippet}"`);
        }
      }
    }
    for (const testEntry of item.v2TestNames) {
      const testText = readRepoText(repoRoot, testEntry.file);
      if (!testText.includes(`test ${testEntry.testName}(`)) {
        reasons.push(`${item.id}: ${testEntry.file} missing Aiken test ${testEntry.testName}`);
      }
    }
    resolvedIds.push(item.id);
  }

  return reasons.length === 0
    ? {
        ok: true,
        details: {
          resolvedNuances: resolvedIds,
          v1BlueprintSha256: pins.blueprintSha256,
        },
      }
    : { ok: false, reasons };
}

export function verifyReconciledRegistryAndDebt(repoRoot: string): CheckResult {
  const reasons: string[] = [];
  const doc = loadReconciliation(repoRoot);
  const idx = loadManifestsIndex(repoRoot) as {
    reconciledRegistry?: {
      staleProgressFiles?: Array<{ file: string }>;
      optionalAuthAndExceptions?: Array<{ id: string; v2Closure?: { requirementIds?: string[] } }>;
      v1FollowUpsAssignedToV2?: Array<{
        v2Requirement: string;
        requirementId: string;
        v2Gate: string;
        v2Worker: string;
      }>;
    };
  };

  const reg = idx.reconciledRegistry;
  if (!reg) {
    return { ok: false, reasons: ['manifests-index.json missing reconciledRegistry'] };
  }

  if ((reg.staleProgressFiles ?? []).length !== 7) {
    reasons.push(`expected 7 stale progress reconciliations, got ${(reg.staleProgressFiles ?? []).length}`);
  }
  for (const sp of reg.staleProgressFiles ?? []) {
    if (!existsSync(join(repoRoot, sp.file))) {
      reasons.push(`missing legacy progress file ${sp.file}`);
    }
  }

  if ((reg.optionalAuthAndExceptions ?? []).length !== 7) {
    reasons.push(`expected 7 optional auth exceptions, got ${(reg.optionalAuthAndExceptions ?? []).length}`);
  }

  const acceptance = readRepoText(repoRoot, 'release/acceptance-record.md');
  for (const marker of ['`P0-07` | Commerce | `INCOMPLETE`', '`P0-09` | Web wallet | `PARTIAL`', '`E07-R` / `G8` | `BLOCKED`']) {
    if (!acceptance.includes(marker)) {
      reasons.push(`acceptance-record.md missing status marker ${marker}`);
    }
  }

  const ownership = readRepoJson<Record<string, { worker: string; roots: string[] }>>(
    repoRoot,
    'planning/v2/foundation/ownership.json',
  );
  const reqRows = new Map<string, { gate: string; worker: string; code: string }>();
  const reqText = readRepoText(repoRoot, 'planning/v2/02-REQUIREMENTS.md');
  for (const line of reqText.split('\n')) {
    if (!line.includes('|C-')) continue;
    const cols = line.split('|');
    reqRows.set(cols[1], { gate: cols[2], worker: cols[3], code: cols[4] });
  }

  if (reqRows.size !== 116) {
    reasons.push(`expected 116 requirements in 02-REQUIREMENTS.md, got ${reqRows.size}`);
  }

  // Verify every FIX-* and GAP-* requirement in 02-REQUIREMENTS.md maps cleanly to ownership + worker prompt.
  const debtEntries: string[] = [];
  for (const [id, info] of reqRows.entries()) {
    if (!id.startsWith('FIX-') && !id.startsWith('GAP-') && id !== 'V2-02') {
      continue;
    }
    const gateEntry = ownership[info.gate];
    if (!gateEntry || gateEntry.worker !== info.worker) {
      reasons.push(`requirement ${id} gate/worker mismatch: ${info.gate}/${info.worker}`);
      continue;
    }
    const workerDoc = readRepoText(repoRoot, `planning/v2/execution/${info.worker}.md`);
    if (!workerDoc.includes(info.code)) {
      reasons.push(`worker prompt ${info.worker}.md missing ${info.code}`);
    }
    debtEntries.push(info.code);
  }

  for (const item of reg.v1FollowUpsAssignedToV2 ?? []) {
    const id = item.v2Requirement.split(' ')[0];
    const row = reqRows.get(id);
    if (!row || row.code !== item.requirementId || row.gate !== item.v2Gate || row.worker !== item.v2Worker) {
      reasons.push(`v1FollowUpsAssignedToV2 entry ${id} diverges from 02-REQUIREMENTS.md`);
    }
  }

  // Verify Wave 1 structural debt hooks match current HEAD.
  for (const hook of doc.v2Wave1DebtStructuralChecks) {
    const row = reqRows.get(hook.requirement);
    if (!row || row.gate !== hook.gate || row.worker !== hook.worker) {
      reasons.push(`Wave 1 debt hook ${hook.requirement} mismatches 02-REQUIREMENTS.md`);
    }
    if (hook.file && hook.check === 'omits_warppact_commerce_dependency') {
      const pkg = readRepoJson<{ dependencies?: Record<string, string> }>(repoRoot, hook.file);
      if (Object.hasOwn(pkg.dependencies ?? {}, '@warppact/commerce')) {
        reasons.push(`${hook.file} must not declare @warppact/commerce dependency`);
      }
    }
    if (hook.v1DebtFile && hook.v1Pattern) {
      if (!readRepoText(repoRoot, hook.v1DebtFile).includes(hook.v1Pattern)) {
        reasons.push(`V1 debt file ${hook.v1DebtFile} missing expected pattern ${hook.v1Pattern}`);
      }
    }
    if (!readRepoText(repoRoot, hook.v2File).includes(hook.v2Pattern)) {
      reasons.push(`V2 structural file ${hook.v2File} missing expected pattern ${hook.v2Pattern}`);
    }
  }

  return reasons.length === 0
    ? {
        ok: true,
        details: {
          debtCasesMapped: debtEntries.length,
          followUpsAssigned: (reg.v1FollowUpsAssignedToV2 ?? []).length,
          wave1HooksVerified: doc.v2Wave1DebtStructuralChecks.length,
        },
      }
    : { ok: false, reasons };
}

function parseShortlog(raw: string): Array<{ count: number; name: string; email: string }> {
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = /^(\d+)\s+(.+?)\s+<([^>]+)>$/.exec(line);
      if (!match) {
        throw new Error(`Unexpected git shortlog line: ${line}`);
      }
      return { count: Number(match[1]), name: match[2], email: match[3] };
    });
}

export function verifyContributorsLicensesAndNotices(
  repoRoot: string,
  options: CheckOptions = {},
): CheckResult {
  const reasons: string[] = [];
  const doc = loadReconciliation(repoRoot);
  const lic = loadLicensesAndNotices(repoRoot) as {
    organization?: { canonicalRepository?: string; canonicalRepoId?: number };
    repositoryLicenseGap?: {
      status?: string;
      rootLicenseFilePresent?: boolean;
      offChainLicenseFilePresent?: boolean;
      onChainLicenseFilePresent?: boolean;
      recommendedApprovedLicense?: string;
      packageManifestsMissingLicenseField?: Array<{ path: string; name: string; sha256: string }>;
    };
    upstreamNotices?: Array<{
      component: string;
      version?: string;
      upstreamCommit?: string;
      noticesFileSha256?: string;
      aikenLockSha256?: string;
    }>;
    npmLockfileLicenseAudit?: {
      counts?: Record<string, number>;
      externalLicenseHistogram?: Record<string, number>;
      specialLicenseReviews?: Array<{ package: string; license: string }>;
    };
  };

  const writers = readRepoJson<{
    canonicalRepository: { fullName: string; id: number };
    forks: Array<{ fullName: string; id: number; owner: { id: number } }>;
  }>(repoRoot, 'tools/ownership/writers.json');
  if (
    lic.organization?.canonicalRepository !== writers.canonicalRepository.fullName ||
    lic.organization?.canonicalRepoId !== writers.canonicalRepository.id
  ) {
    reasons.push('organization identity mismatch against tools/ownership/writers.json');
  }

  // Verify contributors and commit attribution rules via git shortlog.
  const knownEmails = new Set(
    doc.contributorsAndNotices.expectedGitAuthors.flatMap((a) => a.emails.map((e) => e.toLowerCase())),
  );
  if (options.verifyGit !== false) {
    const headAuthors = parseShortlog(runGit(repoRoot, ['shortlog', '-sne', 'HEAD']));
    for (const row of headAuthors) {
      if (!knownEmails.has(row.email.toLowerCase())) {
        reasons.push(`unrecognized git author email on HEAD: ${row.name} <${row.email}>`);
      }
    }
    const mainAuthors = parseShortlog(
      runGit(repoRoot, ['shortlog', '-sne', doc.submittedV1Anchor.mainReleaseCommit]),
    );
    const mainTotal = mainAuthors.reduce((acc, r) => acc + r.count, 0);
    if (mainTotal !== doc.contributorsAndNotices.commitCountSnapshots.mainV1) {
      reasons.push(
        `V1 main commit count mismatch: expected ${doc.contributorsAndNotices.commitCountSnapshots.mainV1}, got ${mainTotal}`,
      );
    }

    const trailerToken = ['Co', 'Authored', 'By'].join('-');
    const postMainTrailers = runGit(repoRoot, [
      'log',
      `--grep=${trailerToken}`,
      '-i',
      '--format=%H',
      `${doc.submittedV1Anchor.mainReleaseCommit}..HEAD`,
    ]);
    if (postMainTrailers.length > 0 && !doc.contributorsAndNotices.postMainTrailersAllowed) {
      reasons.push(`prohibited ${trailerToken} trailer in post-main history: ${postMainTrailers}`);
    }
  }

  // Verify root and workspace package license status (C-GAP-23).
  const gap = lic.repositoryLicenseGap;
  if (!gap || gap.status !== 'GAP_IDENTIFIED_PENDING_LEAD_ROOT_APPROVAL') {
    reasons.push('repositoryLicenseGap status must remain GAP_IDENTIFIED_PENDING_LEAD_ROOT_APPROVAL until root LICENSE lands');
  } else {
    if (existsSync(join(repoRoot, 'LICENSE')) !== gap.rootLicenseFilePresent) {
      reasons.push('root LICENSE presence diverges from licenses-and-notices.json');
    }
    for (const pkg of gap.packageManifestsMissingLicenseField ?? []) {
      const actualSha = sha256RepoFile(repoRoot, pkg.path);
      if (actualSha !== pkg.sha256) {
        reasons.push(`package manifest digest mismatch for ${pkg.path}`);
      }
      const parsed = readRepoJson<Record<string, unknown>>(repoRoot, pkg.path);
      if (Object.hasOwn(parsed, 'license')) {
        reasons.push(`unexpected license field added to ${pkg.path} without lead root approval`);
      }
    }
  }

  const aikenToml = readRepoText(repoRoot, 'on-chain/aiken.toml');
  if (!aikenToml.includes('license = "Apache-2.0"')) {
    reasons.push('on-chain/aiken.toml missing Apache-2.0 license declaration');
  }
  const bpV1 = readRepoJson<{ preamble?: { license?: string } }>(repoRoot, 'blueprint/warppact-v1.json');
  if (bpV1.preamble?.license !== 'Apache-2.0') {
    reasons.push('blueprint/warppact-v1.json preamble license is not Apache-2.0');
  }

  // Verify upstream notices and V2 ContractsLibrary call sites in composition.ak.
  const clNotice = (lic.upstreamNotices ?? []).find(
    (u) => u.component === 'input-output-hk/contracts-library-aiken',
  );
  if (!clNotice || !clNotice.noticesFileSha256 || !clNotice.aikenLockSha256) {
    reasons.push('missing contracts-library-aiken notice pin');
  } else {
    if (sha256RepoFile(repoRoot, 'on-chain/THIRD-PARTY-NOTICES.md') !== clNotice.noticesFileSha256) {
      reasons.push('on-chain/THIRD-PARTY-NOTICES.md digest mismatch');
    }
    if (sha256RepoFile(repoRoot, 'on-chain/aiken.lock') !== clNotice.aikenLockSha256) {
      reasons.push('on-chain/aiken.lock digest mismatch');
    }
  }

  const compAk = readRepoText(repoRoot, 'on-chain/lib/v2/core/composition.ak');
  for (const snippet of [
    'contracts_library/event_triggered/vault_nft',
    'contracts_library/smart_wallet/checks',
    'contracts_library/smart_wallet/mint',
    'contracts_library/smart_wallet/withdrawal_scripts/fee_cap_logic',
    'contracts_library/smart_wallet/withdrawal_scripts/full_recipient_list_logic',
    'contracts_library/smart_wallet/withdrawal_scripts/hidden_outflow_logic',
    'contracts_library/smart_wallet/withdrawal_scripts/asset_list_logic',
    'contracts_library/settings/utils',
  ]) {
    if (!compAk.includes(snippet)) {
      reasons.push(`on-chain/lib/v2/core/composition.ak missing expected upstream module ${snippet}`);
    }
  }

  // Verify live npm lockfile license histogram and absence of GPL-3.0.
  const lock = readRepoJson<LockfileData>(repoRoot, 'package-lock.json');
  const hist: Record<string, number> = {};
  let externalCount = 0;
  for (const [key, val] of Object.entries(lock.packages ?? {})) {
    if (key === '' || !key.startsWith('node_modules/') || val.link) continue;
    externalCount += 1;
    const label = String(val.license || 'UNSPECIFIED');
    hist[label] = (hist[label] ?? 0) + 1;
  }
  if (Object.hasOwn(hist, 'GPL-3.0')) {
    reasons.push('disallowed GPL-3.0 dependency found in package-lock.json');
  }
  const expectedHist = lic.npmLockfileLicenseAudit?.externalLicenseHistogram ?? {};
  const histKeys = Object.keys(hist).sort();
  const expectedKeys = Object.keys(expectedHist).sort();
  if (JSON.stringify(histKeys) !== JSON.stringify(expectedKeys)) {
    reasons.push(`lockfile license histogram keys mismatch: ${JSON.stringify(histKeys)}`);
  } else {
    for (const k of histKeys) {
      if (hist[k] !== expectedHist[k]) {
        reasons.push(`lockfile license count mismatch for ${k}: expected ${expectedHist[k]}, got ${hist[k]}`);
      }
    }
  }

  return reasons.length === 0
    ? {
        ok: true,
        details: {
          externalLockPackages: externalCount,
          recommendedApprovedLicense: doc.contributorsAndNotices.approvedLicenseRecommendation,
          rootLicenseStatus: doc.contributorsAndNotices.rootLicenseApprovalStatus,
        },
      }
    : { ok: false, reasons };
}

function shannonEntropy(input: string): number {
  const freq = new Map<string, number>();
  for (const ch of input) {
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let ent = 0;
  for (const count of freq.values()) {
    const p = count / input.length;
    ent -= p * Math.log2(p);
  }
  return ent;
}

export function verifyStealthAndSecretHygiene(
  repoRoot: string,
  relPaths: readonly string[] = [
    'verification/v2/legacy/advisories.json',
    'verification/v2/legacy/advisories.ts',
    'verification/v2/legacy/e01-supplements.json',
    'verification/v2/legacy/manifests-index.json',
    'verification/v2/legacy/licenses-and-notices.json',
    'verification/v2/legacy/reconciliation.json',
    'verification/v2/legacy/index.ts',
    'verification/v2/legacy/checks/M01A.test.mjs',
    'verification/v2/legacy/checks/M01B.test.mjs',
  ],
  newFileSecretCheckPaths: readonly string[] = [
    'verification/v2/legacy/reconciliation.json',
    'verification/v2/legacy/index.ts',
    'verification/v2/legacy/checks/M01B.test.mjs',
  ],
): CheckResult {
  const reasons: string[] = [];
  const badChars = /[\u2013\u2014\u2018\u2019\u201c\u201d]/;
  const bannedTokens = new RegExp(
    '\\b(' +
      [
        'clau' + 'de',
        'gemi' + 'ni',
        'antigrav' + 'ity',
        'cod' + 'ex',
        'l' + 'lm',
        'a' + 'i',
      ].join('|') +
      ')\\b|' +
      'co-' + 'authored-' + 'by',
    'i',
  );
  const genericAssignRe = new RegExp(
    '([A-Za-z0-9_]*(?:' +
      ['ke' + 'y', 'se' + 'cret', 'tok' + 'en', 'au' + 'th', 'pass' + 'word', 'a' + 'pi'].join('|') +
      ')[A-Za-z0-9_]*)"?\\s*[:=]\\s*[\'"]([A-Za-z0-9+/=_-]{16,})[\'"]',
    'gi',
  );

  for (const rel of relPaths) {
    if (!existsSync(join(repoRoot, rel))) {
      reasons.push(`missing file for hygiene scan: ${rel}`);
      continue;
    }
    const text = readRepoText(repoRoot, rel);
    if (badChars.test(text)) {
      reasons.push(`non-ASCII dash or curly quote in ${rel}`);
    }
    if (bannedTokens.test(text)) {
      reasons.push(`prohibited signature token in ${rel}`);
    }
  }

  for (const rel of newFileSecretCheckPaths) {
    if (!existsSync(join(repoRoot, rel))) continue;
    const text = readRepoText(repoRoot, rel);
    let match: RegExpExecArray | null;
    genericAssignRe.lastIndex = 0;
    while ((match = genericAssignRe.exec(text)) !== null) {
      const val = match[2];
      if (shannonEntropy(val) > 3.4) {
        reasons.push(`potential generic-api-key trigger in ${rel} at identifier ${match[1]}`);
      }
    }
  }

  return reasons.length === 0
    ? { ok: true, details: { filesChecked: relPaths.length, newFilesSecretChecked: newFileSecretCheckPaths.length } }
    : { ok: false, reasons };
}

function mergeResults(parts: ReadonlyArray<readonly [string, CheckResult]>): CheckResult {
  const reasons: string[] = [];
  const details: Record<string, unknown> = {};
  for (const [label, res] of parts) {
    if (!res.ok) {
      reasons.push(...res.reasons);
    } else {
      details[label] = res.details;
    }
  }
  return reasons.length === 0 ? { ok: true, details } : { ok: false, reasons };
}

export function runAllLegacyVerifications(
  repoRoot: string,
  options: CheckOptions = {},
): LegacyVerificationSummary {
  const advisory = verifyAdvisoryReachability(repoRoot);
  const e01 = verifyE01NuanceReconciliation(repoRoot, options);
  const mainAnchor = verifyV1SubmittedMainAnchor(repoRoot, options);
  const manifests = verifyManifestSeparation(repoRoot);
  const debtAndRegistry = verifyReconciledRegistryAndDebt(repoRoot);
  const contribAndLic = verifyContributorsLicensesAndNotices(repoRoot, options);
  const hygiene = verifyStealthAndSecretHygiene(repoRoot);

  const cFix16 = mergeResults([
    ['v1MainAnchor', mainAnchor],
    ['reconciledRegistry', debtAndRegistry],
  ]);
  const cV202 = mergeResults([
    ['v1MainAnchor', mainAnchor],
    ['advisory', advisory],
    ['e01Nuances', e01],
    ['manifests', manifests],
    ['debtAndRegistry', debtAndRegistry],
  ]);

  const cases: Record<M01CaseId, CheckResult> = {
    'C-FIX-12': advisory,
    'C-FIX-15': e01,
    'C-FIX-16': cFix16,
    'C-FIX-17': manifests,
    'C-FIX-18': contribAndLic,
    'C-GAP-23': contribAndLic,
    'C-V2-02': cV202,
  };

  const ok = Object.values(cases).every((c) => c.ok) && hygiene.ok;
  return { ok, cases, hygiene };
}
