import { readFileSync } from 'node:fs';
import {
  WarpPactV2Error,
  contractsV2 as c,
  hexHash,
  orgBase,
  uuidV4,
  vaultBase,
  type OrgBase,
  type VaultBase,
} from './codecs.ts';
import type { WarpPactV2Client } from './client.ts';
import { buildOfflineRecoveryPlan, type OfflineRecoveryInput } from './recovery.ts';
import { VERB_BY_NAME, type VerbName } from './verbs.ts';

export type CliCommand =
  | { readonly kind: 'verb'; readonly verb: VerbName; readonly base: OrgBase | VaultBase; readonly flags: Readonly<Record<string, string>> }
  | { readonly kind: 'recovery-plan'; readonly inputFile: string };

export function parseCliArgs(argv: readonly string[]): CliCommand {
  if (argv.length === 0) throw new WarpPactV2Error('INVALID');
  const first = argv[0];
  if (first === 'recovery-plan') {
    const fileFlag = argv[1];
    const fileVal = argv[2];
    if (fileFlag !== '--input' || !fileVal || argv.length !== 3) {
      throw new WarpPactV2Error('INVALID');
    }
    return { kind: 'recovery-plan', inputFile: fileVal };
  }

  let cursor = 0;
  let network: string | undefined;
  let org: string | undefined;
  let account: string | undefined;
  let verb: VerbName | undefined;

  if (!first.startsWith('--')) {
    if (Object.hasOwn(VERB_BY_NAME, first)) {
      verb = first as VerbName;
      cursor = 1;
    } else if (first.includes('/')) {
      const parts = first.split('/');
      if (parts.length < 2 || parts.length > 3) throw new WarpPactV2Error('INVALID');
      [network, org, account] = parts;
      cursor = 1;
    }
  }

  const FORBIDDEN_FLAGS = new Set(['token', 'secret', 'private-key', 'mnemonic', 'skey']);
  const flags: Record<string, string> = {};
  while (cursor < argv.length) {
    const token = argv[cursor];
    if (!token.startsWith('--')) {
      if (!verb && Object.hasOwn(VERB_BY_NAME, token)) {
        verb = token as VerbName;
        cursor += 1;
        continue;
      }
      throw new WarpPactV2Error('INVALID');
    }
    const key = token.slice(2);
    if (FORBIDDEN_FLAGS.has(key)) throw new WarpPactV2Error('INVALID');
    const val = argv[cursor + 1];
    if (val === undefined || val.startsWith('--')) throw new WarpPactV2Error('INVALID');
    if (key === 'network') network = val;
    else if (key === 'org') org = val;
    else if (key === 'account') account = val;
    else if (key === 'base') {
      const parts = val.split('/');
      if (parts.length < 2 || parts.length > 3) throw new WarpPactV2Error('INVALID');
      [network, org, account] = parts;
    } else {
      flags[key] = val;
    }
    cursor += 2;
  }

  if (!verb) throw new WarpPactV2Error('INVALID');
  const spec = VERB_BY_NAME[verb];
  if (spec.requiresAccount) {
    const checked = vaultBase({ network, org, account });
    return { kind: 'verb', verb, base: checked, flags };
  }
  const checked = orgBase({ network, org });
  return { kind: 'verb', verb, base: checked, flags };
}

export async function runCli(
  argv: readonly string[],
  deps: { readonly client?: WarpPactV2Client; readonly readInputJson?: (path: string) => unknown },
): Promise<unknown> {
  const cmd = parseCliArgs(argv);
  if (cmd.kind === 'recovery-plan') {
    const raw = deps.readInputJson
      ? deps.readInputJson(cmd.inputFile)
      : JSON.parse(readFileSync(cmd.inputFile, 'utf8'));
    return buildOfflineRecoveryPlan(raw as OfflineRecoveryInput);
  }
  if (!deps.client) throw new WarpPactV2Error('AUTH');
  const { verb, base, flags } = cmd;

  switch (verb) {
    case 'select': {
      const after = flags.after;
      const limit = flags.limit !== undefined ? Number(flags.limit) : undefined;
      return deps.client.select(base as OrgBase, { after, limit });
    }
    case 'balance':
      return deps.client.balance(base as VaultBase);
    case 'permissions':
      return deps.client.permissions(base as VaultBase);
    case 'preview': {
      if (!flags.intent) throw new WarpPactV2Error('INVALID');
      const parsedIntent = c.intent(JSON.parse(flags.intent));
      return deps.client.preview(base as VaultBase, parsedIntent);
    }
    case 'pay': {
      if (!flags.intent || !flags.digest) throw new WarpPactV2Error('INVALID');
      const parsedIntent = c.intent(JSON.parse(flags.intent));
      const checkedDigest = hexHash(flags.digest);
      return deps.client.pay(base as VaultBase, parsedIntent, checkedDigest);
    }
    case 'status': {
      const opId = uuidV4(flags.op);
      const waitMs = flags['wait-ms'] !== undefined ? Number(flags['wait-ms']) : undefined;
      return deps.client.status(base as VaultBase, opId, { waitMs });
    }
    case 'receipt': {
      const receiptId = uuidV4(flags.receipt);
      return deps.client.receipt(base as VaultBase, receiptId);
    }
  }
}
