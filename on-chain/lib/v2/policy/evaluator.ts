import {
  action as parseAction,
  amount as parseAmount,
  encode,
  envelope as parseEnvelope,
  state as parseState,
} from '../../../../shared/v2/index.ts'
import type {
  Action,
  Failure,
  Policy,
  Scope,
  State,
} from '../../../../shared/v2/index.ts'
export type { Action, Failure, Policy, Scope, State }

export const MAX_UINT = 9223372036854775807n
export const MAX_INTERVAL_MS = 120000n
export const DAY_MS = 86400000n
export const WEEK_MS = 604800000n
export const WEEK_MONDAY_OFFSET_MS = 259200000n
export const MIN_CUSTOM_MS = 3600000n
export const MAX_CUSTOM_MS = 31622400000n
export const MAX_FEE_BPS = 100n

export const MAX_OWNERS = 5
export const MAX_BALANCES = 2
export const MAX_RULES = 2
export const MAX_WINDOWS = 4
export const MAX_HOURS = 4
export const MAX_MERCHANTS = 3
export const MAX_DENIED = 8
export const MAX_GRANTS = 2
export const MAX_COUNTERS = 60

export const SCOPE_VAULT = '0' as const
export const SCOPE_GRANT = '1' as const
export const SCOPE_MERCHANT = '2' as const

export const KIND_LIFE = '0' as const
export const KIND_DAY = '1' as const
export const KIND_WEEK = '2' as const
export const KIND_MONTH = '3' as const
export const KIND_CUSTOM = '4' as const

export type Asset = State['balances'][number]['asset']
export type Balance = State['balances'][number]
export type Owners = State['owners']
export type Recovery = NonNullable<State['recovery']>
export type Pending = NonNullable<State['pending']>
export type Settings = State['settings']
export type Merchant = Settings['merchants'][number]
export type Fee = Settings['fee']
export type AssetThreshold = Fee['thresholdByAsset'][number]
export type Grant = State['grants'][number]
export type Rule = Settings['vaultRules'][number]
export type Window = Rule['windows'][number]
export type HourSpan = Rule['hours'][number]
export type Counter = State['counters'][number]
export type CounterScope = Counter['scope']
export type CounterKind = Counter['kind']
export type Envelope = ReturnType<typeof parseEnvelope>

export const ADA_ASSET: Asset = { policy: '', name: '' }
const DEFAULT_VAULT_ID = '00'.repeat(32)
const KEY_HASH_RE = /^[a-f0-9]{56}$/
const HASH32_RE = /^[a-f0-9]{64}$/
const ADDRESS_RE = /^(?:[a-f0-9]{2}){29,128}$/

export class PolicyError extends Error {
  readonly code: Failure['code']
  readonly op: string | null = null
  readonly retryable = false
  readonly reason: string

  constructor(code: 'INVALID' | 'POLICY', reason: string, message?: string) {
    super(message ?? `${code}: ${reason}`)
    this.name = 'PolicyError'
    this.code = code
    this.reason = reason
  }
}

function minBig(a: bigint, b: bigint): bigint {
  return a <= b ? a : b
}

function maxBig(a: bigint, b: bigint): bigint {
  return a >= b ? a : b
}

function minOptBig(a: bigint | null, b: bigint | null): bigint | null {
  if (a === null) return b
  if (b === null) return a
  return minBig(a, b)
}

export function isUint(n: bigint): boolean {
  return n >= 0n && n <= MAX_UINT
}

export function isPosUint(n: bigint): boolean {
  return n >= 1n && n <= MAX_UINT
}

function isOptUint(v: string | null): boolean {
  return v === null || isUint(BigInt(v))
}

function parseUintString(raw: unknown, label: string): bigint {
  try {
    return BigInt(parseAmount(raw))
  } catch {
    throw new PolicyError('INVALID', `INVALID_${label.toUpperCase()}`, `Invalid ${label}`)
  }
}

export function vaultIdFromPolicy(policyId: string): string {
  if (!KEY_HASH_RE.test(policyId)) {
    throw new PolicyError('INVALID', 'INVALID_POLICY_ID', 'Expected 56-char lowercase hex policy ID')
  }
  return `${policyId}00000000`
}

export function normalizeVaultId(accountOrVaultId: string): string {
  if (HASH32_RE.test(accountOrVaultId)) return accountOrVaultId
  if (KEY_HASH_RE.test(accountOrVaultId)) return `${accountOrVaultId}00000000`
  throw new PolicyError('INVALID', 'INVALID_VAULT_ID', 'Expected 56-char policy or 64-char vault ID')
}

function resolveVaultId(s: State, explicitVaultId?: string): string {
  if (explicitVaultId !== undefined) return normalizeVaultId(explicitVaultId)
  const firstVaultCounter = s.counters.find(c => c.scope === SCOPE_VAULT)
  return firstVaultCounter ? firstVaultCounter.id : DEFAULT_VAULT_ID
}

function compareHex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function compareAsset(a: Asset, b: Asset): number {
  const byPolicy = compareHex(a.policy, b.policy)
  return byPolicy !== 0 ? byPolicy : compareHex(a.name, b.name)
}

export function assetEqual(a: Asset, b: Asset): boolean {
  return a.policy === b.policy && a.name === b.name
}

function assetKey(a: Asset): string {
  return `${a.policy}:${a.name}`
}

export function compareCounter(a: Counter, b: Counter): number {
  const byScope = compareHex(a.scope, b.scope)
  if (byScope !== 0) return byScope
  const byId = compareHex(a.id, b.id)
  if (byId !== 0) return byId
  const byAsset = compareAsset(a.asset, b.asset)
  if (byAsset !== 0) return byAsset
  return compareHex(a.kind, b.kind)
}

export function sortCounters(cs: readonly Counter[]): Counter[] {
  return [...cs].sort(compareCounter)
}

function allUnique<T>(xs: readonly T[], keyOf: (item: T) => string): boolean {
  const seen = new Set<string>()
  for (const x of xs) {
    const k = keyOf(x)
    if (seen.has(k)) return false
    seen.add(k)
  }
  return true
}

// ------------------------------------------------------------------ time ---

export function isValidInterval(lower: bigint, upper: bigint): boolean {
  return isUint(lower) && isUint(upper) && lower < upper
}

export function isBoundedPayInterval(lower: bigint, upper: bigint): boolean {
  return isValidInterval(lower, upper) && upper - lower <= MAX_INTERVAL_MS
}

export function hourOf(tMs: bigint): bigint {
  return (tMs % DAY_MS) / 3600000n
}

export function hoursAllowed(hours: readonly HourSpan[], lower: bigint, upper: bigint): boolean {
  if (hours.length === 0) return true
  const inSpans = (hr: bigint): boolean =>
    hours.some(h => hr >= BigInt(h.start) && hr < BigInt(h.end))
  return inSpans(hourOf(lower)) && inSpans(hourOf(upper - 1n))
}

/** Howard Hinnant civil_from_days: pure integer Gregorian UTC (year, month 1..12) for tMs >= 0. */
export function utcYearMonth(tMs: bigint): { year: bigint; month: bigint } {
  const days = tMs / DAY_MS
  const z = days + 719468n
  const era = z / 146097n
  const doe = z - era * 146097n
  const yoe = (doe - doe / 1460n + doe / 36524n - doe / 146096n) / 365n
  const y = yoe + era * 400n
  const doy = doe - (365n * yoe + yoe / 4n - yoe / 100n)
  const mp = (5n * doy + 2n) / 153n
  const month = mp < 10n ? mp + 3n : mp - 9n
  const year = month <= 2n ? y + 1n : y
  return { year, month }
}

export function dayIndex(tMs: bigint): bigint {
  return tMs / DAY_MS
}

export function weekIndex(tMs: bigint): bigint {
  return (tMs + WEEK_MONDAY_OFFSET_MS) / WEEK_MS
}

export function monthIndex(tMs: bigint): bigint {
  const { year, month } = utcYearMonth(tMs)
  return year * 12n + month - 1n
}

export function periodIndex(w: Window, tMs: bigint): bigint | null {
  const anchorMs = BigInt(w.anchorMs)
  const lengthMs = BigInt(w.lengthMs)
  if (!isUint(tMs) || !isUint(anchorMs) || !isUint(lengthMs) || tMs < anchorMs) {
    return null
  }
  if (w.kind === KIND_DAY) {
    return lengthMs === 0n || lengthMs === DAY_MS ? dayIndex(tMs) : null
  }
  if (w.kind === KIND_WEEK) {
    return lengthMs === 0n || lengthMs === WEEK_MS ? weekIndex(tMs) : null
  }
  if (w.kind === KIND_MONTH) {
    return monthIndex(tMs)
  }
  if (w.kind === KIND_CUSTOM) {
    if (lengthMs >= MIN_CUSTOM_MS && lengthMs <= MAX_CUSTOM_MS) {
      return (tMs - anchorMs) / lengthMs
    }
    return null
  }
  return null
}

export function windowPeriodIndex(w: Window, lower: bigint, upper: bigint): bigint | null {
  if (!isValidInterval(lower, upper)) return null
  const lo = periodIndex(w, lower)
  const hi = periodIndex(w, upper - 1n)
  return lo !== null && hi !== null && lo === hi ? lo : null
}

// ------------------------------------------------------------ validation ---

export function isValidOwners(o: Owners): boolean {
  const n = o.keys.length
  const threshold = BigInt(o.threshold)
  return (
    n >= 1 &&
    n <= MAX_OWNERS &&
    threshold >= 1n &&
    threshold <= BigInt(n) &&
    o.keys.every(k => KEY_HASH_RE.test(k)) &&
    allUnique(o.keys, k => k)
  )
}

export function isValidRecovery(r: Recovery | null): boolean {
  if (r === null) return true
  return isValidOwners(r.owners) && isPosUint(BigInt(r.delayMs))
}

export function isValidHourSpans(hours: readonly HourSpan[]): boolean {
  return (
    hours.length <= MAX_HOURS &&
    hours.every(h => {
      const start = BigInt(h.start)
      const end = BigInt(h.end)
      return start >= 0n && start < end && end <= 24n
    })
  )
}

export function isValidWindow(w: Window): boolean {
  const anchorMs = BigInt(w.anchorMs)
  const lengthMs = BigInt(w.lengthMs)
  let kindOk = false
  if (w.kind === KIND_DAY) {
    kindOk = lengthMs === 0n || lengthMs === DAY_MS
  } else if (w.kind === KIND_WEEK) {
    kindOk = lengthMs === 0n || lengthMs === WEEK_MS
  } else if (w.kind === KIND_MONTH) {
    kindOk = true
  } else if (w.kind === KIND_CUSTOM) {
    kindOk = lengthMs >= MIN_CUSTOM_MS && lengthMs <= MAX_CUSTOM_MS
  }
  return (
    kindOk &&
    isUint(anchorMs) &&
    isUint(lengthMs) &&
    isOptUint(w.cap) &&
    isOptUint(w.count)
  )
}

export function isValidWindows(ws: readonly Window[]): boolean {
  return (
    ws.length <= MAX_WINDOWS &&
    ws.every(isValidWindow) &&
    allUnique(ws, w => w.kind)
  )
}

function isValidAssetFormat(a: Asset): boolean {
  if (a.policy === '') return a.name === ''
  return KEY_HASH_RE.test(a.policy) && /^(?:[a-f0-9]{2}){0,32}$/.test(a.name)
}

export function isValidRule(r: Rule): boolean {
  return (
    isValidAssetFormat(r.asset) &&
    isOptUint(r.single) &&
    isOptUint(r.total) &&
    isOptUint(r.count) &&
    isValidWindows(r.windows) &&
    isValidHourSpans(r.hours) &&
    isOptUint(r.approvalAbove) &&
    isUint(BigInt(r.maxNetworkFee)) &&
    isUint(BigInt(r.maxAttachment)) &&
    isUint(BigInt(r.maxCollateral))
  )
}

export function isValidRules(rs: readonly Rule[], requireFiniteGrant: boolean): boolean {
  return (
    rs.length <= MAX_RULES &&
    rs.every(
      r => isValidRule(r) && (!requireFiniteGrant || (r.single !== null && r.total !== null)),
    ) &&
    allUnique(rs, r => assetKey(r.asset))
  )
}

export function isValidMerchant(m: Merchant): boolean {
  return (
    HASH32_RE.test(m.id) &&
    ADDRESS_RE.test(m.addressData) &&
    isValidRules(m.rules, false)
  )
}

export function isValidFee(f: Fee): boolean {
  const bps = BigInt(f.bps)
  return (
    bps >= 0n &&
    bps <= MAX_FEE_BPS &&
    ADDRESS_RE.test(f.destination) &&
    f.thresholdByAsset.length <= MAX_BALANCES &&
    f.thresholdByAsset.every(
      t => isValidAssetFormat(t.asset) && isPosUint(BigInt(t.threshold)),
    ) &&
    allUnique(f.thresholdByAsset, t => assetKey(t.asset))
  )
}

export function isValidSettings(s: Settings): boolean {
  return (
    isValidRules(s.vaultRules, false) &&
    s.merchants.length <= MAX_MERCHANTS &&
    s.merchants.every(isValidMerchant) &&
    allUnique(s.merchants, m => m.id) &&
    allUnique(s.merchants, m => m.addressData) &&
    s.deniedAddresses.length <= MAX_DENIED &&
    s.deniedAddresses.every(a => ADDRESS_RE.test(a)) &&
    allUnique(s.deniedAddresses, a => a) &&
    isValidFee(s.fee) &&
    isValidOwners(s.approvalOwners)
  )
}

export function isValidGrant(g: Grant, strictActive: boolean): boolean {
  const skOk = g.sessionKey === null || KEY_HASH_RE.test(g.sessionKey)
  const start = BigInt(g.start)
  const end = BigInt(g.end)
  const intervalOk = !strictActive || !g.active || start < end
  return (
    HASH32_RE.test(g.id) &&
    KEY_HASH_RE.test(g.key) &&
    skOk &&
    isUint(start) &&
    isUint(end) &&
    intervalOk &&
    isValidRules(g.rules, strictActive)
  )
}

export function isValidGrants(gs: readonly Grant[], strictActive: boolean): boolean {
  return (
    gs.length <= MAX_GRANTS &&
    gs.every(g => isValidGrant(g, strictActive)) &&
    allUnique(gs, g => g.id)
  )
}

export function isValidCounter(vaultId: string, c: Counter): boolean {
  const scopeOk =
    c.scope === SCOPE_VAULT
      ? c.id === vaultId
      : c.scope === SCOPE_GRANT || c.scope === SCOPE_MERCHANT
  const index = BigInt(c.index)
  const kindNum = Number(c.kind)
  const kindOk =
    c.kind === KIND_LIFE
      ? index === 0n
      : kindNum >= 1 && kindNum <= 4
  return (
    scopeOk &&
    HASH32_RE.test(c.id) &&
    isValidAssetFormat(c.asset) &&
    kindOk &&
    isUint(index) &&
    isUint(BigInt(c.spent)) &&
    isUint(BigInt(c.count))
  )
}

export function isValidCounters(vaultId: string, cs: readonly Counter[]): boolean {
  return (
    cs.length <= MAX_COUNTERS &&
    cs.every(c => isValidCounter(vaultId, c)) &&
    allUnique(cs, c => `${c.scope}:${c.id}:${assetKey(c.asset)}:${c.kind}`)
  )
}

export function isValidBalances(bs: readonly Balance[]): boolean {
  return (
    bs.length >= 1 &&
    bs.length <= MAX_BALANCES &&
    bs.every(
      b =>
        isValidAssetFormat(b.asset) &&
        isUint(BigInt(b.principal)) &&
        isUint(BigInt(b.accrued)),
    ) &&
    allUnique(bs, b => assetKey(b.asset))
  )
}

export function isValidState(vaultId: string, s: State): boolean {
  const pendingOk =
    s.pending === null ||
    (s.recovery !== null &&
      isValidOwners(s.pending.newOwners) &&
      isUint(BigInt(s.pending.startMs)))
  return (
    HASH32_RE.test(vaultId) &&
    isUint(BigInt(s.version)) &&
    isUint(BigInt(s.nonce)) &&
    isValidOwners(s.owners) &&
    isValidRecovery(s.recovery) &&
    isUint(BigInt(s.reserve)) &&
    isValidBalances(s.balances) &&
    isValidSettings(s.settings) &&
    isValidGrants(s.grants, false) &&
    isValidCounters(vaultId, s.counters) &&
    pendingOk
  )
}

// --------------------------------------------------------------- lookups ---

export function findRule(rules: readonly Rule[], asset: Asset): Rule | undefined {
  return rules.find(r => assetEqual(r.asset, asset))
}

export function findGrant(grants: readonly Grant[], id: string): Grant | undefined {
  return grants.find(g => g.id === id)
}

export function findMerchant(merchants: readonly Merchant[], id: string): Merchant | undefined {
  return merchants.find(m => m.id === id)
}

export function findBalance(balances: readonly Balance[], asset: Asset): Balance | undefined {
  return balances.find(b => assetEqual(b.asset, asset))
}

export function findThreshold(
  thresholds: readonly AssetThreshold[],
  asset: Asset,
): bigint | null {
  const found = thresholds.find(t => assetEqual(t.asset, asset))
  return found ? BigInt(found.threshold) : null
}

export function findCounter(
  counters: readonly Counter[],
  scope: CounterScope,
  id: string,
  asset: Asset,
  kind: CounterKind,
): Counter | undefined {
  return counters.find(
    c =>
      c.scope === scope &&
      c.id === id &&
      assetEqual(c.asset, asset) &&
      c.kind === kind,
  )
}

// ------------------------------------------------------- fee & ceilings ---

export function computeFee(bps: bigint, q: bigint): { fee: bigint; debit: bigint } | null {
  if (bps >= 0n && bps <= MAX_FEE_BPS && isPosUint(q)) {
    const fee = (q * bps) / 10000n
    const debit = q + fee
    if (isUint(debit)) return { fee, debit }
  }
  return null
}

export type EffectiveCeilings = {
  readonly maxNetworkFee: bigint
  readonly maxAttachment: bigint
  readonly maxCollateral: bigint
  readonly approvalAbove: bigint | null
}

export type PayExecutionBounds = {
  readonly networkFee?: string | bigint
  readonly attachment?: string | bigint
  readonly collateral?: string | bigint
}

export function effectiveCeilings(
  s: State,
  grantId: string,
  merchantId: string,
  asset: Asset,
): EffectiveCeilings | null {
  const vr = findRule(s.settings.vaultRules, asset)
  const g = findGrant(s.grants, grantId)
  const m = findMerchant(s.settings.merchants, merchantId)
  if (!vr || !g || !m) return null
  const gr = findRule(g.rules, asset)
  const mr = findRule(m.rules, asset)
  if (!gr || !mr) return null
  return {
    maxNetworkFee: minBig(
      BigInt(vr.maxNetworkFee),
      minBig(BigInt(gr.maxNetworkFee), BigInt(mr.maxNetworkFee)),
    ),
    maxAttachment: minBig(
      BigInt(vr.maxAttachment),
      minBig(BigInt(gr.maxAttachment), BigInt(mr.maxAttachment)),
    ),
    maxCollateral: minBig(
      BigInt(vr.maxCollateral),
      minBig(BigInt(gr.maxCollateral), BigInt(mr.maxCollateral)),
    ),
    approvalAbove: minOptBig(
      vr.approvalAbove === null ? null : BigInt(vr.approvalAbove),
      minOptBig(
        gr.approvalAbove === null ? null : BigInt(gr.approvalAbove),
        mr.approvalAbove === null ? null : BigInt(mr.approvalAbove),
      ),
    ),
  }
}

export function requiresApproval(s: State, act: Action): boolean | null {
  if (act.name !== 'Pay') return false
  let bps: bigint
  let q: bigint
  try {
    bps = BigInt(parseAmount(s.settings.fee.bps))
    q = BigInt(parseAmount(act.q))
  } catch {
    return null
  }
  const fees = computeFee(bps, q)
  const ceilings = effectiveCeilings(s, act.grant, act.merchant, act.asset)
  if (!fees || !ceilings) return null
  if (ceilings.approvalAbove === null) return false
  return fees.debit > ceilings.approvalAbove
}

function parseBoundUint(value: string | bigint, label: string): bigint {
  if (typeof value === 'bigint') {
    if (!isUint(value)) {
      throw new PolicyError('INVALID', `INVALID_${label.toUpperCase()}`, `${label} out of uint63 range`)
    }
    return value
  }
  return parseUintString(value, label)
}

export function checkExecutionBounds(
  rawState: State,
  grantId: string,
  merchantId: string,
  asset: Asset,
  bounds: PayExecutionBounds,
): EffectiveCeilings {
  let s: State
  try {
    s = parseState(rawState)
  } catch {
    throw new PolicyError('INVALID', 'INVALID_STATE', 'Malformed state object')
  }
  const ceilings = effectiveCeilings(s, grantId, merchantId, asset)
  if (!ceilings) {
    throw new PolicyError('POLICY', 'MISSING_POLICY_SCOPE', 'Missing vault, grant, or merchant rule for asset')
  }
  if (bounds.networkFee !== undefined) {
    const net = parseBoundUint(bounds.networkFee, 'network_fee')
    if (net > ceilings.maxNetworkFee) {
      throw new PolicyError('POLICY', 'NETWORK_FEE_EXCEEDED', 'Network fee exceeds effective ceiling')
    }
  }
  if (bounds.attachment !== undefined) {
    const att = parseBoundUint(bounds.attachment, 'attachment')
    if (att > ceilings.maxAttachment) {
      throw new PolicyError('POLICY', 'ATTACHMENT_EXCEEDED', 'Attachment lovelace exceeds effective ceiling')
    }
  }
  if (bounds.collateral !== undefined) {
    const col = parseBoundUint(bounds.collateral, 'collateral')
    if (col > ceilings.maxCollateral) {
      throw new PolicyError('POLICY', 'COLLATERAL_EXCEEDED', 'Collateral exceeds effective ceiling')
    }
  }
  return ceilings
}

export function maxPayAmountForDebit(maxDebit: bigint, bps: bigint): bigint {
  if (!isUint(maxDebit) || bps < 0n || bps > MAX_FEE_BPS) {
    throw new PolicyError('INVALID', 'INVALID_FEE_OR_DEBIT', 'Expected uint63 debit and 0..100 bps')
  }
  if (maxDebit === 0n) return 0n
  let q = (maxDebit * 10000n) / (10000n + bps)
  while (q > 0n && q + (q * bps) / 10000n > maxDebit) {
    q -= 1n
  }
  while (q + 1n <= MAX_UINT && q + 1n + ((q + 1n) * bps) / 10000n <= maxDebit) {
    q += 1n
  }
  return q
}

// ------------------------------------------------------------- authority ---

function countMatchingKeys(keys: readonly string[], signers: readonly string[]): bigint {
  const signerSet = new Set(signers)
  let count = 0n
  for (const k of keys) {
    if (signerSet.has(k)) count += 1n
  }
  return count
}

export function hasThreshold(owners: Owners, signers: readonly string[]): boolean {
  return isValidOwners(owners) && countMatchingKeys(owners.keys, signers) >= BigInt(owners.threshold)
}

function recoveryEqual(a: Recovery | null, b: Recovery | null): boolean {
  if (a === null || b === null) return a === b
  return (
    a.delayMs === b.delayMs &&
    a.owners.threshold === b.owners.threshold &&
    a.owners.keys.length === b.owners.keys.length &&
    a.owners.keys.every((k, i) => k === b.owners.keys[i])
  )
}

export function verifyAuthority(s: State, act: Action, signers: readonly string[]): boolean {
  if (act.name === 'Pay') {
    const g = findGrant(s.grants, act.grant)
    if (!g) return false
    const delegateOk = signers.includes(g.key)
    const sessionOk = g.sessionKey === null || signers.includes(g.sessionKey)
    const req = requiresApproval(s, act)
    const approvalOk =
      req === true
        ? hasThreshold(s.settings.approvalOwners, signers)
        : req === false
    return g.active && delegateOk && sessionOk && approvalOk
  }
  if (act.name === 'Start') {
    if (s.recovery === null) return false
    return hasThreshold(s.recovery.owners, signers) && hasThreshold(act.newOwners, signers)
  }
  if (act.name === 'Finish') {
    if (s.recovery === null || s.pending === null) return false
    return hasThreshold(s.recovery.owners, signers) && hasThreshold(s.pending.newOwners, signers)
  }
  if (act.name === 'Rotate') {
    const existingRecoveryOk =
      recoveryEqual(act.recovery, s.recovery) ||
      s.recovery === null ||
      hasThreshold(s.recovery.owners, signers)
    return (
      hasThreshold(s.owners, signers) &&
      hasThreshold(act.owners, signers) &&
      existingRecoveryOk
    )
  }
  return hasThreshold(s.owners, signers)
}

// ------------------------------------------------------- counter updates ---

function upsertCounter(counters: readonly Counter[], updated: Counter): Counter[] {
  const rest = counters.filter(
    c =>
      !(
        c.scope === updated.scope &&
        c.id === updated.id &&
        assetEqual(c.asset, updated.asset) &&
        c.kind === updated.kind
      ),
  )
  return [updated, ...rest]
}

function checkSingleCap(rule: Rule, debit: bigint): boolean {
  return rule.single === null || debit <= BigInt(rule.single)
}

function applyLifetimeCounter(
  counters: readonly Counter[],
  scope: CounterScope,
  id: string,
  rule: Rule,
  debit: bigint,
): Counter[] | null {
  const existing = findCounter(counters, scope, id, rule.asset, KIND_LIFE)
  const prevSpent = existing ? BigInt(existing.spent) : 0n
  const prevCount = existing ? BigInt(existing.count) : 0n
  const nextSpent = prevSpent + debit
  const nextCount = prevCount + 1n
  const totalOk = rule.total === null || nextSpent <= BigInt(rule.total)
  const countOk = rule.count === null || nextCount <= BigInt(rule.count)
  if (!isUint(nextSpent) || !isUint(nextCount) || !totalOk || !countOk) {
    return null
  }
  return upsertCounter(counters, {
    scope,
    id,
    asset: rule.asset,
    kind: KIND_LIFE,
    index: '0',
    spent: nextSpent.toString(),
    count: nextCount.toString(),
  })
}

function applyWindowCounter(
  counters: readonly Counter[],
  scope: CounterScope,
  id: string,
  asset: Asset,
  w: Window,
  debit: bigint,
  lower: bigint,
  upper: bigint,
): Counter[] | null {
  const idx = windowPeriodIndex(w, lower, upper)
  if (idx === null) return null
  const existing = findCounter(counters, scope, id, asset, w.kind)
  let prevSpent = 0n
  let prevCount = 0n
  if (existing) {
    const existingIdx = BigInt(existing.index)
    if (idx < existingIdx) return null
    if (idx === existingIdx) {
      prevSpent = BigInt(existing.spent)
      prevCount = BigInt(existing.count)
    }
  }
  const nextSpent = prevSpent + debit
  const nextCount = prevCount + 1n
  const capOk = w.cap === null || nextSpent <= BigInt(w.cap)
  const countOk = w.count === null || nextCount <= BigInt(w.count)
  if (!isUint(nextSpent) || !isUint(nextCount) || !capOk || !countOk) {
    return null
  }
  return upsertCounter(counters, {
    scope,
    id,
    asset,
    kind: w.kind,
    index: idx.toString(),
    spent: nextSpent.toString(),
    count: nextCount.toString(),
  })
}

function applyScopeCounters(
  counters: readonly Counter[],
  scope: CounterScope,
  id: string,
  rule: Rule,
  debit: bigint,
  lower: bigint,
  upper: bigint,
): Counter[] | null {
  let current = applyLifetimeCounter(counters, scope, id, rule, debit)
  if (current === null) return null
  for (const w of rule.windows) {
    current = applyWindowCounter(current, scope, id, rule.asset, w, debit, lower, upper)
    if (current === null) return null
  }
  return current
}

// --------------------------------------------------- remaining / available ---

function remainingForRule(
  counters: readonly Counter[],
  scope: CounterScope,
  id: string,
  rule: Rule,
  lower: bigint,
  upper: bigint,
): bigint | null {
  const lifeC = findCounter(counters, scope, id, rule.asset, KIND_LIFE)
  const lifeSpent = lifeC ? BigInt(lifeC.spent) : 0n
  const lifeCount = lifeC ? BigInt(lifeC.count) : 0n
  if (rule.count !== null && lifeCount >= BigInt(rule.count)) return 0n

  let curMin: bigint
  if (rule.single === null && rule.total === null) {
    curMin = MAX_UINT
  } else if (rule.single !== null && rule.total === null) {
    curMin = BigInt(rule.single)
  } else if (rule.single === null && rule.total !== null) {
    curMin = maxBig(0n, BigInt(rule.total) - lifeSpent)
  } else {
    curMin = minBig(
      BigInt(rule.single!),
      maxBig(0n, BigInt(rule.total!) - lifeSpent),
    )
  }

  for (const w of rule.windows) {
    const idx = windowPeriodIndex(w, lower, upper)
    if (idx === null) return null
    const wc = findCounter(counters, scope, id, rule.asset, w.kind)
    let wSpent = 0n
    let wCount = 0n
    if (wc) {
      const existingIdx = BigInt(wc.index)
      if (idx < existingIdx) return null
      if (idx === existingIdx) {
        wSpent = BigInt(wc.spent)
        wCount = BigInt(wc.count)
      }
    }
    if (w.count !== null && wCount >= BigInt(w.count)) return 0n
    if (w.cap !== null) {
      curMin = minBig(curMin, maxBig(0n, BigInt(w.cap) - wSpent))
    }
  }
  return curMin
}

export function availableFor(
  vaultId: string,
  rawState: State,
  grantId: string,
  merchantId: string,
  asset: Asset,
  lowerStr: string,
  upperStr: string,
): bigint | null {
  let s: State
  let normVaultId: string
  let lower: bigint
  let upper: bigint
  try {
    s = parseState(rawState)
    normVaultId = normalizeVaultId(vaultId)
    lower = parseUintString(lowerStr, 'lower')
    upper = parseUintString(upperStr, 'upper')
  } catch {
    return null
  }
  if (!isValidState(normVaultId, s) || !isBoundedPayInterval(lower, upper)) {
    return null
  }
  if (s.paused || s.pending !== null) return 0n

  const bal = findBalance(s.balances, asset)
  const vr = findRule(s.settings.vaultRules, asset)
  const g = findGrant(s.grants, grantId)
  const m = findMerchant(s.settings.merchants, merchantId)
  if (!bal || !vr || !g || !m) return 0n

  const gr = findRule(g.rules, asset)
  const mr = findRule(m.rules, asset)
  if (!gr || !mr) return 0n

  if (
    !g.active ||
    lower < BigInt(g.start) ||
    upper > BigInt(g.end) ||
    s.settings.deniedAddresses.includes(m.addressData) ||
    gr.single === null ||
    gr.total === null ||
    !hoursAllowed(vr.hours, lower, upper) ||
    !hoursAllowed(gr.hours, lower, upper) ||
    !hoursAllowed(mr.hours, lower, upper)
  ) {
    return 0n
  }

  const rv = remainingForRule(s.counters, SCOPE_VAULT, normVaultId, vr, lower, upper)
  const rg = remainingForRule(s.counters, SCOPE_GRANT, g.id, gr, lower, upper)
  const rm = remainingForRule(s.counters, SCOPE_MERCHANT, m.id, mr, lower, upper)
  if (rv === null || rg === null || rm === null) return 0n
  return minBig(BigInt(bal.principal), minBig(rv, minBig(rg, rm)))
}

// --------------------------------------------------- configure invariants ---

function windowsFrozen(prevWs: readonly Window[], nextWs: readonly Window[]): boolean {
  return prevWs.every(pw =>
    nextWs.some(
      nw =>
        nw.kind === pw.kind &&
        nw.anchorMs === pw.anchorMs &&
        nw.lengthMs === pw.lengthMs,
    ),
  )
}

function rulesFrozen(prevRs: readonly Rule[], nextRs: readonly Rule[]): boolean {
  return prevRs.every(pr => {
    const nr = findRule(nextRs, pr.asset)
    return nr !== undefined && windowsFrozen(pr.windows, nr.windows)
  })
}

function feeImmutable(prevF: Fee, nextF: Fee): boolean {
  return (
    nextF.bps === prevF.bps &&
    nextF.destination === prevF.destination &&
    prevF.thresholdByAsset.every(pt =>
      nextF.thresholdByAsset.some(
        nt => assetEqual(nt.asset, pt.asset) && nt.threshold === pt.threshold,
      ),
    )
  )
}

export function checkConfigure(
  prev: State,
  nextSettings: Settings,
  nextGrants: readonly Grant[],
): boolean {
  const merchantsOk = prev.settings.merchants.every(pm => {
    const nm = findMerchant(nextSettings.merchants, pm.id)
    return (
      nm !== undefined &&
      nm.addressData === pm.addressData &&
      rulesFrozen(pm.rules, nm.rules)
    )
  })
  const grantsOk = prev.grants.every(pg => {
    const ng = findGrant(nextGrants, pg.id)
    if (!ng) return false
    const tombOk =
      pg.active ||
      (!ng.active && ng.key === pg.key && ng.sessionKey === pg.sessionKey)
    return tombOk && rulesFrozen(pg.rules, ng.rules)
  })
  return (
    isValidSettings(nextSettings) &&
    isValidGrants(nextGrants, true) &&
    feeImmutable(prev.settings.fee, nextSettings.fee) &&
    rulesFrozen(prev.settings.vaultRules, nextSettings.vaultRules) &&
    merchantsOk &&
    grantsOk
  )
}

// ------------------------------------------------------- state evaluator ---

function updateBalanceFund(
  balances: readonly Balance[],
  asset: Asset,
  q: bigint,
): Balance[] | null {
  const existing = findBalance(balances, asset)
  if (existing) {
    const nextP = BigInt(existing.principal) + q
    if (!isUint(nextP)) return null
    return balances.map(item =>
      assetEqual(item.asset, asset)
        ? { asset: item.asset, principal: nextP.toString(), accrued: item.accrued }
        : item,
    )
  }
  if (balances.length >= MAX_BALANCES) return null
  const inserted = [...balances, { asset, principal: q.toString(), accrued: '0' }]
  return inserted.sort((a, b) => compareAsset(a.asset, b.asset))
}

function debitBalancePrincipal(
  balances: readonly Balance[],
  asset: Asset,
  debit: bigint,
  fee: bigint,
): Balance[] | null {
  const existing = findBalance(balances, asset)
  if (!existing) return null
  const nextP = BigInt(existing.principal) - debit
  const nextA = BigInt(existing.accrued) + fee
  if (nextP < 0n || !isUint(nextA)) return null
  return balances.map(item =>
    assetEqual(item.asset, asset)
      ? { asset: item.asset, principal: nextP.toString(), accrued: nextA.toString() }
      : item,
  )
}

function evalPay(
  vaultId: string,
  s: State,
  grantId: string,
  merchantId: string,
  asset: Asset,
  q: bigint,
  lower: bigint,
  upper: bigint,
): State {
  const nextNonce = BigInt(s.nonce) + 1n
  if (s.paused) {
    throw new PolicyError('POLICY', 'VAULT_PAUSED', 'Vault is paused')
  }
  if (!isBoundedPayInterval(lower, upper)) {
    throw new PolicyError('POLICY', 'INTERVAL_TOO_WIDE', 'Pay interval must satisfy 0 < upper - lower <= 120000 ms')
  }
  if (!isUint(nextNonce)) {
    throw new PolicyError('POLICY', 'NONCE_OVERFLOW', 'Nonce exceeds max uint64')
  }

  const g = findGrant(s.grants, grantId)
  if (!g) throw new PolicyError('POLICY', 'MISSING_GRANT', 'Grant not found')
  const m = findMerchant(s.settings.merchants, merchantId)
  if (!m) throw new PolicyError('POLICY', 'MISSING_MERCHANT', 'Merchant not found')
  const vr = findRule(s.settings.vaultRules, asset)
  if (!vr) throw new PolicyError('POLICY', 'MISSING_VAULT_RULE', 'Vault rule missing for asset')

  const fees = computeFee(BigInt(s.settings.fee.bps), q)
  if (!fees) throw new PolicyError('POLICY', 'FEE_OVERFLOW', 'Debit exceeds max uint64 or invalid fee')

  if (s.settings.deniedAddresses.includes(m.addressData)) {
    throw new PolicyError('POLICY', 'DENIED_ADDRESS', 'Merchant address is on deny list')
  }
  const gr = findRule(g.rules, asset)
  if (!gr) throw new PolicyError('POLICY', 'MISSING_GRANT_RULE', 'Grant rule missing for asset')
  const mr = findRule(m.rules, asset)
  if (!mr) throw new PolicyError('POLICY', 'MISSING_MERCHANT_RULE', 'Merchant rule missing for asset')

  if (!g.active) throw new PolicyError('POLICY', 'GRANT_REVOKED', 'Grant is inactive')
  if (lower < BigInt(g.start) || upper > BigInt(g.end)) {
    throw new PolicyError('POLICY', 'GRANT_EXPIRED', 'Validity interval outside grant bounds')
  }
  if (gr.single === null || gr.total === null) {
    throw new PolicyError('POLICY', 'UNBOUNDED_GRANT', 'Grant must specify finite single and total caps')
  }
  if (
    !hoursAllowed(vr.hours, lower, upper) ||
    !hoursAllowed(gr.hours, lower, upper) ||
    !hoursAllowed(mr.hours, lower, upper)
  ) {
    throw new PolicyError('POLICY', 'OUTSIDE_HOURS', 'Validity interval outside allowed UTC hours')
  }
  if (
    !checkSingleCap(vr, fees.debit) ||
    !checkSingleCap(gr, fees.debit) ||
    !checkSingleCap(mr, fees.debit)
  ) {
    throw new PolicyError('POLICY', 'SINGLE_CAP_EXCEEDED', 'Debit exceeds single-payment cap')
  }

  const nextBalances = debitBalancePrincipal(s.balances, asset, fees.debit, fees.fee)
  if (!nextBalances) {
    throw new PolicyError('POLICY', 'INSUFFICIENT_BALANCE', 'Insufficient balance or accrual overflow')
  }

  const cs1 = applyScopeCounters(s.counters, SCOPE_VAULT, vaultId, vr, fees.debit, lower, upper)
  if (!cs1) {
    throw new PolicyError('POLICY', 'VAULT_LIMIT_EXCEEDED', 'Vault limit, window, or period constraint failed')
  }
  const cs2 = applyScopeCounters(cs1, SCOPE_GRANT, g.id, gr, fees.debit, lower, upper)
  if (!cs2) {
    throw new PolicyError('POLICY', 'GRANT_LIMIT_EXCEEDED', 'Grant limit, window, or period constraint failed')
  }
  const cs3 = applyScopeCounters(cs2, SCOPE_MERCHANT, m.id, mr, fees.debit, lower, upper)
  if (!cs3) {
    throw new PolicyError('POLICY', 'MERCHANT_LIMIT_EXCEEDED', 'Merchant limit, window, or period constraint failed')
  }

  const sortedCs = sortCounters(cs3)
  if (sortedCs.length > MAX_COUNTERS) {
    throw new PolicyError('POLICY', 'MAX_COUNTERS_EXCEEDED', 'Counter table capacity exceeded')
  }

  return {
    ...s,
    nonce: nextNonce.toString(),
    balances: nextBalances,
    counters: sortedCs,
  }
}

export function evaluateState(
  rawState: State,
  rawAction: Action,
  lowerStr: string,
  upperStr: string,
  explicitVaultId?: string,
): State {
  let s: State
  let act: Action
  try {
    s = parseState(rawState)
  } catch {
    throw new PolicyError('INVALID', 'INVALID_STATE', 'Malformed state object')
  }
  try {
    act = parseAction(rawAction)
  } catch {
    throw new PolicyError('INVALID', 'INVALID_ACTION', 'Malformed action object')
  }
  const lower = parseUintString(lowerStr, 'lower')
  const upper = parseUintString(upperStr, 'upper')
  const vaultId = resolveVaultId(s, explicitVaultId)

  if (!isValidState(vaultId, s)) {
    throw new PolicyError('INVALID', 'INVALID_STATE_INVARIANTS', 'State fails semantic invariants')
  }
  if (!isValidInterval(lower, upper)) {
    throw new PolicyError('INVALID', 'INVALID_INTERVAL', 'Interval must satisfy 0 <= lower < upper <= max_uint')
  }

  if (s.pending !== null) {
    if (act.name === 'Cancel') {
      const nextV = BigInt(s.version) + 1n
      const nextN = BigInt(s.nonce) + 1n
      if (!isUint(nextV) || !isUint(nextN)) {
        throw new PolicyError('POLICY', 'COUNTER_OVERFLOW', 'Version or nonce overflow')
      }
      return {
        ...s,
        version: nextV.toString(),
        nonce: nextN.toString(),
        paused: false,
        pending: null,
      }
    }
    if (act.name === 'Finish') {
      if (s.recovery === null) {
        throw new PolicyError('POLICY', 'NO_RECOVERY', 'Recovery config missing')
      }
      const unlockMs = BigInt(s.pending.startMs) + BigInt(s.recovery.delayMs)
      const nextV = BigInt(s.version) + 1n
      const nextN = BigInt(s.nonce) + 1n
      if (!isUint(unlockMs) || lower < unlockMs || !isUint(nextV) || !isUint(nextN)) {
        throw new PolicyError('POLICY', 'RECOVERY_DELAY_ACTIVE', 'Recovery delay has not elapsed')
      }
      return {
        ...s,
        version: nextV.toString(),
        nonce: nextN.toString(),
        owners: s.pending.newOwners,
        paused: false,
        grants: s.grants.map(g => ({ ...g, active: false })),
        pending: null,
      }
    }
    throw new PolicyError('POLICY', 'PENDING_RECOVERY', 'Only Cancel or Finish allowed while recovery pending')
  }

  switch (act.name) {
    case 'Create': {
      const cleanBalances = s.balances.every(b => b.accrued === '0')
      const cleanCounters = s.counters.every(
        c => c.spent === '0' && c.count === '0' && c.index === '0',
      )
      if (
        s.version === '0' &&
        s.nonce === '0' &&
        !s.paused &&
        cleanBalances &&
        cleanCounters &&
        isValidGrants(s.grants, true)
      ) {
        return s
      }
      throw new PolicyError('POLICY', 'INVALID_CREATE_STATE', 'Create requires version 0, nonce 0, clean balances and counters')
    }
    case 'Fund': {
      const nextN = BigInt(s.nonce) + 1n
      const q = BigInt(act.q)
      if (!isValidAssetFormat(act.asset) || !isPosUint(q) || !isUint(nextN)) {
        throw new PolicyError('POLICY', 'INVALID_FUND', 'Invalid Fund asset, amount, or nonce overflow')
      }
      const nextBs = updateBalanceFund(s.balances, act.asset, q)
      if (!nextBs) {
        throw new PolicyError('POLICY', 'FUND_FAILED', 'Balance limit or uint64 overflow reached')
      }
      return { ...s, nonce: nextN.toString(), balances: nextBs }
    }
    case 'Configure': {
      const nextV = BigInt(s.version) + 1n
      const nextN = BigInt(s.nonce) + 1n
      if (!isUint(nextV) || !isUint(nextN) || !checkConfigure(s, act.settings, act.grants)) {
        throw new PolicyError('POLICY', 'CONFIGURE_VIOLATION', 'Configure violates frozen rules, immutable fee, or grant tombstones')
      }
      return {
        ...s,
        version: nextV.toString(),
        nonce: nextN.toString(),
        paused: act.paused,
        settings: act.settings,
        grants: act.grants,
      }
    }
    case 'Pay': {
      return evalPay(vaultId, s, act.grant, act.merchant, act.asset, BigInt(act.q), lower, upper)
    }
    case 'Withdraw': {
      const nextN = BigInt(s.nonce) + 1n
      const q = BigInt(act.q)
      if (!isValidAssetFormat(act.asset) || !isPosUint(q) || !isUint(nextN)) {
        throw new PolicyError('POLICY', 'INVALID_WITHDRAW', 'Invalid Withdraw parameters')
      }
      const nextBs = debitBalancePrincipal(s.balances, act.asset, q, 0n)
      if (!nextBs) {
        throw new PolicyError('POLICY', 'INSUFFICIENT_BALANCE', 'Withdraw exceeds principal')
      }
      return { ...s, nonce: nextN.toString(), balances: nextBs }
    }
    case 'Sweep': {
      const nextN = BigInt(s.nonce) + 1n
      if (!isValidAssetFormat(act.asset) || !isUint(nextN)) {
        throw new PolicyError('POLICY', 'INVALID_SWEEP', 'Invalid Sweep parameters')
      }
      const b = findBalance(s.balances, act.asset)
      if (!b) throw new PolicyError('POLICY', 'MISSING_BALANCE', 'Asset balance not found')
      const accrued = BigInt(b.accrued)
      const th = findThreshold(s.settings.fee.thresholdByAsset, act.asset)
      const thresholdOk = th === null ? accrued > 0n : accrued >= th && accrued > 0n
      if (!thresholdOk) {
        throw new PolicyError('POLICY', 'SWEEP_BELOW_THRESHOLD', 'Accrued fee below sweep threshold')
      }
      const nextBs = s.balances.map(item =>
        assetEqual(item.asset, act.asset)
          ? { asset: item.asset, principal: item.principal, accrued: '0' }
          : item,
      )
      return { ...s, nonce: nextN.toString(), balances: nextBs }
    }
    case 'Close': {
      const nextN = BigInt(s.nonce) + 1n
      if (!isUint(nextN)) {
        throw new PolicyError('POLICY', 'NONCE_OVERFLOW', 'Nonce overflow')
      }
      return {
        ...s,
        nonce: nextN.toString(),
        reserve: '0',
        balances: s.balances.map(b => ({ asset: b.asset, principal: '0', accrued: '0' })),
        grants: s.grants.map(g => ({ ...g, active: false })),
      }
    }
    case 'Rotate': {
      const nextV = BigInt(s.version) + 1n
      const nextN = BigInt(s.nonce) + 1n
      if (
        !isUint(nextV) ||
        !isUint(nextN) ||
        !isValidOwners(act.owners) ||
        !isValidRecovery(act.recovery)
      ) {
        throw new PolicyError('POLICY', 'INVALID_ROTATE', 'Invalid owners or recovery config')
      }
      return {
        ...s,
        version: nextV.toString(),
        nonce: nextN.toString(),
        owners: act.owners,
        recovery: act.recovery,
      }
    }
    case 'Start': {
      if (s.recovery === null) {
        throw new PolicyError('POLICY', 'NO_RECOVERY', 'Recovery config missing')
      }
      const nextV = BigInt(s.version) + 1n
      const nextN = BigInt(s.nonce) + 1n
      if (!isUint(nextV) || !isUint(nextN) || !isValidOwners(act.newOwners)) {
        throw new PolicyError('POLICY', 'INVALID_START', 'Invalid recovery target owners')
      }
      return {
        ...s,
        version: nextV.toString(),
        nonce: nextN.toString(),
        paused: true,
        pending: { newOwners: act.newOwners, startMs: upper.toString() },
      }
    }
    case 'Cancel': {
      throw new PolicyError('POLICY', 'NO_PENDING_RECOVERY', 'Cancel requires pending recovery')
    }
    case 'Finish': {
      throw new PolicyError('POLICY', 'NO_PENDING_RECOVERY', 'Finish requires pending recovery')
    }
    case 'Allocate': {
      const nextN = BigInt(s.nonce) + 1n
      const q = BigInt(act.q)
      if (
        !ADDRESS_RE.test(act.targetAddress) ||
        !HASH32_RE.test(act.datumHash) ||
        !isValidAssetFormat(act.asset) ||
        !isPosUint(q) ||
        !isUint(nextN)
      ) {
        throw new PolicyError('POLICY', 'INVALID_ALLOCATE', 'Invalid Allocate parameters')
      }
      const nextBs = debitBalancePrincipal(s.balances, act.asset, q, 0n)
      if (!nextBs) {
        throw new PolicyError('POLICY', 'INSUFFICIENT_BALANCE', 'Allocation exceeds principal')
      }
      return { ...s, nonce: nextN.toString(), balances: nextBs }
    }
  }
}

export function tryEvaluateState(
  vaultId: string,
  s: State,
  act: Action,
  lower: string,
  upper: string,
): State | null {
  try {
    return evaluateState(s, act, lower, upper, vaultId)
  } catch {
    return null
  }
}

export function validateContinuation(
  vaultId: string,
  rawPrev: State,
  rawEnv: Envelope,
  rawNext: State,
  lower: string,
  upper: string,
  signers: readonly string[],
): boolean {
  let prev: State
  let env: Envelope
  let next: State
  let normVaultId: string
  try {
    prev = parseState(rawPrev)
    env = parseEnvelope(rawEnv)
    next = parseState(rawNext)
    normVaultId = normalizeVaultId(vaultId)
  } catch {
    return false
  }

  const reserveDelta = BigInt(env.reserveIncrease)
  const reserveOk =
    env.action.name === 'Fund'
      ? reserveDelta === 0n || (isUint(reserveDelta) && assetEqual(env.action.asset, ADA_ASSET))
      : reserveDelta === 0n
  const nextReserve = BigInt(prev.reserve) + reserveDelta

  if (
    env.version !== prev.version ||
    env.nonce !== prev.nonce ||
    !reserveOk ||
    !isUint(nextReserve) ||
    !verifyAuthority(prev, env.action, signers)
  ) {
    return false
  }

  const expected = tryEvaluateState(normVaultId, prev, env.action, lower, upper)
  if (expected === null) return false

  const expectedWithReserve: State =
    env.action.name === 'Close'
      ? expected
      : { ...expected, reserve: nextReserve.toString() }

  return encode(parseState, next) === encode(parseState, expectedWithReserve)
}

export class PolicyEvaluator implements Policy {
  readonly vaultId: string | undefined

  constructor(accountOrVaultId?: string) {
    this.vaultId =
      accountOrVaultId === undefined ? undefined : normalizeVaultId(accountOrVaultId)
  }

  async evaluate(
    s: State,
    act: Action,
    lower: string,
    upper: string,
  ): Promise<State> {
    return evaluateState(s, act, lower, upper, this.vaultId)
  }

  requiresApproval(s: State, act: Action): boolean | null {
    return requiresApproval(s, act)
  }

  effectiveCeilings(
    s: State,
    grantId: string,
    merchantId: string,
    asset: Asset,
  ): EffectiveCeilings | null {
    return effectiveCeilings(s, grantId, merchantId, asset)
  }

  availableFor(
    s: State,
    grantId: string,
    merchantId: string,
    asset: Asset,
    lowerStr: string,
    upperStr: string,
  ): bigint | null {
    let parsed: State
    try {
      parsed = parseState(s)
    } catch {
      return null
    }
    const vId = resolveVaultId(parsed, this.vaultId)
    return availableFor(vId, parsed, grantId, merchantId, asset, lowerStr, upperStr)
  }

  verifyAuthority(s: State, act: Action, signers: readonly string[]): boolean {
    return verifyAuthority(s, act, signers)
  }

  validateContinuation(
    prev: State,
    env: Envelope,
    next: State,
    lower: string,
    upper: string,
    signers: readonly string[],
  ): boolean {
    let parsedPrev: State
    try {
      parsedPrev = parseState(prev)
    } catch {
      return false
    }
    const vId = resolveVaultId(parsedPrev, this.vaultId)
    return validateContinuation(vId, parsedPrev, env, next, lower, upper, signers)
  }

  checkExecutionBounds(
    s: State,
    grantId: string,
    merchantId: string,
    asset: Asset,
    bounds: PayExecutionBounds,
  ): EffectiveCeilings {
    return checkExecutionBounds(s, grantId, merchantId, asset, bounds)
  }
}

export function createPolicy(accountOrVaultId?: string): PolicyEvaluator {
  return new PolicyEvaluator(accountOrVaultId)
}

export function createPolicyForVault(): (scope: Pick<Scope, 'account'>) => PolicyEvaluator {
  return (scope: Pick<Scope, 'account'>) => createPolicy(scope.account)
}

export const policy: PolicyEvaluator = createPolicy()

export async function evaluate(
  s: State,
  act: Action,
  lower: string,
  upper: string,
): Promise<State> {
  return evaluateState(s, act, lower, upper)
}
