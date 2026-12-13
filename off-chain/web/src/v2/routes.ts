export const V2_PAGES = [
  'overview',
  'treasury',
  'vaults',
  'agents',
  'policies',
  'commerce',
  'merchants',
  'payroll',
  'campaigns',
  'governance',
  'analytics',
  'activity',
  'developer',
  'reports',
  'security',
  'settings',
] as const;

export type V2PageName = (typeof V2_PAGES)[number];

export type RbacRole =
  | 'owner'
  | 'treasury_admin'
  | 'finance'
  | 'department_manager'
  | 'developer'
  | 'operator'
  | 'auditor';

export type V2PageMeta = {
  readonly page: V2PageName;
  readonly label: string;
  readonly group: 'core' | 'operations' | 'insights' | 'admin';
  readonly subtitle: string;
  readonly projection: string;
  readonly writeRoles: readonly RbacRole[];
};

export const V2_PAGE_CATALOG: Readonly<Record<V2PageName, V2PageMeta>> = {
  overview: {
    page: 'overview',
    label: 'Overview',
    group: 'core',
    subtitle: 'Confirmed balances and utilization charts separated from pending work.',
    projection: 'balances charts',
    writeRoles: [],
  },
  treasury: {
    page: 'treasury',
    label: 'Treasury',
    group: 'core',
    subtitle: 'Department allocations and categorized organization expenses.',
    projection: 'allocations expenses',
    writeRoles: ['owner', 'treasury_admin', 'finance', 'department_manager'],
  },
  vaults: {
    page: 'vaults',
    label: 'Vaults',
    group: 'core',
    subtitle: 'Vault manifests, multi-wallet selection, creation wizard, fund, withdraw, and close.',
    projection: 'manifest multiwallet create fund withdraw close',
    writeRoles: ['owner'],
  },
  agents: {
    page: 'agents',
    label: 'Agents',
    group: 'core',
    subtitle: 'Agent credential registry lifecycle, provisioning, suspension, and atomic rotation.',
    projection: 'agent provision rotate',
    writeRoles: ['owner', 'developer', 'operator'],
  },
  policies: {
    page: 'policies',
    label: 'Policies',
    group: 'operations',
    subtitle: 'Settings editor, grant updates preserving counters, revocation, and exact browser preview.',
    projection: 'Settings editor and exact preview',
    writeRoles: ['owner', 'treasury_admin'],
  },
  commerce: {
    page: 'commerce',
    label: 'Commerce',
    group: 'operations',
    subtitle: 'Payment intent builder, x402 terms verification, and direct or merchant purchases.',
    projection: 'Intent purchase',
    writeRoles: ['owner', 'department_manager'],
  },
  merchants: {
    page: 'merchants',
    label: 'Merchants',
    group: 'operations',
    subtitle: 'Approved merchant allowlist, denied addresses, and merchant-specific limits.',
    projection: 'merchant allowlist',
    writeRoles: ['owner', 'treasury_admin'],
  },
  payroll: {
    page: 'payroll',
    label: 'Payroll',
    group: 'operations',
    subtitle: 'Vesting lock schedules, cliff tracking, and beneficiary claim execution.',
    projection: 'Lock claim',
    writeRoles: ['owner', 'treasury_admin', 'finance'],
  },
  campaigns: {
    page: 'campaigns',
    label: 'Campaigns',
    group: 'operations',
    subtitle: 'Campaign reward pools, attested redemptions, and nullifier revocation.',
    projection: 'Pool redeem',
    writeRoles: ['owner', 'treasury_admin'],
  },
  governance: {
    page: 'governance',
    label: 'Governance',
    group: 'operations',
    subtitle: 'Multisig proposals, distinct quorum votes, and delayed recovery approvals.',
    projection: 'proposal votes',
    writeRoles: ['owner', 'treasury_admin', 'finance'],
  },
  analytics: {
    page: 'analytics',
    label: 'Analytics',
    group: 'insights',
    subtitle: 'Canonical ledger journal aggregation and period utilization visualizations.',
    projection: 'journal utilization',
    writeRoles: [],
  },
  activity: {
    page: 'activity',
    label: 'Activity',
    group: 'insights',
    subtitle: 'Operation lifecycle, verified receipts, and Cardano network explorer links.',
    projection: 'receipts explorer',
    writeRoles: [],
  },
  developer: {
    page: 'developer',
    label: 'Developer',
    group: 'insights',
    subtitle: 'SDK verbs, CLI usage, scoped stdio MCP, and remote OAuth PKCE metadata.',
    projection: 'scopes CLI',
    writeRoles: ['owner', 'developer'],
  },
  reports: {
    page: 'reports',
    label: 'Reports',
    group: 'insights',
    subtitle: 'Canonical journal CSV and JSON exports with full fee, collateral, and provenance fields.',
    projection: 'journal CSV/JSON',
    writeRoles: [],
  },
  security: {
    page: 'security',
    label: 'Security',
    group: 'admin',
    subtitle: 'Independent gateway-off owner recovery builder link and emergency vault pause.',
    projection: 'recovery pause',
    writeRoles: ['owner', 'operator'],
  },
  settings: {
    page: 'settings',
    label: 'Settings',
    group: 'admin',
    subtitle: 'Organization self-enrollment, member RBAC matrix, and billing tier selection.',
    projection: 'members and billing tier',
    writeRoles: ['owner'],
  },
};

export type RouteV1 =
  | { readonly version: 'v1'; readonly name: 'home' }
  | { readonly version: 'v1'; readonly name: 'new' }
  | { readonly version: 'v1'; readonly name: 'connect' }
  | { readonly version: 'v1'; readonly name: 'account'; readonly id: string }
  | { readonly version: 'v1'; readonly name: 'policy'; readonly id: string }
  | { readonly version: 'v1'; readonly name: 'activity'; readonly id: string; readonly op: string | null };

export type RouteV2Page = {
  readonly version: 'v2';
  readonly page: V2PageName;
  readonly target: string | null;
};

export type AppRoute =
  | RouteV1
  | RouteV2Page
  | { readonly version: 'none'; readonly name: 'notFound'; readonly path: string };

const V1_ACCOUNT_ID = /^(preprod|devnet):[0-9a-f]{56}\.5750$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TARGET_SEGMENT = /^[A-Za-z0-9._-]{1,128}$/;

export function parseRouteV2(pathname: string, search = ''): AppRoute {
  const path = pathname.replace(/\/+$/, '') || '/';

  if (path === '/') return { version: 'v1', name: 'home' };
  if (path === '/accounts/new') return { version: 'v1', name: 'new' };
  if (path === '/connect-agent') return { version: 'v1', name: 'connect' };

  const v1Match = /^\/accounts\/([^/]+)(?:\/(policy|activity))?$/.exec(path);
  if (v1Match) {
    let id: string;
    try {
      id = decodeURIComponent(v1Match[1]);
    } catch {
      return { version: 'none', name: 'notFound', path };
    }
    if (!V1_ACCOUNT_ID.test(id)) return { version: 'none', name: 'notFound', path };
    if (v1Match[2] === 'policy') return { version: 'v1', name: 'policy', id };
    if (v1Match[2] === 'activity') {
      const op = new URLSearchParams(search).get('op');
      return { version: 'v1', name: 'activity', id, op: op !== null && UUID.test(op) ? op : null };
    }
    return { version: 'v1', name: 'account', id };
  }

  if (path === '/v2') {
    return { version: 'v2', page: 'overview', target: null };
  }

  const v2Match = /^\/v2\/([a-z]+)(?::([^/]+))?$/.exec(path);
  if (v2Match) {
    const candidate = v2Match[1] as V2PageName;
    if (!V2_PAGES.includes(candidate)) {
      return { version: 'none', name: 'notFound', path };
    }
    const rawTarget = v2Match[2] ?? null;
    if (rawTarget !== null && !TARGET_SEGMENT.test(rawTarget)) {
      return { version: 'none', name: 'notFound', path };
    }
    return { version: 'v2', page: candidate, target: rawTarget };
  }

  return { version: 'none', name: 'notFound', path };
}

export function hrefV2(route: AppRoute): string {
  if (route.version === 'v1') {
    switch (route.name) {
      case 'home':
        return '/';
      case 'new':
        return '/accounts/new';
      case 'connect':
        return '/connect-agent';
      case 'account':
        return `/accounts/${encodeURIComponent(route.id)}`;
      case 'policy':
        return `/accounts/${encodeURIComponent(route.id)}/policy`;
      case 'activity':
        return `/accounts/${encodeURIComponent(route.id)}/activity${route.op ? `?op=${route.op}` : ''}`;
    }
  }
  if (route.version === 'v2') {
    return route.target ? `/v2/${route.page}:${route.target}` : `/v2/${route.page}`;
  }
  return route.path;
}

export function titleV2(route: AppRoute): string {
  if (route.version === 'v2') {
    const meta = V2_PAGE_CATALOG[route.page];
    return `${meta.label}${route.target ? ` (${route.target})` : ''} - WarpPact V2`;
  }
  if (route.version === 'v1') {
    const labels: Record<RouteV1['name'], string> = {
      home: 'Owner console',
      new: 'Create account',
      connect: 'Connect an agent',
      account: 'Account',
      policy: 'Spending policy',
      activity: 'Activity',
    };
    return `${labels[route.name]} - WarpPact`;
  }
  return 'Page not found - WarpPact';
}

export function roleCanWrite(role: RbacRole, page: V2PageName): boolean {
  return V2_PAGE_CATALOG[page].writeRoles.includes(role);
}
