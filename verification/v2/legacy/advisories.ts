import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export type Severity = 'info' | 'low' | 'moderate' | 'high' | 'critical';
export type AdvisoryScope = 'full' | 'prod';
export type V2Gate = 'M02' | 'M05' | 'M06' | 'M07' | 'M13' | 'DEFER_DEV_TOOLING';

export type SeverityCounts = {
  info: number;
  low: number;
  moderate: number;
  high: number;
  critical: number;
  total: number;
};

export type AdvisoryFinding = {
  ghsa: string;
  severity: Severity;
  cvssScore?: number;
  fixedRange: string;
  title: string;
};

export type FixTarget = boolean | {
  name: string;
  version: string;
  isSemVerMajor: boolean;
};

export type AdvisoryPackage = {
  name: string;
  lockPaths: string[];
  lockVersions: string[];
  unaffectedSiblingLockPaths?: Array<{ lockPath: string; version: string }>;
  dev: boolean;
  prodAuditIncluded: boolean;
  severity: Severity;
  isDirect: boolean;
  vulnerableRange: string;
  effects: string[];
  transitiveVia: string[];
  advisories: AdvisoryFinding[];
  fixAvailable: FixTarget;
  clusterId: string;
  v1Reachability: string;
  v2Disposition: string;
  v2Gate: V2Gate;
  evidencePaths: string[];
};

export type ClusterDisposition = {
  id: string;
  packages: string[];
  fullCount: number;
  prodCount: number;
  highestSeverity: Severity;
  upstreamFixAvailable: boolean;
  v1RuntimeStatus: string;
  reachabilityAnalysis: string;
  v2Policy: {
    gate: V2Gate;
    disposition: string;
    actions: string[];
  };
};

export type AdvisoryReport = {
  schemaVersion: string;
  requirementIds: string[];
  baselineCommit: string;
  lockfile: {
    path: string;
    sha256: string;
    totalPackageKeys: number;
    npmAuditDependencies: number;
    prodDependencies: number;
    devDependencies: number;
    optionalDependencies: number;
    peerDependencies: number;
  };
  f0BaselineReference: {
    path: string;
    sha256: string;
    f0LockEntriesReported: number;
    f0LocalReportRef: string;
    f0LocalReportTrackedOnHead: boolean;
    countDeltaNote: string;
  };
  summary: {
    full: SeverityCounts;
    prod: SeverityCounts;
    devOnlyCount: number;
  };
  remediationPrinciples: string[];
  clusters: ClusterDisposition[];
  packages: AdvisoryPackage[];
};

export type LockfilePackageEntry = {
  version?: string;
  dev?: boolean;
  link?: boolean;
  license?: string;
};

export type LockfileData = {
  packages: Record<string, LockfilePackageEntry>;
};

export function loadAdvisoryReport(): AdvisoryReport {
  const raw = readFileSync(new URL('./advisories.json', import.meta.url), 'utf8');
  return JSON.parse(raw) as AdvisoryReport;
}

export function computeCounts(entries: readonly AdvisoryPackage[]): SeverityCounts {
  const counts: SeverityCounts = {
    info: 0,
    low: 0,
    moderate: 0,
    high: 0,
    critical: 0,
    total: entries.length,
  };
  for (const item of entries) {
    counts[item.severity] += 1;
  }
  return counts;
}

export function entriesForScope(report: AdvisoryReport, scope: AdvisoryScope): AdvisoryPackage[] {
  if (scope === 'full') return [...report.packages];
  return report.packages.filter((pkg) => pkg.prodAuditIncluded && !pkg.dev);
}

export function entriesForGate(report: AdvisoryReport, gate: V2Gate): AdvisoryPackage[] {
  return report.packages.filter((pkg) => pkg.v2Gate === gate);
}

export function validateAgainstLockfile(
  report: AdvisoryReport,
  lockfileRaw: string,
): { ok: true; sha256: string; totalPackageKeys: number } | { ok: false; reasons: string[] } {
  const reasons: string[] = [];
  const sha256 = createHash('sha256').update(lockfileRaw, 'utf8').digest('hex');
  if (sha256 !== report.lockfile.sha256) {
    reasons.push(`lockfile sha256 mismatch: expected ${report.lockfile.sha256}, got ${sha256}`);
  }
  const parsed = JSON.parse(lockfileRaw) as LockfileData;
  const lockPackages = parsed.packages ?? {};
  const totalPackageKeys = Object.keys(lockPackages).length;
  if (totalPackageKeys !== report.lockfile.totalPackageKeys) {
    reasons.push(
      `lockfile package count mismatch: expected ${report.lockfile.totalPackageKeys}, got ${totalPackageKeys}`,
    );
  }

  const seenNames = new Set<string>();
  const clusterPackages = new Map<string, Set<string>>();
  for (const cluster of report.clusters) {
    clusterPackages.set(cluster.id, new Set(cluster.packages));
  }

  for (const pkg of report.packages) {
    if (seenNames.has(pkg.name)) {
      reasons.push(`duplicate package entry: ${pkg.name}`);
    }
    seenNames.add(pkg.name);

    const bucket = clusterPackages.get(pkg.clusterId);
    if (!bucket || !bucket.has(pkg.name)) {
      reasons.push(`package ${pkg.name} not declared in cluster ${pkg.clusterId}`);
    }
    if (pkg.lockPaths.length === 0 || pkg.lockPaths.length !== pkg.lockVersions.length) {
      reasons.push(`package ${pkg.name} has mismatched lockPaths/lockVersions lengths`);
      continue;
    }

    for (let i = 0; i < pkg.lockPaths.length; i += 1) {
      const lp = pkg.lockPaths[i];
      const expectedVersion = pkg.lockVersions[i];
      const entry = lockPackages[lp];
      if (!entry) {
        reasons.push(`missing lockfile key ${lp} for ${pkg.name}`);
        continue;
      }
      if (entry.version !== expectedVersion) {
        reasons.push(`version mismatch at ${lp}: expected ${expectedVersion}, got ${entry.version}`);
      }
      if (Boolean(entry.dev) !== pkg.dev) {
        reasons.push(`dev flag mismatch at ${lp}: expected ${pkg.dev}, got ${Boolean(entry.dev)}`);
      }
    }

    if (pkg.unaffectedSiblingLockPaths) {
      for (const sib of pkg.unaffectedSiblingLockPaths) {
        const entry = lockPackages[sib.lockPath];
        if (!entry || entry.version !== sib.version) {
          reasons.push(`unaffected sibling ${sib.lockPath} mismatch`);
        }
      }
    }
  }

  const fullComputed = computeCounts(entriesForScope(report, 'full'));
  const prodComputed = computeCounts(entriesForScope(report, 'prod'));
  if (JSON.stringify(fullComputed) !== JSON.stringify(report.summary.full)) {
    reasons.push(`full summary mismatch: ${JSON.stringify(fullComputed)}`);
  }
  if (JSON.stringify(prodComputed) !== JSON.stringify(report.summary.prod)) {
    reasons.push(`prod summary mismatch: ${JSON.stringify(prodComputed)}`);
  }

  return reasons.length === 0 ? { ok: true, sha256, totalPackageKeys } : { ok: false, reasons };
}
