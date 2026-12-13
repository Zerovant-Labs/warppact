import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  WarpPactV2Error,
  computeClaimableAt,
  contractsV2 as c,
  hexHash,
  hexKey,
  orgBase,
  pageCursor,
  redactSecrets,
  strictChoice,
  strictPlainJsonObject,
  uuidV4,
  vaultBase,
  type OrgBase,
  type VaultBase,
} from './codecs.ts';
import { createClientV2, type WarpPactV2Client } from './client.ts';
import {
  buildOfflineRecoveryPlan,
  type OfflineRecoveryInput,
} from './recovery.ts';
import { VERB_BY_NAME, type VerbName } from './verbs.ts';

export type CliOutputFormat = 'json' | 'human';

export const EXTENDED_CLI_VERBS = [
  'org-enroll',
  'org-health',
  'member-list',
  'member-add',
  'member-status',
  'member-assign',
  'vault-list',
  'vault-register',
  'vault-rotate',
  'vault-projections',
  'agent-list',
  'agent-register',
  'agent-provision',
  'agent-rotate',
  'agent-status',
  'agent-authorize',
  'merchant-list',
  'merchant-register',
  'merchant-quote',
  'merchant-fetch',
  'policy-list',
  'policy-snapshot',
  'treasury-list',
  'expense-list',
  'expense-create',
  'journal-record',
  'payroll-list',
  'payroll-claimable',
  'campaign-list',
  'proposal-list',
  'proposal-create',
  'proposal-vote',
  'proposal-execute',
  'proposal-cancel',
  'analytics-overview',
  'analytics-summary',
  'report-journal',
] as const;

export type ExtendedCliVerb = (typeof EXTENDED_CLI_VERBS)[number];
const EXTENDED_VERB_SET: ReadonlySet<string> = new Set(EXTENDED_CLI_VERBS);

export type CliCommand =
  | {
      readonly kind: 'verb';
      readonly verb: VerbName;
      readonly base: OrgBase | VaultBase;
      readonly flags: Readonly<Record<string, string>>;
      readonly format: CliOutputFormat;
    }
  | {
      readonly kind: 'extended';
      readonly verb: ExtendedCliVerb;
      readonly flags: Readonly<Record<string, string>>;
      readonly network?: string;
      readonly org?: string;
      readonly account?: string;
      readonly format: CliOutputFormat;
    }
  | {
      readonly kind: 'recovery-plan';
      readonly inputFile: string;
      readonly format: CliOutputFormat;
    }
  | {
      readonly kind: 'help';
      readonly format: CliOutputFormat;
    };

export type CliDeps = {
  readonly client?: WarpPactV2Client;
  readonly readInputJson?: (path: string) => unknown;
  readonly writeTokenFile?: (path: string, token: string) => void;
};

const FORBIDDEN_FLAGS = new Set([
  'token',
  'secret',
  'secret-key',
  'private-key',
  'signing-key',
  'mnemonic',
  'skey',
  'xprv',
  'seed',
  'password',
  'authorization',
  'api-key',
  'pepper',
]);

const ALLOWED_FLAGS = new Set([
  'network',
  'org',
  'account',
  'base',
  'format',
  'after',
  'limit',
  'intent',
  'intent-file',
  'digest',
  'op',
  'wait-ms',
  'receipt',
  'input',
  'name',
  'user',
  'role',
  'status',
  'principal',
  'expiry',
  'old-credential',
  'new-key-hash',
  'out-token-file',
  'verb',
  'id',
  'address',
  'label',
  'resource',
  'intent-key',
  'quote',
  'signature',
  'resource-hash',
  'category',
  'at-ms',
  'report-format',
]);

function parsePositiveIntFlag(raw: string, min: number, max: number): number {
  if (!/^(0|[1-9][0-9]{0,9})$/.test(raw)) throw new WarpPactV2Error('INVALID');
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > max) throw new WarpPactV2Error('INVALID');
  return num;
}

function readJsonBounded(path: string, readInputJson?: (p: string) => unknown): unknown {
  if (readInputJson) return readInputJson(path);
  const st = statSync(path);
  if (!st.isFile() || st.size > 1048576) {
    throw new WarpPactV2Error('INVALID');
  }
  const text = readFileSync(path, 'utf8');
  return JSON.parse(text);
}

function writeTokenSecurely(
  path: string,
  token: string,
  customWriter?: (p: string, t: string) => void,
): void {
  if (customWriter) {
    customWriter(path, token);
    return;
  }
  writeFileSync(path, `${token}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
}

export function parseCliArgs(argv: readonly string[]): CliCommand {
  if (argv.length === 0) throw new WarpPactV2Error('INVALID');
  const first = argv[0];

  if (first === 'help' || first === '--help' || first === '-h') {
    return { kind: 'help', format: 'human' };
  }

  if (first === 'recovery-plan') {
    let inputFile = '';
    let format: CliOutputFormat = 'json';
    for (let i = 1; i < argv.length; i += 2) {
      const flag = argv[i];
      const val = argv[i + 1];
      if (!flag || !flag.startsWith('--') || !val || val.startsWith('--')) {
        throw new WarpPactV2Error('INVALID');
      }
      const key = flag.slice(2);
      if (key.includes('=') || FORBIDDEN_FLAGS.has(key.split('=')[0])) {
        throw new WarpPactV2Error('INVALID');
      }
      if (key === 'input') inputFile = val;
      else if (key === 'format') format = strictChoice('json', 'human')(val);
      else throw new WarpPactV2Error('INVALID');
    }
    if (!inputFile) throw new WarpPactV2Error('INVALID');
    return { kind: 'recovery-plan', inputFile, format };
  }

  let cursor = 0;
  let network: string | undefined;
  let org: string | undefined;
  let account: string | undefined;
  let verbName: string | undefined;

  if (!first.startsWith('--')) {
    if (Object.hasOwn(VERB_BY_NAME, first) || EXTENDED_VERB_SET.has(first)) {
      verbName = first;
      cursor = 1;
    } else if (first.includes('/')) {
      const parts = first.split('/');
      if (parts.length < 2 || parts.length > 3) throw new WarpPactV2Error('INVALID');
      [network, org, account] = parts;
      cursor = 1;
    }
  }

  const flags: Record<string, string> = {};
  const seenFlags = new Set<string>();
  let format: CliOutputFormat = 'json';

  while (cursor < argv.length) {
    const token = argv[cursor];
    if (!token.startsWith('--')) {
      if (!verbName && (Object.hasOwn(VERB_BY_NAME, token) || EXTENDED_VERB_SET.has(token))) {
        verbName = token;
        cursor += 1;
        continue;
      }
      throw new WarpPactV2Error('INVALID');
    }
    const rawKey = token.slice(2);
    const key = rawKey.includes('=') ? rawKey.slice(0, rawKey.indexOf('=')) : rawKey;
    if (FORBIDDEN_FLAGS.has(key) || rawKey.includes('=') || !ALLOWED_FLAGS.has(key)) {
      throw new WarpPactV2Error('INVALID');
    }
    if (seenFlags.has(key)) {
      throw new WarpPactV2Error('INVALID');
    }
    seenFlags.add(key);

    const val = argv[cursor + 1];
    if (val === undefined || val.startsWith('--')) throw new WarpPactV2Error('INVALID');

    if (key === 'network') network = val;
    else if (key === 'org') org = val;
    else if (key === 'account') account = val;
    else if (key === 'format') format = strictChoice('json', 'human')(val);
    else if (key === 'base') {
      const parts = val.split('/');
      if (parts.length < 2 || parts.length > 3) throw new WarpPactV2Error('INVALID');
      [network, org, account] = parts;
    } else {
      if (key === 'limit') parsePositiveIntFlag(val, 1, 100);
      else if (key === 'wait-ms') parsePositiveIntFlag(val, 0, 30000);
      else if (key === 'after') pageCursor(val);
      else if (key === 'report-format') strictChoice('json', 'csv')(val);
      else if (
        key === 'op' ||
        key === 'receipt' ||
        key === 'principal' ||
        key === 'user' ||
        key === 'old-credential' ||
        key === 'intent-key' ||
        key === 'quote'
      ) {
        uuidV4(val);
      } else if (
        key === 'digest' ||
        key === 'new-key-hash' ||
        key === 'resource-hash'
      ) {
        hexHash(val);
      } else if (key === 'expiry' || key === 'at-ms') {
        c.amount(val);
      }
      flags[key] = val;
    }
    cursor += 2;
  }

  if (!verbName) throw new WarpPactV2Error('INVALID');

  if (Object.hasOwn(VERB_BY_NAME, verbName)) {
    const verb = verbName as VerbName;
    const spec = VERB_BY_NAME[verb];
    if (spec.requiresAccount) {
      const checked = vaultBase({ network, org, account });
      return { kind: 'verb', verb, base: checked, flags, format };
    }
    const checked = orgBase({ network, org });
    return { kind: 'verb', verb, base: checked, flags, format };
  }

  return {
    kind: 'extended',
    verb: verbName as ExtendedCliVerb,
    flags,
    network,
    org,
    account,
    format,
  };
}

export function getCliUsageText(): string {
  return [
    'WarpPact V2 CLI',
    'Usage:',
    '  warppact-v2 select      --network <genesis64> --org <org-uuid> [--after <cursor>] [--limit <1..100>]',
    '  warppact-v2 balance     --network <genesis64> --org <org-uuid> --account <key56>',
    '  warppact-v2 permissions --network <genesis64> --org <org-uuid> --account <key56>',
    '  warppact-v2 preview     --network <genesis64> --org <org-uuid> --account <key56> (--intent <json> | --intent-file <path>)',
    '  warppact-v2 pay         --network <genesis64> --org <org-uuid> --account <key56> (--intent <json> | --intent-file <path>) --digest <sha256>',
    '  warppact-v2 status      --network <genesis64> --org <org-uuid> --account <key56> --op <op-uuid> [--wait-ms <0..30000>]',
    '  warppact-v2 receipt     --network <genesis64> --org <org-uuid> --account <key56> --receipt <receipt-uuid>',
    '  warppact-v2 recovery-plan --input <recovery-input.json>',
    '  warppact-v2 org-enroll  --name <org-name> --network <genesis64>',
    '  warppact-v2 report-journal --network <genesis64> --org <org-uuid> [--account <key56>] [--report-format json|csv]',
    'Flags --format json|human. Secrets must come from WP_AGENT_TOKEN_FILE / WP_TOKEN_FILE (mode 0600), never CLI flags.',
  ].join('\n');
}

function formatHumanValue(value: unknown, indent = 0): string {
  const pad = ' '.repeat(indent);
  if (value === null || value === undefined) return `${pad}null`;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return `${pad}${String(value)}`;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return `${pad}(empty)`;
    return value
      .map((item, idx) => `${pad}[${idx}]\n${formatHumanValue(item, indent + 2)}`)
      .join('\n');
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return `${pad}{}`;
    return entries
      .map(([k, v]) => {
        if (v !== null && typeof v === 'object') {
          return `${pad}${k}:\n${formatHumanValue(v, indent + 2)}`;
        }
        return `${pad}${k}: ${String(v)}`;
      })
      .join('\n');
  }
  return `${pad}${String(value)}`;
}

export function formatCliOutput(
  result: unknown,
  format: CliOutputFormat = 'json',
  extraSecrets: readonly string[] = [],
): string {
  if (typeof result === 'string' && format === 'human') {
    return String(redactSecrets(result, extraSecrets));
  }
  const safe = redactSecrets(result, extraSecrets);
  if (format === 'human') {
    return formatHumanValue(safe);
  }
  return JSON.stringify(safe, null, 2);
}

export function formatCliError(
  error: unknown,
  format: CliOutputFormat = 'json',
): string {
  const known =
    error instanceof WarpPactV2Error
      ? error
      : new WarpPactV2Error('UNKNOWN', null, false);
  const payload = {
    error: {
      ...known.toFailure(),
      message: known.message,
      intentKey: known.intentKey,
    },
  };
  if (format === 'human') {
    const opSuffix = payload.error.op ? ` (op=${payload.error.op})` : '';
    return `ERROR ${payload.error.code}${opSuffix}: ${payload.error.message}`;
  }
  return JSON.stringify(payload, null, 2);
}

function readIntentFlag(flags: Readonly<Record<string, string>>, deps: CliDeps) {
  if (flags.intent && flags['intent-file']) throw new WarpPactV2Error('INVALID');
  if (flags['intent-file']) {
    return c.intent(readJsonBounded(flags['intent-file'], deps.readInputJson));
  }
  if (!flags.intent) throw new WarpPactV2Error('INVALID');
  try {
    return c.intent(JSON.parse(flags.intent));
  } catch {
    throw new WarpPactV2Error('INVALID');
  }
}

export async function runCli(
  argv: readonly string[],
  deps: CliDeps = {},
): Promise<unknown> {
  const cmd = parseCliArgs(argv);
  if (cmd.kind === 'help') {
    return getCliUsageText();
  }
  if (cmd.kind === 'recovery-plan') {
    const raw = readJsonBounded(cmd.inputFile, deps.readInputJson);
    return buildOfflineRecoveryPlan(raw as OfflineRecoveryInput);
  }
  if (cmd.kind === 'extended' && cmd.verb === 'payroll-claimable') {
    if (!cmd.flags.input || !cmd.flags['at-ms']) throw new WarpPactV2Error('INVALID');
    const rawLock = c.lock(readJsonBounded(cmd.flags.input, deps.readInputJson));
    return computeClaimableAt(rawLock, cmd.flags['at-ms']);
  }

  if (!deps.client) throw new WarpPactV2Error('AUTH');
  const client = deps.client;

  if (cmd.kind === 'verb') {
    const { verb, base, flags } = cmd;
    switch (verb) {
      case 'select': {
        const after = flags.after;
        const limit =
          flags.limit !== undefined ? parsePositiveIntFlag(flags.limit, 1, 100) : undefined;
        return client.select(base as OrgBase, { after, limit });
      }
      case 'balance':
        return client.balance(base as VaultBase);
      case 'permissions':
        return client.permissions(base as VaultBase);
      case 'preview': {
        const parsedIntent = readIntentFlag(flags, deps);
        return client.preview(base as VaultBase, parsedIntent);
      }
      case 'pay': {
        if (!flags.digest) throw new WarpPactV2Error('INVALID');
        const parsedIntent = readIntentFlag(flags, deps);
        const checkedDigest = hexHash(flags.digest);
        return client.pay(base as VaultBase, parsedIntent, checkedDigest);
      }
      case 'status': {
        const opId = uuidV4(flags.op);
        const waitMs =
          flags['wait-ms'] !== undefined
            ? parsePositiveIntFlag(flags['wait-ms'], 0, 30000)
            : undefined;
        return client.status(base as VaultBase, opId, { waitMs });
      }
      case 'receipt': {
        const receiptId = uuidV4(flags.receipt);
        return client.receipt(base as VaultBase, receiptId);
      }
    }
  }

  const { verb, flags } = cmd;
  const oBase = () => orgBase({ network: cmd.network, org: cmd.org });
  const vBase = () => vaultBase({ network: cmd.network, org: cmd.org, account: cmd.account });
  const selectOpts = () => ({
    after: flags.after,
    limit: flags.limit !== undefined ? parsePositiveIntFlag(flags.limit, 1, 100) : undefined,
  });
  const orgQueryOpts = () => ({
    ...selectOpts(),
    account: cmd.account !== undefined ? hexKey(cmd.account) : undefined,
  });

  switch (verb) {
    case 'org-enroll': {
      if (!flags.name || !cmd.network) throw new WarpPactV2Error('INVALID');
      return client.orgs.enroll({ name: flags.name, network: hexHash(cmd.network) });
    }
    case 'org-health':
      return client.orgs.health(oBase());
    case 'member-list':
      return client.orgs.members.list(oBase(), selectOpts());
    case 'member-add':
      return client.orgs.members.add(oBase(), {
        userId: uuidV4(flags.user),
        role: flags.role as Parameters<typeof client.orgs.members.add>[1]['role'],
        ...(flags.status
          ? { status: flags.status as Parameters<typeof client.orgs.members.add>[1]['status'] }
          : {}),
      });
    case 'member-status':
      return client.orgs.members.updateStatus(
        oBase(),
        uuidV4(flags.user),
        flags.status as Parameters<typeof client.orgs.members.updateStatus>[2],
      );
    case 'member-assign':
      return client.orgs.members.assignVault(oBase(), uuidV4(flags.user), hexKey(cmd.account));
    case 'vault-list':
      return client.vaults.list(oBase(), selectOpts());
    case 'vault-register': {
      if (!flags.input) throw new WarpPactV2Error('INVALID');
      const body = strictPlainJsonObject(readJsonBounded(flags.input, deps.readInputJson));
      return client.vaults.register(
        oBase(),
        body as Parameters<typeof client.vaults.register>[1],
      );
    }
    case 'vault-rotate': {
      if (!flags.input) throw new WarpPactV2Error('INVALID');
      const body = strictPlainJsonObject(readJsonBounded(flags.input, deps.readInputJson));
      return client.vaults.rotateOwners(
        vBase(),
        body as Parameters<typeof client.vaults.rotateOwners>[1],
      );
    }
    case 'vault-projections':
      return client.vaults.projections(vBase(), selectOpts());
    case 'agent-list':
      return client.agents.list(vBase(), selectOpts());
    case 'agent-register': {
      if (!flags.input) throw new WarpPactV2Error('INVALID');
      const body = strictPlainJsonObject(readJsonBounded(flags.input, deps.readInputJson));
      return client.agents.register(
        vBase(),
        body as Parameters<typeof client.agents.register>[1],
      );
    }
    case 'agent-provision': {
      if (!flags.expiry) throw new WarpPactV2Error('INVALID');
      const res = await client.agents.provision(vBase(), uuidV4(flags.principal), {
        expiry: c.amount(flags.expiry),
      });
      if (flags['out-token-file']) {
        writeTokenSecurely(flags['out-token-file'], res.token, deps.writeTokenFile);
      }
      return res;
    }
    case 'agent-rotate': {
      if (!flags.expiry) throw new WarpPactV2Error('INVALID');
      const res = await client.agents.rotate(vBase(), uuidV4(flags.principal), {
        expiry: c.amount(flags.expiry),
        ...(flags['old-credential'] ? { oldCredentialId: uuidV4(flags['old-credential']) } : {}),
        ...(flags['new-key-hash'] ? { newKeyHash: hexHash(flags['new-key-hash']) } : {}),
      });
      if (flags['out-token-file']) {
        writeTokenSecurely(flags['out-token-file'], res.token, deps.writeTokenFile);
      }
      return res;
    }
    case 'agent-status':
      return client.agents.updateStatus(
        vBase(),
        uuidV4(flags.principal),
        flags.status as Parameters<typeof client.agents.updateStatus>[2],
      );
    case 'agent-authorize':
      if (!flags.verb) throw new WarpPactV2Error('INVALID');
      return client.agents.authorize(vBase(), flags.verb);
    case 'merchant-list':
      return client.merchants.list(oBase(), selectOpts());
    case 'merchant-register':
      if (!flags.label) throw new WarpPactV2Error('INVALID');
      return client.merchants.register(oBase(), {
        id: hexHash(flags.id),
        address: flags.address ?? '',
        label: flags.label,
      });
    case 'merchant-quote': {
      const b = vBase();
      if (!flags.resource) throw new WarpPactV2Error('INVALID');
      return client.merchants.commerce.probeChallenge(
        {
          network: b.network,
          org: b.org,
          account: b.account,
          principal: uuidV4(flags.principal),
        },
        flags.resource,
        uuidV4(flags['intent-key']),
      );
    }
    case 'merchant-fetch': {
      if (!flags.resource) throw new WarpPactV2Error('INVALID');
      return client.merchants.commerce.fetchPaidResource({
        resourceUrl: flags.resource,
        quoteId: uuidV4(flags.quote),
        paymentSignature: flags.signature,
        expectedResourceHash: flags['resource-hash'],
      });
    }
    case 'policy-list':
      return client.policies.list(oBase(), orgQueryOpts());
    case 'policy-snapshot': {
      if (!flags.input) throw new WarpPactV2Error('INVALID');
      const body = strictPlainJsonObject(readJsonBounded(flags.input, deps.readInputJson));
      return client.policies.recordSnapshot(
        vBase(),
        body as Parameters<typeof client.policies.recordSnapshot>[1],
      );
    }
    case 'treasury-list':
      return client.treasury.list(oBase(), orgQueryOpts());
    case 'expense-list':
      return client.treasury.listExpenses(vBase(), selectOpts());
    case 'expense-create':
      if (!flags.category) throw new WarpPactV2Error('INVALID');
      return client.treasury.createExpense(vBase(), {
        ...(flags.id ? { id: uuidV4(flags.id) } : {}),
        op: uuidV4(flags.op),
        category: flags.category,
        ...(flags.status
          ? { status: flags.status as Parameters<typeof client.treasury.createExpense>[1]['status'] }
          : {}),
      });
    case 'journal-record': {
      if (!flags.input) throw new WarpPactV2Error('INVALID');
      const body = strictPlainJsonObject(readJsonBounded(flags.input, deps.readInputJson));
      return client.treasury.recordJournalLegs(
        vBase(),
        body.legs as Parameters<typeof client.treasury.recordJournalLegs>[1],
      );
    }
    case 'payroll-list':
      return client.payroll.listLocks(oBase(), orgQueryOpts());
    case 'campaign-list':
      return client.rewards.listPools(oBase(), orgQueryOpts());
    case 'proposal-list':
      return client.governance.listProposals(vBase(), selectOpts());
    case 'proposal-create': {
      if (!flags.input) throw new WarpPactV2Error('INVALID');
      const body = strictPlainJsonObject(readJsonBounded(flags.input, deps.readInputJson));
      return client.governance.createProposal(
        vBase(),
        body as Parameters<typeof client.governance.createProposal>[1],
      );
    }
    case 'proposal-vote': {
      if (!flags.input) throw new WarpPactV2Error('INVALID');
      const body = strictPlainJsonObject(readJsonBounded(flags.input, deps.readInputJson));
      return client.governance.castVote(
        vBase(),
        hexHash(flags.digest),
        body as Parameters<typeof client.governance.castVote>[2],
      );
    }
    case 'proposal-execute':
      return client.governance.executeProposal(vBase(), hexHash(flags.digest));
    case 'proposal-cancel':
      return client.governance.cancelProposal(vBase(), hexHash(flags.digest));
    case 'analytics-overview':
      return client.analytics.overview(oBase(), orgQueryOpts());
    case 'analytics-summary':
      return client.analytics.summary(oBase(), orgQueryOpts());
    case 'report-journal': {
      const reportFmt = flags['report-format'] ?? 'json';
      if (reportFmt === 'csv') {
        return client.reports.journalCsv(oBase(), orgQueryOpts());
      }
      if (reportFmt !== 'json') throw new WarpPactV2Error('INVALID');
      return client.reports.journalJson(oBase(), orgQueryOpts());
    }
  }
}

export function loadCliEnvConfig(env: NodeJS.ProcessEnv): {
  readonly baseUrl: string;
  readonly token: string;
} {
  let baseUrl: string;
  if (env.WP_GATEWAY_URL) {
    baseUrl = env.WP_GATEWAY_URL;
  } else {
    const port = env.WP_GATEWAY_PORT ?? '';
    if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) {
      throw new WarpPactV2Error('INVALID');
    }
    baseUrl = `http://127.0.0.1:${port}`;
  }
  const tokenFile = env.WP_TOKEN_FILE ?? env.WP_AGENT_TOKEN_FILE;
  if (!tokenFile) throw new WarpPactV2Error('AUTH');
  const st = statSync(tokenFile);
  if (!st.isFile() || st.size > 4096) {
    throw new WarpPactV2Error('AUTH');
  }
  if (process.platform !== 'win32' && (st.mode & 0o077) !== 0) {
    throw new WarpPactV2Error('AUTH');
  }
  const token = readFileSync(tokenFile, 'utf8').trim();
  if (token.length < 16) throw new WarpPactV2Error('AUTH');
  return { baseUrl, token };
}

export async function executeCliProcess(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  io: {
    readonly stdout?: (line: string) => void;
    readonly stderr?: (line: string) => void;
    readonly clientFactory?: (cfg: { baseUrl: string; token: string }) => WarpPactV2Client;
  } = {},
): Promise<number> {
  const stdout = io.stdout ?? ((s: string) => process.stdout.write(`${s}\n`));
  const stderr = io.stderr ?? ((s: string) => process.stderr.write(`${s}\n`));
  let format: CliOutputFormat = 'json';
  let activeToken = '';
  try {
    const cmd = parseCliArgs(argv);
    format = cmd.format;
    if (cmd.kind === 'help') {
      stdout(getCliUsageText());
      return 0;
    }
    if (cmd.kind === 'recovery-plan') {
      const result = await runCli(argv, {});
      stdout(formatCliOutput(result, format));
      return 0;
    }
    const cfg = loadCliEnvConfig(env);
    activeToken = cfg.token;
    const client = (io.clientFactory ?? createClientV2)(cfg);
    const result = await runCli(argv, { client });
    stdout(formatCliOutput(result, format, [activeToken]));
    return 0;
  } catch (err) {
    stderr(formatCliError(err, format));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const code = await executeCliProcess(process.argv.slice(2), process.env);
  process.exitCode = code;
}
