import type { Intent, Read, State } from '@warppact/contracts-v2';

export type BrowserPreviewInput = {
  readonly read: Read;
  readonly intent: Intent;
  readonly grantId: string;
  readonly lowerMs: string;
  readonly upperMs: string;
  readonly networkFee: string;
  readonly attachment: string;
  readonly collateral: string;
  readonly reservedForAsset?: string;
};

export type BrowserPreviewResult =
  | {
      readonly permitted: true;
      readonly q: string;
      readonly fee: string;
      readonly debit: string;
      readonly networkFee: string;
      readonly attachment: string;
      readonly collateral: string;
      readonly principalBefore: string;
      readonly principalAfter: string;
      readonly approvalRequired: boolean;
      readonly remainingGrantBudget: string | null;
      readonly warnings: readonly string[];
    }
  | {
      readonly permitted: false;
      readonly code: 'STALE' | 'POLICY' | 'INVALID';
      readonly reason: string;
      readonly q: string;
      readonly fee: string;
      readonly debit: string;
    };

const DAY_MS = 86400000n;
const MAX_VALIDITY_SPAN_MS = 120000n;

function sameAsset(
  a: { readonly policy: string; readonly name: string },
  b: { readonly policy: string; readonly name: string },
): boolean {
  return a.policy === b.policy && a.name === b.name;
}

function periodIndex(
  kind: '1' | '2' | '3' | '4',
  ms: bigint,
  anchorMs: bigint,
  lengthMs: bigint,
): bigint | null {
  if (kind === '1') {
    return ms / DAY_MS;
  }
  if (kind === '2') {
    // 1970-01-01 is Thursday; +3 days aligns Monday 1970-01-05 to week boundary.
    return (ms / DAY_MS + 3n) / 7n;
  }
  if (kind === '3') {
    const d = new Date(Number(ms));
    if (Number.isNaN(d.getTime())) return null;
    return BigInt(d.getUTCFullYear() * 12 + d.getUTCMonth());
  }
  if (ms < anchorMs || lengthMs <= 0n) return null;
  return (ms - anchorMs) / lengthMs;
}

function findCounter(
  state: State,
  scope: '0' | '1' | '2',
  id: string,
  asset: { readonly policy: string; readonly name: string },
  kind: '0' | '1' | '2' | '3' | '4',
  index: bigint,
): { readonly spent: bigint; readonly count: bigint } {
  const match = state.counters.find(
    (entry) =>
      entry.scope === scope &&
      entry.id === id &&
      sameAsset(entry.asset, asset) &&
      entry.kind === kind &&
      entry.index === index.toString(),
  );
  return match ? { spent: BigInt(match.spent), count: BigInt(match.count) } : { spent: 0n, count: 0n };
}

export function computeFee(q: bigint, bps: bigint): bigint {
  return (q * bps) / 10000n;
}

export function computeBrowserPreview(input: BrowserPreviewInput): BrowserPreviewResult {
  const state = input.read.state;
  const q = BigInt(input.intent.q);
  const bps = BigInt(state.settings.fee.bps);
  const fee = computeFee(q, bps);
  const debit = q + fee;

  if (input.read.confidence === 'stale') {
    return {
      permitted: false,
      code: 'STALE',
      reason: 'Chain state is stale; writes and live payment execution are blocked.',
      q: q.toString(),
      fee: fee.toString(),
      debit: debit.toString(),
    };
  }

  const lower = BigInt(input.lowerMs);
  const upper = BigInt(input.upperMs);
  if (upper <= lower || upper - lower > MAX_VALIDITY_SPAN_MS) {
    return {
      permitted: false,
      code: 'INVALID',
      reason: 'Validity interval must satisfy 0 < upper - lower <= 120000 ms.',
      q: q.toString(),
      fee: fee.toString(),
      debit: debit.toString(),
    };
  }

  if (state.paused || state.pending !== null) {
    return {
      permitted: false,
      code: 'POLICY',
      reason: state.paused
        ? 'Vault is paused; agent payments are suspended.'
        : 'Pending recovery freeze blocks agent payments.',
      q: q.toString(),
      fee: fee.toString(),
      debit: debit.toString(),
    };
  }

  const grant = state.grants.find((g) => g.id === input.grantId);
  if (!grant || !grant.active) {
    return {
      permitted: false,
      code: 'POLICY',
      reason: 'Delegate grant is missing or revoked.',
      q: q.toString(),
      fee: fee.toString(),
      debit: debit.toString(),
    };
  }

  if (lower < BigInt(grant.start) || upper > BigInt(grant.end)) {
    return {
      permitted: false,
      code: 'POLICY',
      reason: 'Payment validity interval lies outside the active grant window or has expired.',
      q: q.toString(),
      fee: fee.toString(),
      debit: debit.toString(),
    };
  }

  const merchant = state.settings.merchants.find((m) => m.id === input.intent.merchant);
  if (!merchant) {
    return {
      permitted: false,
      code: 'POLICY',
      reason: 'Merchant is not present in the approved allowlist.',
      q: q.toString(),
      fee: fee.toString(),
      debit: debit.toString(),
    };
  }

  if (state.settings.deniedAddresses.includes(merchant.addressData)) {
    return {
      permitted: false,
      code: 'POLICY',
      reason: 'Merchant address is listed on the vault denied-address blocklist.',
      q: q.toString(),
      fee: fee.toString(),
      debit: debit.toString(),
    };
  }

  const vaultRule = state.settings.vaultRules.find((r) => sameAsset(r.asset, input.intent.asset));
  const grantRule = grant.rules.find((r) => sameAsset(r.asset, input.intent.asset));
  const merchantRule = merchant.rules.find((r) => sameAsset(r.asset, input.intent.asset));
  if (!vaultRule || !grantRule || !merchantRule) {
    return {
      permitted: false,
      code: 'POLICY',
      reason: 'Exact asset policy rule is missing on vault, grant, or merchant scope.',
      q: q.toString(),
      fee: fee.toString(),
      debit: debit.toString(),
    };
  }

  const bal = state.balances.find((b) => sameAsset(b.asset, input.intent.asset));
  const reserved = BigInt(input.reservedForAsset ?? '0');
  const principal = bal ? BigInt(bal.principal) : 0n;
  const availablePrincipal = principal > reserved ? principal - reserved : 0n;
  if (debit > availablePrincipal) {
    return {
      permitted: false,
      code: 'POLICY',
      reason: 'Debit (amount + platform fee) exceeds confirmed principal available after reservations.',
      q: q.toString(),
      fee: fee.toString(),
      debit: debit.toString(),
    };
  }

  const networkFee = BigInt(input.networkFee);
  const attachment = BigInt(input.attachment);
  const collateral = BigInt(input.collateral);

  const scopes: readonly {
    readonly label: string;
    readonly scope: '0' | '1' | '2';
    readonly id: string;
    readonly rule: typeof vaultRule;
  }[] = [
    { label: 'vault', scope: '0', id: '0'.repeat(64), rule: vaultRule },
    { label: 'grant', scope: '1', id: grant.id, rule: grantRule },
    { label: 'merchant', scope: '2', id: merchant.id, rule: merchantRule },
  ];

  let approvalRequired = false;
  let remainingGrantBudget: string | null = null;

  for (const s of scopes) {
    const r = s.rule;
    if (networkFee > BigInt(r.maxNetworkFee)) {
      return {
        permitted: false,
        code: 'POLICY',
        reason: `Network fee exceeds ${s.label} maxNetworkFee ceiling.`,
        q: q.toString(),
        fee: fee.toString(),
        debit: debit.toString(),
      };
    }
    if (attachment > BigInt(r.maxAttachment)) {
      return {
        permitted: false,
        code: 'POLICY',
        reason: `Token attachment exceeds ${s.label} maxAttachment ceiling.`,
        q: q.toString(),
        fee: fee.toString(),
        debit: debit.toString(),
      };
    }
    if (collateral > BigInt(r.maxCollateral)) {
      return {
        permitted: false,
        code: 'POLICY',
        reason: `Collateral exposure exceeds ${s.label} maxCollateral ceiling.`,
        q: q.toString(),
        fee: fee.toString(),
        debit: debit.toString(),
      };
    }
    if (r.single !== null && debit > BigInt(r.single)) {
      return {
        permitted: false,
        code: 'POLICY',
        reason: `Debit exceeds ${s.label} per-payment single cap.`,
        q: q.toString(),
        fee: fee.toString(),
        debit: debit.toString(),
      };
    }
    if (r.approvalAbove !== null && debit > BigInt(r.approvalAbove)) {
      approvalRequired = true;
    }

    if (r.hours.length > 0) {
      const lowerHour = (lower / 3600000n) % 24n;
      const upperHour = ((upper - 1n) / 3600000n) % 24n;
      const hourOk = r.hours.some(
        (h) =>
          lowerHour >= BigInt(h.start) &&
          lowerHour < BigInt(h.end) &&
          upperHour >= BigInt(h.start) &&
          upperHour < BigInt(h.end),
      );
      if (!hourOk) {
        return {
          permitted: false,
          code: 'POLICY',
          reason: `Payment timestamp falls outside allowed UTC hours for ${s.label}.`,
          q: q.toString(),
          fee: fee.toString(),
          debit: debit.toString(),
        };
      }
    }

    const life = findCounter(state, s.scope, s.id, input.intent.asset, '0', 0n);
    if (r.total !== null) {
      const totalCap = BigInt(r.total);
      if (life.spent + debit > totalCap) {
        return {
          permitted: false,
          code: 'POLICY',
          reason: `Debit exceeds ${s.label} remaining lifetime cap.`,
          q: q.toString(),
          fee: fee.toString(),
          debit: debit.toString(),
        };
      }
      if (s.scope === '1') {
        remainingGrantBudget = (totalCap - (life.spent + debit)).toString();
      }
    }
    if (r.count !== null && life.count + 1n > BigInt(r.count)) {
      return {
        permitted: false,
        code: 'POLICY',
        reason: `Transaction count limit exhausted for ${s.label}.`,
        q: q.toString(),
        fee: fee.toString(),
        debit: debit.toString(),
      };
    }

    for (const w of r.windows) {
      const idxLower = periodIndex(w.kind, lower, BigInt(w.anchorMs), BigInt(w.lengthMs));
      const idxUpper = periodIndex(w.kind, upper - 1n, BigInt(w.anchorMs), BigInt(w.lengthMs));
      if (idxLower === null || idxUpper === null || idxLower !== idxUpper) {
        return {
          permitted: false,
          code: 'POLICY',
          reason: `Validity interval crosses a ${s.label} period boundary (window kind ${w.kind}).`,
          q: q.toString(),
          fee: fee.toString(),
          debit: debit.toString(),
        };
      }
      const pCounter = findCounter(state, s.scope, s.id, input.intent.asset, w.kind, idxLower);
      if (w.cap !== null && pCounter.spent + debit > BigInt(w.cap)) {
        return {
          permitted: false,
          code: 'POLICY',
          reason: `Debit exceeds ${s.label} period window cap (kind ${w.kind}).`,
          q: q.toString(),
          fee: fee.toString(),
          debit: debit.toString(),
        };
      }
      if (w.count !== null && pCounter.count + 1n > BigInt(w.count)) {
        return {
          permitted: false,
          code: 'POLICY',
          reason: `Period transaction count exhausted for ${s.label} (kind ${w.kind}).`,
          q: q.toString(),
          fee: fee.toString(),
          debit: debit.toString(),
        };
      }
    }
  }

  const warnings: string[] = [];
  if (input.read.confidence === 'pending') {
    warnings.push('Readback is pending; wait for 3 canonical blocks before assuming settlement.');
  }
  if (approvalRequired) {
    warnings.push('Amount exceeds approvalAbove threshold; owner quorum witness is required.');
  }

  return {
    permitted: true,
    q: q.toString(),
    fee: fee.toString(),
    debit: debit.toString(),
    networkFee: networkFee.toString(),
    attachment: attachment.toString(),
    collateral: collateral.toString(),
    principalBefore: principal.toString(),
    principalAfter: (principal - debit).toString(),
    approvalRequired,
    remainingGrantBudget,
    warnings,
  };
}

export type PolicyUpdateCheck = {
  readonly valid: boolean;
  readonly nextVersion: string;
  readonly countersPreserved: boolean;
  readonly tombstoneViolations: readonly string[];
  readonly revokedGrantIds: readonly string[];
  readonly addedGrantIds: readonly string[];
  readonly requiresOwnerSignature: true;
  readonly effectiveCondition: 'confirmed-on-chain-only';
  readonly errors: readonly string[];
};

export function validatePolicyUpdate(
  prevState: State,
  nextGrants: State['grants'],
  nextCounters: State['counters'],
): PolicyUpdateCheck {
  const errors: string[] = [];
  const tombstoneViolations: string[] = [];

  // Every previous counter must keep its identity and never regress spent or count.
  let countersPreserved = true;
  for (const prev of prevState.counters) {
    const match = nextCounters.find(
      (n) =>
        n.scope === prev.scope &&
        n.id === prev.id &&
        sameAsset(n.asset, prev.asset) &&
        n.kind === prev.kind &&
        n.index === prev.index,
    );
    if (!match || BigInt(match.spent) < BigInt(prev.spent) || BigInt(match.count) < BigInt(prev.count)) {
      countersPreserved = false;
      errors.push(
        `Counter ${prev.scope}:${prev.id} kind=${prev.kind} index=${prev.index} was reset or reduced.`,
      );
    }
  }

  const revokedGrantIds: string[] = [];
  const addedGrantIds: string[] = [];
  for (const prevGrant of prevState.grants) {
    const nextMatch = nextGrants.find((g) => g.id === prevGrant.id);
    if (!nextMatch) {
      revokedGrantIds.push(prevGrant.id);
      if (!prevGrant.active) {
        tombstoneViolations.push(prevGrant.id);
        errors.push(`Inactive grant slot ${prevGrant.id} was removed instead of kept tombstoned.`);
      }
    } else if (!prevGrant.active && nextMatch.active) {
      tombstoneViolations.push(prevGrant.id);
      errors.push(`Revoked grant ${prevGrant.id} cannot be re-activated in place.`);
    } else if (prevGrant.active && !nextMatch.active) {
      revokedGrantIds.push(prevGrant.id);
    }
  }

  for (const ng of nextGrants) {
    if (!prevState.grants.some((pg) => pg.id === ng.id)) {
      addedGrantIds.push(ng.id);
    }
  }

  return {
    valid: errors.length === 0,
    nextVersion: (BigInt(prevState.version) + 1n).toString(),
    countersPreserved,
    tombstoneViolations,
    revokedGrantIds,
    addedGrantIds,
    requiresOwnerSignature: true,
    effectiveCondition: 'confirmed-on-chain-only',
    errors,
  };
}
