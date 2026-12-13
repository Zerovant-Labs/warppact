// Wire schemas only. A successful decode never establishes financial authority.
type Decode<T> = (input: unknown) => T
type Shape = Record<string, Decode<unknown>>
function invalid(): never { throw new TypeError('INVALID') }
function record<S extends Shape>(shape: S) {
  type Result = { readonly [K in keyof S]: ReturnType<S[K]> }
  return (x: unknown): Result => {
    if (!x || typeof x !== 'object' || Object.getPrototypeOf(x) !== Object.prototype) invalid()
    const obj = x as Record<string, unknown>
    if (Object.keys(obj).length !== Object.keys(shape).length) invalid()
    return Object.fromEntries(Object.entries(shape).map(([k, parse]) => {
      if (!Object.hasOwn(obj, k)) invalid()
      return [k, parse(obj[k])]
    })) as Result
  }
}
function maybe<T>(parse: Decode<T>): Decode<T | null> {
  return x => x === null ? null : parse(x)
}
function list<T>(parse: Decode<T>, max: number, min = 0): Decode<readonly T[]> {
  return x => Array.isArray(x) && x.length >= min && x.length <= max ? Array.from(x, parse) : invalid()
}
function choice<const T extends string[]>(...values: T): Decode<T[number]> {
  return x => typeof x === 'string' && values.includes(x) ? x : invalid()
}
const text = (pattern: RegExp): Decode<string> => x =>
  typeof x === 'string' && pattern.test(x) ? x : invalid()
const bool: Decode<boolean> = x => typeof x === 'boolean' ? x : invalid()
const hash = text(/^[a-f0-9]{64}$/)
const key = text(/^[a-f0-9]{56}$/)
const uuid = text(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
const ref = text(/^[a-f0-9]{64}#(0|[1-9][0-9]{0,4})$/)
const address = text(/^(?:[a-f0-9]{2}){29,128}$/)
export function amount(x: unknown): string {
  const q = text(/^(0|[1-9][0-9]{0,18})$/)(x)
  return BigInt(q) <= 9223372036854775807n ? q : invalid()
}
const positive: Decode<string> = x => x === '0' ? invalid() : amount(x)
export function asset(x: unknown) {
  const a = record({ policy: text(/^(?:[a-f0-9]{56})?$/), name: text(/^(?:[a-f0-9]{2}){0,32}$/) })(x)
  return !a.policy && a.name ? invalid() : a
}
export const scope = record({network: hash, org: uuid, account: key, principal: uuid})
const point = record({slot: amount, block: hash})
const owners = record({threshold: positive, keys: list(key, 5, 1)})
const window = record({kind: choice('1','2','3','4'), anchorMs: amount, lengthMs: amount,
  cap: maybe(amount), count: maybe(amount)})
const rules = list(record({asset, single: maybe(amount), total: maybe(amount), count: maybe(amount),
  windows: list(window, 4), hours: list(record({start: amount, end: amount}), 4),
  approvalAbove: maybe(amount), maxNetworkFee: amount, maxAttachment: amount, maxCollateral: amount}), 2)
const settings = record({vaultRules: rules,
  merchants: list(record({id: hash, addressData: address, rules}), 3),
  deniedAddresses: list(address, 8), fee: record({bps: amount, destination: address,
    thresholdByAsset: list(record({asset, threshold: positive}), 2)}), approvalOwners: owners})
const grant = record({id: hash, key, sessionKey: maybe(key), start: amount, end: amount, active: bool, rules})
const grants = list(grant, 2)
const recovery = maybe(record({owners, delayMs: positive}))
export const state = record({version: amount, nonce: amount, owners, recovery, paused: bool, reserve: amount,
  balances: list(record({asset, principal: amount, accrued: amount}), 2, 1), settings, grants,
  counters: list(record({scope: choice('0','1','2'), id: hash, asset,
    kind: choice('0','1','2','3','4'), index: amount, spent: amount, count: amount}), 60),
  pending: maybe(record({newOwners: owners, startMs: amount}))})
export const actions = {
  Create: record({}), Fund: record({asset,q:positive}), Configure: record({settings,grants,paused:bool}),
  Pay: record({grant:hash,merchant:hash,asset,q:positive,intent:hash}),
  Withdraw: record({asset,q:positive}), Sweep: record({asset}), Close: record({}),
  Rotate: record({owners,recovery}), Start: record({newOwners:owners}), Cancel: record({}),
  Finish: record({}), Allocate: record({targetAddress:address,datumHash:hash,asset,q:positive})
}
type Tag = keyof typeof actions
export type Action = {[K in Tag]: {name:K} & ReturnType<typeof actions[K]>}[Tag]
export function action(x: unknown): Action {
  if (!x || typeof x !== 'object' || !Object.hasOwn(x,'name')) invalid()
  const {name,...args} = x as Record<string,unknown>
  if (typeof name !== 'string' || !Object.hasOwn(actions,name)) invalid()
  return {name,...actions[name as Tag](args)} as Action
}
export const envelope = record({ref, version:amount, nonce:amount, reserveIncrease:amount, action})
const rawIntent = record({key:uuid,rail:choice('direct','x402','merchant'),merchant:hash,asset,q:positive,
  resource:maybe(text(/^https:\/\/[^\s]{1,2048}$/)),quoteId:maybe(uuid)})
export function intent(x: unknown) {
  const i = rawIntent(x)
  if (i.rail === 'direct' ? i.resource || i.quoteId : !i.resource || !i.quoteId) invalid()
  return i
}
export const preview = record({ref,version:amount,q:positive,fee:amount,reserve:amount,networkFee:amount,
  attachment:amount,collateral:amount,upper:amount,digest:hash})
const delivery = choice('none','waiting','delivered','disputed')
export const operation = record({id:uuid,status:choice('requested','validated','constructed','signed',
  'submitted','pending','confirmed','rejected','failed','reconciliation-required'),tx:maybe(hash),
  delivery,receiptId:maybe(uuid)})
export const receipt = record({id:uuid,op:uuid,tx:hash,point:maybe(point),asset,q:positive,fee:amount,
  networkFee:amount,collateralLoss:amount,merchant:hash,resourceHash:maybe(hash),delivery})
export type Scope = ReturnType<typeof scope>
export type State = ReturnType<typeof state>
export type Intent = ReturnType<typeof intent>
export type Operation = ReturnType<typeof operation>
export type Receipt = ReturnType<typeof receipt>
export type Point = ReturnType<typeof point>
export type Preview = ReturnType<typeof preview>
export type Read = {state:State,ref:string,point:Point,confidence:'pending'|'confirmed'|'stale'}
export type Draft = {preview:Preview,bodyHex:string,bodyHash:string}
export type Witness = {bodyHash:string,witnessSetHex:string}
export type Terms = {quoteId:string,resource:string,requirements:Readonly<Record<string,unknown>>,expiresAtMs:string}
export interface Core {
  decode(datumHex:string):Promise<State>
  encode(state:State):Promise<string>
}
export interface Policy {
  evaluate(state:State,action:Action,lower:string,upper:string):Promise<State>
}
export interface Engine {
  read(s:Scope):Promise<Read>
  build(read:Read,intent:Intent):Promise<Draft>
  submit(draft:Draft,witness:Witness):Promise<string>
  observe(tx:string):Promise<Point|null>
}
export interface Merchant {
  quote(s:Scope,resource:string,key:string):Promise<Terms>
  settle(id:string,draft:Draft,witness:Witness):Promise<Operation>
  lookup(id:string):Promise<Receipt>
}
export interface Gateway {
  execute(s:Scope,i:Intent,digest:string):Promise<Operation>
  get(s:Scope,op:string):Promise<Operation>
  receipt(s:Scope,op:string):Promise<Receipt>
}
export interface Organization {
  authorize(s:Scope,verb:string):Promise<ReturnType<typeof grant>>
  project(s:Scope,event:string,version:string,op:Operation):Promise<string>
}
// Canonical JSON subset: ASCII schema keys, validated strings, no numeric literals.
export function encode<T>(parse:Decode<T>,value:unknown):string {
  return JSON.stringify(parse(value),(_,v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k,v[k]])) : v)
}
export function decode<T>(parse:Decode<T>,wire:string):T {
  const value = parse(JSON.parse(wire))
  if (encode(parse,value) !== wire) invalid()
  return value
}

export const lock = record({id:hash,lockerOwners:owners,beneficiaryKey:key,asset,total:positive,
  claimed:amount,start:amount,cliff:amount,end:amount,steps:list(record({at:amount,q:positive}),32),reserve:amount})
export const pool = record({id:hash,owners,attestorKey:key,asset,remaining:amount,end:amount,
  usedHashes:list(hash,32),revokedHashes:list(hash,32),reserve:amount})
export type Lock = ReturnType<typeof lock>
export type Pool = ReturnType<typeof pool>
export type Claim = {name:'Claim',q:string}|{name:'Complete'}
export type Reward = {name:'Redeem',event:string,key:string,q:string,expiry:string,signature:string}
  |{name:'Revoke',hash:string}|{name:'Close'}
export interface Transition<S,A> {
  derive(state:S,action:A,lower:string,upper:string):Promise<S|null>
}
export type Payroll = Transition<Lock,Claim>
export type Rewards = Transition<Pool,Reward>
export type Failure = {code:'INVALID'|'AUTH'|'SCOPE'|'ABSENT'|'CONFLICT'|'POLICY'|'STALE'|'UNKNOWN',
  op:string|null,retryable:boolean}
