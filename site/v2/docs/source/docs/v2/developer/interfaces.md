# Generated developer interfaces

Generated from source at `2e2ebe4`. These are existing exports, not claims that every interface is deployed. Exported helpers requiring provider/treasury dependencies must be embedded with those dependencies. See [SDK authority/gaps](sdk.md), [MCP status](mcp.md) and [API registrations](../api/reference.md).

## shared/v2/index.ts

[Source](../../../shared/v2/index.ts)

```ts
export function amount(x: unknown): string ;
```

```ts
export function asset(x: unknown) ;
```

```ts
export const scope = record({network: hash, org: uuid, account: key, principal: uuid})
```

```ts
export const state = record({version: amount, nonce: amount, owners, recovery, paused: bool, reserve: amount,
  balances: list(record({asset, principal: amount, accrued: amount}), 2, 1), settings, grants,
  counters: list(record({scope: choice('0','1','2'), id: hash, asset,
    kind: choice('0','1','2','3','4'), index: amount, spent: amount, count: amount}), 60),
  pending: maybe(record({newOwners: owners, startMs: amount}))})
```

```ts
export const actions = {
  Create: record({}), Fund: record({asset,q:positive}), Configure: record({settings,grants,paused:bool}),
  Pay: record({grant:hash,merchant:hash,asset,q:positive,intent:hash}),
  Withdraw: record({asset,q:positive}), Sweep: record({asset}), Close: record({}),
  Rotate: record({owners,recovery}), Start: record({newOwners:owners}), Cancel: record({}),
  Finish: record({}), Allocate: record({targetAddress:address,datumHash:hash,asset,q:positive})
}
```

```ts
export type Action = {[K in Tag]: {name:K} & ReturnType<typeof actions[K]>}[Tag]
```

```ts
export function action(x: unknown): Action ;
```

```ts
export const envelope = record({ref, version:amount, nonce:amount, reserveIncrease:amount, action})
```

```ts
export function intent(x: unknown) ;
```

```ts
export const preview = record({ref,version:amount,q:positive,fee:amount,reserve:amount,networkFee:amount,
  attachment:amount,collateral:amount,upper:amount,digest:hash})
```

```ts
export const operation = record({id:uuid,status:choice('requested','validated','constructed','signed',
  'submitted','pending','confirmed','rejected','failed','reconciliation-required'),tx:maybe(hash),
  delivery,receiptId:maybe(uuid)})
```

```ts
export const receipt = record({id:uuid,op:uuid,tx:hash,point:maybe(point),asset,q:positive,fee:amount,
  networkFee:amount,collateralLoss:amount,merchant:hash,resourceHash:maybe(hash),delivery})
```

```ts
export type Scope = ReturnType<typeof scope>
```

```ts
export type State = ReturnType<typeof state>
```

```ts
export type Intent = ReturnType<typeof intent>
```

```ts
export type Operation = ReturnType<typeof operation>
```

```ts
export type Receipt = ReturnType<typeof receipt>
```

```ts
export type Point = ReturnType<typeof point>
```

```ts
export type Preview = ReturnType<typeof preview>
```

```ts
export type Read = {state:State,ref:string,point:Point,confidence:'pending'|'confirmed'|'stale'}
```

```ts
export type Draft = {preview:Preview,bodyHex:string,bodyHash:string}
```

```ts
export type Witness = {bodyHash:string,witnessSetHex:string}
```

```ts
export type Terms = {quoteId:string,resource:string,requirements:Readonly<Record<string,unknown>>,expiresAtMs:string}
```

```ts
export interface Core {
  decode(datumHex:string):Promise<State>
  encode(state:State):Promise<string>
}
```

```ts
export interface Policy {
  evaluate(state:State,action:Action,lower:string,upper:string):Promise<State>
}
```

```ts
export interface Engine {
  read(s:Scope):Promise<Read>
  build(read:Read,intent:Intent):Promise<Draft>
  submit(draft:Draft,witness:Witness):Promise<string>
  observe(tx:string):Promise<Point|null>
}
```

```ts
export interface Merchant {
  quote(s:Scope,resource:string,key:string):Promise<Terms>
  settle(id:string,draft:Draft,witness:Witness):Promise<Operation>
  lookup(id:string):Promise<Receipt>
}
```

```ts
export interface Gateway {
  execute(s:Scope,i:Intent,digest:string):Promise<Operation>
  get(s:Scope,op:string):Promise<Operation>
  receipt(s:Scope,op:string):Promise<Receipt>
}
```

```ts
export interface Organization {
  authorize(s:Scope,verb:string):Promise<ReturnType<typeof grant>>
  project(s:Scope,event:string,version:string,op:Operation):Promise<string>
}
```

```ts
export function encode<T>(parse:Decode<T>,value:unknown):string ;
```

```ts
export function decode<T>(parse:Decode<T>,wire:string):T ;
```

```ts
export const lock = record({id:hash,lockerOwners:owners,beneficiaryKey:key,asset,total:positive,
  claimed:amount,start:amount,cliff:amount,end:amount,steps:list(record({at:amount,q:positive}),32),reserve:amount})
```

```ts
export const pool = record({id:hash,owners,attestorKey:key,asset,remaining:amount,end:amount,
  usedHashes:list(hash,32),revokedHashes:list(hash,32),reserve:amount})
```

```ts
export type Lock = ReturnType<typeof lock>
```

```ts
export type Pool = ReturnType<typeof pool>
```

```ts
export type Claim = {name:'Claim',q:string}|{name:'Complete'}
```

```ts
export type Reward = {name:'Redeem',event:string,key:string,q:string,expiry:string,signature:string}
  |{name:'Revoke',hash:string}|{name:'Close'}
```

```ts
export interface Transition<S,A> {
  derive(state:S,action:A,lower:string,upper:string):Promise<S|null>
}
```

```ts
export type Payroll = Transition<Lock,Claim>
```

```ts
export type Rewards = Transition<Pool,Reward>
```

```ts
export type Failure = {code:'INVALID'|'AUTH'|'SCOPE'|'ABSENT'|'CONFLICT'|'POLICY'|'STALE'|'UNKNOWN',
  op:string|null,retryable:boolean}
```

## off-chain/sdk/src/v2/codecs.ts

[Source](../../../off-chain/sdk/src/v2/codecs.ts)

```ts
export type Decode<T> = (input: unknown) => T;
```

```ts
export type FailureCode = Failure['code'];
```

```ts
export type Confidence = Read['confidence'];
```

```ts
export const HTTP_STATUS_V2: Record<FailureCode, number> = {
  INVALID: 400,
  AUTH: 401,
  SCOPE: 403,
  ABSENT: 404,
  CONFLICT: 409,
  POLICY: 422,
  STALE: 503,
  UNKNOWN: 503,
};
```

```ts
export function invalidInput(): never ;
```

```ts
export class WarpPactV2Error { /* see source for methods */ }
```

```ts
export function strictRecord<S extends Shape>(shape: S) ;
```

```ts
export function strictObject<R extends Shape>(
  requiredShape: R,
): (x: unknown) => { readonly [K in keyof R]: ReturnType<R[K]> };
```

```ts
export function strictObject<R extends Shape, O extends Shape>(
  requiredShape: R,
  optionalShape: O,
): (x: unknown) => { readonly [K in keyof R]: ReturnType<R[K]> } & {
  readonly [K in keyof O]?: ReturnType<O[K]>;
};
```

```ts
export function strictObject(
  requiredShape: Shape,
  optionalShape: Shape = {},
) ;
```

```ts
export function strictList<T>(parse: Decode<T>, max: number, min = 0): Decode<readonly T[]> ;
```

```ts
export function strictMaybe<T>(parse: Decode<T>): Decode<T | null> ;
```

```ts
export function strictChoice<const T extends string[]>(...values: T): Decode<T[number]> ;
```

```ts
export const strictText =
  (pattern: RegExp): Decode<string> =>
  (x: unknown) => {
    if (typeof x !== 'string' || !pattern.test(x)) invalidInput();
    return x;
  };
```

```ts
export const strictBool: Decode<boolean> = (x: unknown) => {
  if (typeof x !== 'boolean') invalidInput();
  return x;
};
```

```ts
export const strictPlainJsonObject: Decode<Record<string, unknown>> = (x: unknown) => {
  if (!x || typeof x !== 'object' || Object.getPrototypeOf(x) !== Object.prototype) {
    invalidInput();
  }
  return x as Record<string, unknown>;
};
```

```ts
export const hexHash = strictText(/^[a-f0-9]{64}$/);
```

```ts
export const hexKey = strictText(/^[a-f0-9]{56}$/);
```

```ts
export const evenHex = strictText(/^(?:[a-f0-9]{2})+$/);
```

```ts
export const uuidV4 = strictText(
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
);
```

```ts
export const utxoRef = strictText(/^[a-f0-9]{64}#(0|[1-9][0-9]{0,4})$/);
```

```ts
export const addressHex = strictText(/^(?:[a-f0-9]{2}){29,128}$/);
```

```ts
export const positiveAmount: Decode<string> = (x) => (x === '0' ? invalidInput() : c.amount(x));
```

```ts
export const pageCursor = strictText(/^[A-Za-z0-9._~-]{1,1024}$/);
```

```ts
export const pageRecordId = strictText(/^[A-Za-z0-9._:-]{1,128}$/);
```

```ts
export const orgBase = strictRecord({
  network: hexHash,
  org: uuidV4,
});
```

```ts
export type OrgBase = ReturnType<typeof orgBase>;
```

```ts
export const vaultBase = strictRecord({
  network: hexHash,
  org: uuidV4,
  account: hexKey,
});
```

```ts
export type VaultBase = ReturnType<typeof vaultBase>;
```

```ts
export const pointSchema = strictRecord({
  slot: c.amount,
  block: hexHash,
});
```

```ts
export const confidenceSchema = strictChoice('pending', 'confirmed', 'stale');
```

```ts
export const failureSchema = strictRecord({
  code: strictChoice('INVALID', 'AUTH', 'SCOPE', 'ABSENT', 'CONFLICT', 'POLICY', 'STALE', 'UNKNOWN'),
  op: strictMaybe(uuidV4),
  retryable: strictBool,
});
```

```ts
export const assetAmountSchema = strictRecord({
  asset: c.asset,
  q: c.amount,
});
```

```ts
export type AssetAmount = ReturnType<typeof assetAmountSchema>;
```

```ts
export const vaultManifestSchema = strictRecord({
  account: hexKey,
  network: hexHash,
  org: uuidV4,
  vaultType: strictChoice('dedicated', 'shared', 'treasury'),
  address: addressHex,
  version: c.amount,
  marker: strictText(/^575032$/),
  ownerSetHash: hexHash,
  creationTx: hexHash,
  point: pointSchema,
});
```

```ts
export type VaultManifest = ReturnType<typeof vaultManifestSchema>;
```

```ts
export function vaultManifestPageSchema(input: unknown): {
  readonly items: readonly VaultManifest[];
  readonly next: string | null;
} ;
```

```ts
export type VaultManifestPage = ReturnType<typeof vaultManifestPageSchema>;
```

```ts
export const balanceDataSchema = strictRecord({
  state: c.state,
  available: strictList(assetAmountSchema, 4, 1),
  reserved: strictList(assetAmountSchema, 4, 1),
});
```

```ts
export const balanceSnapshotSchema = strictRecord({
  data: balanceDataSchema,
  point: pointSchema,
  confidence: confidenceSchema,
});
```

```ts
export type BalanceSnapshot = ReturnType<typeof balanceSnapshotSchema>;
```

```ts
export const grantSchema = strictRecord({
  id: hexHash,
  key: hexKey,
  sessionKey: strictMaybe(hexKey),
  start: c.amount,
  end: c.amount,
  active: strictBool,
  rules: strictList(ruleSchema, 2),
});
```

```ts
export type GrantRecord = ReturnType<typeof grantSchema>;
```

```ts
export const permissionsDataSchema = strictRecord({
  grant: strictMaybe(grantSchema),
  rules: strictList(ruleSchema, 4),
});
```

```ts
export const permissionsSnapshotSchema = strictRecord({
  data: permissionsDataSchema,
  point: pointSchema,
  confidence: confidenceSchema,
});
```

```ts
export type PermissionsSnapshot = ReturnType<typeof permissionsSnapshotSchema>;
```

```ts
export const payRequestSchema = strictRecord({
  intent: c.intent,
  digest: hexHash,
});
```

```ts
export const enrollmentRequestSchema = strictRecord({
  name: strictText(/^[A-Za-z0-9 _.-]{2,80}$/),
  network: hexHash,
});
```

```ts
export const enrollmentResponseSchema = strictRecord({
  org: uuidV4,
});
```

```ts
export const orgCreateResponseSchema = strictRecord({
  org: uuidV4,
  network: hexHash,
  name: strictText(/^.{1,128}$/),
  owner: uuidV4,
});
```

```ts
export type OrgEnrollmentResponse = ReturnType<typeof orgCreateResponseSchema> | ReturnType<typeof enrollmentResponseSchema>;
```

```ts
export function parseEnrollmentResponse(input: unknown): OrgEnrollmentResponse ;
```

```ts
export const orgRoleSchema = strictChoice(
  'owner',
  'treasury_admin',
  'finance',
  'department_manager',
  'developer',
  'operator',
  'auditor',
);
```

```ts
export type OrgRole = ReturnType<typeof orgRoleSchema>;
```

```ts
export const memberStatusSchema = strictChoice('invited', 'active', 'suspended', 'revoked');
```

```ts
export type MemberStatus = ReturnType<typeof memberStatusSchema>;
```

```ts
export const addMemberRequestSchema = strictObject(
  {
    userId: uuidV4,
    role: orgRoleSchema,
  },
  {
    status: memberStatusSchema,
  },
);
```

```ts
export const memberResponseSchema = strictRecord({
  org: uuidV4,
  network: hexHash,
  userId: uuidV4,
  role: orgRoleSchema,
  status: memberStatusSchema,
});
```

```ts
export type MemberRecord = ReturnType<typeof memberResponseSchema>;
```

```ts
export const memberStatusRequestSchema = strictRecord({
  status: memberStatusSchema,
});
```

```ts
export const memberStatusResponseSchema = strictRecord({
  org: uuidV4,
  network: hexHash,
  userId: uuidV4,
  status: memberStatusSchema,
});
```

```ts
export const memberAssignRequestSchema = strictRecord({
  account: hexKey,
});
```

```ts
export const memberAssignResponseSchema = strictRecord({
  org: uuidV4,
  network: hexHash,
  userId: uuidV4,
  account: hexKey,
});
```

```ts
export const orgHealthSchema = strictRecord({
  org: uuidV4,
  network: hexHash,
  status: strictText(/^[A-Za-z0-9._-]{1,32}$/),
  pendingJobs: c.amount,
});
```

```ts
export type OrgHealth = ReturnType<typeof orgHealthSchema>;
```

```ts
export const vaultTypeSchema = strictChoice('dedicated', 'default', 'shared', 'treasury', 'child');
```

```ts
export type VaultType = ReturnType<typeof vaultTypeSchema>;
```

```ts
export const registerVaultRequestSchema = strictObject(
  {
    account: hexKey,
    type: vaultTypeSchema,
    manifest: strictPlainJsonObject,
  },
  {
    version: c.amount,
  },
);
```

```ts
export const registerVaultResponseSchema = strictRecord({
  org: uuidV4,
  network: hexHash,
  account: hexKey,
  type: vaultTypeSchema,
  version: c.amount,
});
```

```ts
export const orgVaultItemSchema = strictRecord({
  id: hexKey,
  account: hexKey,
  type: vaultTypeSchema,
  manifest: strictPlainJsonObject,
  version: c.amount,
});
```

```ts
export type OrgVaultItem = ReturnType<typeof orgVaultItemSchema>;
```

```ts
export const ownersShapeSchema = strictRecord({
  threshold: positiveAmount,
  keys: strictList(hexKey, 5, 1),
});
```

```ts
export const vaultRotateOwnersRequestSchema = strictObject(
  {
    expectedVersion: c.amount,
    owners: ownersShapeSchema,
  },
  {
    nextVersion: c.amount,
  },
);
```

```ts
export const vaultRotateOwnersResponseSchema = strictRecord({
  account: hexKey,
  version: c.amount,
  invalidatedProposals: (x: unknown) => {
    if (typeof x !== 'number' || !Number.isInteger(x) || x < 0) invalidInput();
    return x;
  },
});
```

```ts
export const projectionItemSchema = strictRecord({
  id: uuidV4,
  opId: uuidV4,
  version: c.amount,
  op: c.operation,
});
```

```ts
export type ProjectionItem = ReturnType<typeof projectionItemSchema>;
```

```ts
export const agentStatusSchema = strictChoice(
  'registered',
  'provisioned',
  'active',
  'suspended',
  'revoked',
  'retired',
);
```

```ts
export type AgentStatus = ReturnType<typeof agentStatusSchema>;
```

```ts
export const walletVerbSchema = strictChoice(
  'select',
  'balance',
  'permissions',
  'preview',
  'pay',
  'status',
  'receipt',
);
```

```ts
export type WalletVerb = ReturnType<typeof walletVerbSchema>;
```

```ts
export const registerAgentRequestSchema = strictObject(
  {
    principal: uuidV4,
    grant: grantSchema,
    expiry: c.amount,
    keyHash: hexHash,
  },
  {
    verbs: strictList(walletVerbSchema, 7, 1),
  },
);
```

```ts
export const registerAgentResponseSchema = strictRecord({
  org: uuidV4,
  network: hexHash,
  account: hexKey,
  principal: uuidV4,
  status: agentStatusSchema,
  expiry: c.amount,
  verbs: strictList(walletVerbSchema, 7, 1),
});
```

```ts
export const provisionCredentialRequestSchema = strictRecord({
  expiry: c.amount,
});
```

```ts
export const provisionCredentialResponseSchema = strictRecord({
  credentialId: uuidV4,
  token: strictText(/^wp2\.[a-f0-9-]{36}\.[A-Za-z0-9_-]{16,128}$/),
  expiry: c.amount,
  status: agentStatusSchema,
});
```

```ts
export const rotateCredentialRequestSchema = strictObject(
  {
    expiry: c.amount,
  },
  {
    oldCredentialId: uuidV4,
    newKeyHash: hexHash,
  },
);
```

```ts
export const rotateVaultCredentialRequestSchema = strictObject(
  {
    principal: uuidV4,
    expiry: c.amount,
  },
  {
    oldCredentialId: uuidV4,
    newKeyHash: hexHash,
  },
);
```

```ts
export const rotateCredentialResponseSchema = strictRecord({
  previousCredentialIds: strictList(uuidV4, 32, 0),
  credentialId: uuidV4,
  token: strictText(/^wp2\.[a-f0-9-]{36}\.[A-Za-z0-9_-]{16,128}$/),
  expiry: c.amount,
});
```

```ts
export const agentStatusRequestSchema = strictRecord({
  status: agentStatusSchema,
});
```

```ts
export const agentStatusResponseSchema = strictRecord({
  principal: uuidV4,
  previousStatus: agentStatusSchema,
  status: agentStatusSchema,
});
```

```ts
export const agentAuthorizeRequestSchema = strictRecord({
  verb: strictText(/^(?:wallet\.)?(select|balance|permissions|preview|pay|status|receipt)$/),
});
```

```ts
export const agentAuthorizeResponseSchema = strictRecord({
  scope: c.scope,
  credentialId: uuidV4,
  grant: grantSchema,
});
```

```ts
export const agentItemSchema = strictRecord({
  id: uuidV4,
  principal: uuidV4,
  status: agentStatusSchema,
  expiry: c.amount,
  keyHash: hexHash,
  grant: grantSchema,
  verbs: strictList(walletVerbSchema, 7, 0),
});
```

```ts
export type AgentItem = ReturnType<typeof agentItemSchema>;
```

```ts
export const registerMerchantRequestSchema = strictRecord({
  id: hexHash,
  address: addressHex,
  label: strictText(/^.{1,128}$/),
});
```

```ts
export const registerMerchantResponseSchema = strictRecord({
  id: hexHash,
  address: addressHex,
  label: strictText(/^.{1,128}$/),
  version: c.amount,
});
```

```ts
export const merchantItemSchema = strictObject(
  {
    id: hexHash,
    address: addressHex,
    label: strictText(/^.{1,128}$/),
    version: c.amount,
  },
  {
    record: strictPlainJsonObject,
  },
);
```

```ts
export type MerchantItem = ReturnType<typeof merchantItemSchema>;
```

```ts
export const resourceBlobSchema = strictRecord({
  mediaType: strictText(/^[a-z0-9.+-]{1,60}\/[a-z0-9.+-]{1,60}(?:;\s*charset=utf-8)?$/i),
  bodyBase64: strictText(/^[A-Za-z0-9+/=]{0,1048576}$/),
});
```

```ts
export type ResourceBlobV2 = ReturnType<typeof resourceBlobSchema>;
```

```ts
export const x402ConfirmationPolicySchema = strictRecord({
  l1Confirmations: (x: unknown) => {
    if (typeof x === 'number' && Number.isInteger(x) && x >= 1 && x <= 100) return x;
    if (typeof x === 'string' && /^[1-9][0-9]{0,2}$/.test(x)) return Number(x);
    invalidInput();
  },
});
```

```ts
export const x402PaymentRequirementsSchema = strictObject(
  {
    scheme: strictChoice('exact'),
    network: strictText(/^[a-z0-9:-]{3,64}$/),
    amount: positiveAmount,
    asset: strictText(/^[a-zA-Z0-9._:-]{1,128}$/),
    payTo: strictText(/^(?:addr(?:_test)?1[02-9ac-hj-np-z]{16,}|(?:[a-f0-9]{2}){29,128})$/),
    maxTimeoutSeconds: (x: unknown) => {
      if (typeof x !== 'number' || !Number.isInteger(x) || x <= 0 || x > 3600) invalidInput();
      return x;
    },
  },
  {
    extra: strictPlainJsonObject,
  },
);
```

```ts
export type X402PaymentRequirementsV2 = ReturnType<typeof x402PaymentRequirementsSchema>;
```

```ts
export const x402PaymentRequiredSchema = strictObject(
  {
    x402Version: (x: unknown) => {
      if (x !== 2) invalidInput();
      return 2 as const;
    },
    resource: strictObject(
      {
        url: strictText(/^https?:\/\/[^\s]{1,2048}$/),
      },
      {
        mimeType: strictText(/^.{1,128}$/),
        description: strictText(/^.{0,512}$/),
      },
    ),
    accepts: strictList(x402PaymentRequirementsSchema, 8, 1),
  },
  {
    extensions: strictPlainJsonObject,
  },
);
```

```ts
export type X402PaymentRequiredV2 = ReturnType<typeof x402PaymentRequiredSchema>;
```

```ts
export const x402PaymentResponseSchema = strictObject(
  {
    success: strictBool,
    transaction: strictText(/^(?:[a-f0-9]{64})?$/),
    network: strictText(/^[a-z0-9:-]{3,64}$/),
  },
  {
    payer: strictText(/^.{0,256}$/),
    errorReason: strictText(/^.{0,256}$/),
    errorMessage: strictText(/^.{0,512}$/),
  },
);
```

```ts
export type X402PaymentResponseV2 = ReturnType<typeof x402PaymentResponseSchema>;
```

```ts
export const policySnapshotRequestSchema = strictRecord({
  version: c.amount,
  state: c.state,
  point: pointSchema,
});
```

```ts
export const policySnapshotResponseSchema = strictRecord({
  account: hexKey,
  version: c.amount,
  invalidatedProposals: (x: unknown) => {
    if (typeof x !== 'number' || !Number.isInteger(x) || x < 0) invalidInput();
    return x;
  },
});
```

```ts
export const expenseStatusSchema = strictChoice(
  'pending',
  'submitted',
  'approved',
  'reconciled',
  'rejected',
  'disputed',
);
```

```ts
export type ExpenseStatus = ReturnType<typeof expenseStatusSchema>;
```

```ts
export const expenseCreateRequestSchema = strictObject(
  {
    op: uuidV4,
    category: strictText(/^.{1,64}$/),
  },
  {
    id: uuidV4,
    status: expenseStatusSchema,
  },
);
```

```ts
export const expenseItemSchema = strictRecord({
  id: uuidV4,
  op: uuidV4,
  category: strictText(/^.{1,64}$/),
  status: expenseStatusSchema,
});
```

```ts
export type ExpenseItem = ReturnType<typeof expenseItemSchema>;
```

```ts
export const journalCategorySchema = strictChoice(
  'fund',
  'pay',
  'fee',
  'withdraw',
  'sweep',
  'close',
  'allocate',
  'internal',
  'payroll',
  'campaign',
  'claim',
  'expense',
  'reserve',
);
```

```ts
export type JournalCategory = ReturnType<typeof journalCategorySchema>;
```

```ts
export const journalLegInputSchema = strictRecord({
  account: hexKey,
  tx: hexHash,
  outputIndex: c.amount,
  asset: c.asset,
  leg: strictText(/^.{1,64}$/),
  block: hexHash,
  q: c.amount,
  direction: strictChoice('credit', 'debit'),
  category: journalCategorySchema,
});
```

```ts
export type JournalLegInput = ReturnType<typeof journalLegInputSchema>;
```

```ts
export const journalRowSchema = strictRecord({
  id: strictText(/^.{1,256}$/),
  account: hexKey,
  tx: hexHash,
  outputIndex: c.amount,
  asset: c.asset,
  leg: strictText(/^.{1,64}$/),
  block: hexHash,
  slot: strictMaybe(c.amount),
  q: c.amount,
  direction: strictChoice('credit', 'debit'),
  category: journalCategorySchema,
  canonical: strictBool,
});
```

```ts
export type JournalRow = ReturnType<typeof journalRowSchema>;
```

```ts
export const witnessSchema = strictRecord({
  bodyHash: hexHash,
  witnessSetHex: evenHex,
});
```

```ts
export const proposalCreateRequestSchema = strictObject(
  {
    action: c.action,
    expiry: c.amount,
  },
  {
    ref: utxoRef,
    version: c.amount,
    nonce: c.amount,
    digest: hexHash,
    threshold: positiveAmount,
    eligibleKeys: strictList(hexKey, 5, 1),
  },
);
```

```ts
export const proposalCreateResponseSchema = strictRecord({
  digest: hexHash,
  status: strictChoice('open'),
  action: c.action,
  expiry: c.amount,
  unsignedBody: evenHex,
  threshold: positiveAmount,
});
```

```ts
export const proposalVoteRequestSchema = strictRecord({
  key: hexKey,
  witness: witnessSchema,
});
```

```ts
export const proposalVoteResponseSchema = strictRecord({
  digest: hexHash,
  key: hexKey,
  votes: c.amount,
  threshold: positiveAmount,
  status: strictChoice('open', 'approved'),
});
```

```ts
export const proposalExecuteResponseSchema = strictRecord({
  digest: hexHash,
  status: strictChoice('executed'),
  invalidatedProposals: (x: unknown) => {
    if (typeof x !== 'number' || !Number.isInteger(x) || x < 0) invalidInput();
    return x;
  },
});
```

```ts
export const proposalCancelResponseSchema = strictRecord({
  digest: hexHash,
  status: strictChoice('cancelled'),
});
```

```ts
export const proposalItemSchema = strictRecord({
  id: hexHash,
  digest: hexHash,
  action: c.action,
  expiry: c.amount,
  status: strictText(/^[a-z_]{1,32}$/),
  votes: strictList(hexKey, 5, 0),
});
```

```ts
export type ProposalItem = ReturnType<typeof proposalItemSchema>;
```

```ts
export const pageMetadataUpsertRequestSchema = strictRecord({
  id: pageRecordId,
  version: c.amount,
  record: strictPlainJsonObject,
});
```

```ts
export const pageMetadataResponseSchema = strictRecord({
  id: pageRecordId,
  version: c.amount,
  record: strictPlainJsonObject,
});
```

```ts
export const humanPageSchema = strictChoice(...HUMAN_PAGES_V2);
```

```ts
export const extendedPageSchema = strictChoice(...EXTENDED_PAGES_V2);
```

```ts
export function cursorPageSchema<T>(itemDecode: Decode<T>) ;
```

```ts
export const deploymentManifestSchema = strictRecord({
  sha: strictText(/^[a-f0-9]{40}$/),
  genesis: hexHash,
  toolchain: strictText(/^[A-Za-z0-9._:/-]{2,120}$/),
  lockDigest: hexHash,
  imageDigests: strictList(
    strictText(/^(?:[a-z0-9._-]+(?::[0-9]+)?\/)*[a-z0-9._-]+(?::[A-Za-z0-9._-]+)?@sha256:[a-f0-9]{64}$/),
    20,
    1,
  ),
  blueprintDigest: hexHash,
  scriptHashes: strictList(hexKey, 16, 1),
  addresses: strictList(addressHex, 16, 1),
  policyIds: strictList(hexKey, 16, 1),
  providerProfiles: strictList(strictText(/^[a-z0-9._-]{2,64}$/), 8, 1),
  evidenceRoot: strictText(/^[A-Za-z0-9._/-]{2,128}$/),
});
```

```ts
export type DeploymentManifestV2 = ReturnType<typeof deploymentManifestSchema>;
```

```ts
export const accountManifestSchema = strictRecord({
  version: c.amount,
  network: hexHash,
  group: strictChoice('dedicated', 'shared', 'treasury'),
  seed: utxoRef,
  marker: strictText(/^575032$/),
  address: addressHex,
  creationTx: hexHash,
  ownerSetHash: hexHash,
  artifactDigest: hexHash,
  point: pointSchema,
});
```

```ts
export type AccountManifestV2 = ReturnType<typeof accountManifestSchema>;
```

```ts
export const payrollClaimActionSchema: Decode<Claim> = (x: unknown): Claim => {
  const obj = strictPlainJsonObject(x);
  if (obj.name === 'Claim') {
    const rec = strictRecord({ name: strictChoice('Claim'), q: positiveAmount })(x);
    return { name: 'Claim', q: rec.q };
  }
  if (obj.name === 'Complete') {
    strictRecord({ name: strictChoice('Complete') })(x);
    return { name: 'Complete' };
  }
  invalidInput();
};
```

```ts
export const rewardActionSchema: Decode<Reward> = (x: unknown): Reward => {
  const obj = strictPlainJsonObject(x);
  if (obj.name === 'Redeem') {
    const rec = strictRecord({
      name: strictChoice('Redeem'),
      event: hexHash,
      key: hexKey,
      q: positiveAmount,
      expiry: c.amount,
      signature: strictText(/^[a-f0-9]{128}$/),
    })(x);
    return rec;
  }
  if (obj.name === 'Revoke') {
    const rec = strictRecord({ name: strictChoice('Revoke'), hash: hexHash })(x);
    return rec;
  }
  if (obj.name === 'Close') {
    strictRecord({ name: strictChoice('Close') })(x);
    return { name: 'Close' };
  }
  invalidInput();
};
```

```ts
export function redactSecrets(
  value: unknown,
  extraSecrets: readonly string[] = [],
  depth = 0,
): unknown ;
```

```ts
export function assertNoSecretFields(value: unknown, depth = 0): void ;
```

```ts
export function canonicalJson(value: unknown): string ;
```

```ts
export async function sha256Hex(bytesOrText: Uint8Array | string): Promise<string> ;
```

```ts
export async function intentDigestV2(base: VaultBase, rawIntent: Intent): Promise<string> ;
```

```ts
export async function computeProposalDigestV2(
  base: VaultBase,
  input: {
    readonly action: Action;
    readonly expiry: string;
    readonly nonce?: string;
    readonly ref?: string | null;
    readonly version?: string | null;
  },
): Promise<{ readonly digest: string; readonly unsignedBodyHex: string; readonly canonicalText: string }> ;
```

```ts
export function computeFee(q: bigint, bps: bigint): bigint ;
```

```ts
export function computeDebit(q: bigint, bps: bigint): bigint ;
```

```ts
export function computeVestedAt(rawLock: Lock, atMs: bigint): bigint ;
```

```ts
export function computeClaimableAt(
  rawLock: Lock,
  atMsStr: string,
): { readonly vested: string; readonly claimed: string; readonly claimable: string; readonly remaining: string } ;
```

```ts
export function validateRewardRedemptionPreview(
  rawPool: Pool,
  rawAction: Reward,
  lowerMsStr: string,
  upperMsStr: string,
): { readonly valid: boolean; readonly reason: string | null } ;
```

```ts
export async function verifyResourceHash(
  bytes: Uint8Array,
  expectedSha256Hex: string,
): Promise<boolean> ;
```

```ts
export type DecodedMerchantResource = {
  readonly trust: 'untrusted-merchant-data';
  readonly notice: string;
  readonly mediaType: string;
  readonly byteLength: number;
  readonly sha256: string;
  readonly encoding: 'utf8' | 'base64';
  readonly data: string;
};
```

```ts
export async function decodeDeliveredResource(
  resource: { readonly mediaType: string; readonly bodyBase64: string },
  expectedHash: string | null,
): Promise<DecodedMerchantResource> ;
```

```ts
export function explorerTxUrl(network: 'preprod' | 'devnet', txHash: string): string ;
```

```ts
export function explorerAddressUrl(network: 'preprod' | 'devnet', addrHex: string): string ;
```

```ts
export function explorerPolicyUrl(network: 'preprod' | 'devnet', policyHash: string): string ;
```

```ts
export function encodeWire<T>(parse: Decode<T>, value: unknown): string ;
```

```ts
export function decodeWire<T>(parse: Decode<T>, wire: string): T ;
```

```ts
export function buildVaultBasePath(base: OrgBase | VaultBase): string ;
```

```ts
export function buildOrgPath(base: OrgBase, tail: string): string ;
```

```ts
export function decodeScopeStrict(input: unknown): Scope ;
```

```ts
export function decodeStateStrict(input: unknown): State ;
```

```ts
export function decodeIntentStrict(input: unknown): Intent ;
```

```ts
export function decodePreviewStrict(input: unknown): Preview ;
```

```ts
export function decodeOperationStrict(input: unknown): Operation ;
```

```ts
export function decodeReceiptStrict(input: unknown): Receipt ;
```

```ts
export function decodeActionStrict(input: unknown): Action ;
```

```ts
export function decodeEnvelopeStrict(input: unknown): ReturnType<typeof c.envelope> ;
```

```ts
export function encodeEnvelopeStrict(input: unknown): string ;
```

```ts
export function decodeLockStrict(input: unknown): Lock ;
```

```ts
export function decodePoolStrict(input: unknown): Pool ;
```

```ts
export function decodePointStrict(input: unknown): Point ;
```

```ts
export { c as contractsV2 };
```

```ts
export type { HumanPageV2, ExtendedPageV2 };
```

## off-chain/sdk/src/v2/client.ts

[Source](../../../off-chain/sdk/src/v2/client.ts)

```ts
export type CallOptions = {
  readonly signal?: AbortSignal;
};
```

```ts
export type SelectOptions = CallOptions & {
  readonly after?: string;
  readonly limit?: number;
};
```

```ts
export type OrgQueryOptions = SelectOptions & {
  readonly account?: string;
};
```

```ts
export type StatusOptions = CallOptions & {
  readonly waitMs?: number;
};
```

```ts
export type WaitOptions = CallOptions & {
  readonly timeoutMs?: number;
  readonly intervalMs?: number;
  readonly maxIntervalMs?: number;
};
```

```ts
export type ClientV2Options = {
  readonly baseUrl: string;
  readonly token: string;
  readonly allowLoopbackHttp?: boolean;
  readonly timeoutMs?: number;
  readonly writeTimeoutMs?: number;
  readonly readRetries?: number;
  readonly retryDelayMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly commerceTimeoutMs?: number;
  readonly commerceAccessToken?: string;
};
```

```ts
export type PageResultV2<T> = {
  readonly items: readonly T[];
  readonly next: string | null;
};
```

```ts
export interface WarpPactV2Client {
  select(base: OrgBase, options?: SelectOptions): Promise<VaultManifestPage>;
  balance(base: VaultBase, options?: CallOptions): Promise<BalanceSnapshot>;
  permissions(base: VaultBase, options?: CallOptions): Promise<PermissionsSnapshot>;
  preview(base: VaultBase, intent: Intent, options?: CallOptions): Promise<Preview>;
  pay(base: VaultBase, intent: Intent, digest: string, options?: CallOptions): Promise<Operation>;
  status(base: VaultBase, opId: string, options?: StatusOptions): Promise<Operation>;
  receipt(base: VaultBase, receiptId: string, options?: CallOptions): Promise<Receipt>;
  waitForOperation(base: VaultBase, opId: string, options?: WaitOptions): Promise<Operation>;

  readonly orgs: {
    enroll(input: { readonly name: string; readonly network: string }, options?: CallOptions): Promise<OrgEnrollmentResponse>;
    health(base: OrgBase, options?: CallOptions): Promise<OrgHealth>;
    readonly members: {
      list(base: OrgBase, options?: SelectOptions): Promise<PageResultV2<Record<string, unknown>>>;
      add(
        base: OrgBase,
        input: { readonly userId: string; readonly role: OrgRole; readonly status?: MemberStatus },
        options?: CallOptions,
      ): Promise<MemberRecord>;
      updateStatus(
        base: OrgBase,
        userId: string,
        status: MemberStatus,
        options?: CallOptions,
      ): Promise<ReturnType<typeof memberStatusResponseSchema>>;
      assignVault(
        base: OrgBase,
        userId: string,
        account: string,
        options?: CallOptions,
      ): Promise<ReturnType<typeof memberAssignResponseSchema>>;
    };
    readonly pages: {
      list(base: OrgBase, page: ExtendedPageV2, options?: OrgQueryOptions): Promise<PageResultV2<Record<string, unknown>>>;
      upsert(
        base: OrgBase,
        page: HumanPageV2,
        input: { readonly id: string; readonly version: string; readonly record: Record<string, unknown> },
        options?: CallOptions,
      ): Promise<ReturnType<typeof pageMetadataResponseSchema>>;
    };
  };

  readonly vaults: {
    select(base: OrgBase, options?: SelectOptions): Promise<VaultManifestPage>;
    list(base: OrgBase, options?: SelectOptions): Promise<PageResultV2<OrgVaultItem>>;
    register(
      base: OrgBase,
      input: {
        readonly account: string;
        readonly type: VaultType;
        readonly manifest: Record<string, unknown>;
        readonly version?: string;
      },
      options?: CallOptions,
    ): Promise<ReturnType<typeof registerVaultResponseSchema>>;
    rotateOwners(
      base: VaultBase,
      input: {
        readonly expectedVersion: string;
        readonly owners: { readonly threshold: string; readonly keys: readonly string[] };
        readonly nextVersion?: string;
      },
      options?: CallOptions,
    ): Promise<ReturnType<typeof vaultRotateOwnersResponseSchema>>;
    projections(base: VaultBase, options?: SelectOptions): Promise<PageResultV2<ProjectionItem>>;
    balance(base: VaultBase, options?: CallOptions): Promise<BalanceSnapshot>;
    permissions(base: VaultBase, options?: CallOptions): Promise<PermissionsSnapshot>;
  };

  readonly agents: {
    list(base: VaultBase, options?: SelectOptions): Promise<PageResultV2<AgentItem>>;
    register(
      base: VaultBase,
      input: {
        readonly principal: string;
        readonly grant: GrantRecord;
        readonly expiry: string;
        readonly keyHash: string;
        readonly verbs?: readonly WalletVerb[];
      },
      options?: CallOptions,
    ): Promise<ReturnType<typeof registerAgentResponseSchema>>;
    provision(
      base: VaultBase,
      principal: string,
      input: { readonly expiry: string },
      options?: CallOptions,
    ): Promise<ReturnType<typeof provisionCredentialResponseSchema>>;
    rotate(
      base: VaultBase,
      principal: string,
      input: {
        readonly expiry: string;
        readonly oldCredentialId?: string;
        readonly newKeyHash?: string;
      },
      options?: CallOptions,
    ): Promise<ReturnType<typeof rotateCredentialResponseSchema>>;
    rotateVaultCredential(
      base: VaultBase,
      input: {
        readonly principal: string;
        readonly expiry: string;
        readonly oldCredentialId?: string;
        readonly newKeyHash?: string;
      },
      options?: CallOptions,
    ): Promise<ReturnType<typeof rotateCredentialResponseSchema>>;
    updateStatus(
      base: VaultBase,
      principal: string,
      status: AgentStatus,
      options?: CallOptions,
    ): Promise<ReturnType<typeof agentStatusResponseSchema>>;
    authorize(
      base: VaultBase,
      verb: WalletVerb | string,
      options?: CallOptions,
    ): Promise<ReturnType<typeof agentAuthorizeResponseSchema>>;
  };

  readonly merchants: {
    list(base: OrgBase, options?: SelectOptions): Promise<PageResultV2<MerchantItem>>;
    register(
      base: OrgBase,
      input: { readonly id: string; readonly address: string; readonly label: string },
      options?: CallOptions,
    ): Promise<ReturnType<typeof registerMerchantResponseSchema>>;
    updateMetadata(
      base: OrgBase,
      input: { readonly id: string; readonly version: string; readonly record: Record<string, unknown> },
      options?: CallOptions,
    ): Promise<ReturnType<typeof pageMetadataResponseSchema>>;
    readonly commerce: CommerceClientV2;
  };

  readonly policies: {
    list(base: OrgBase, options?: OrgQueryOptions): Promise<PageResultV2<Record<string, unknown>>>;
    recordSnapshot(
      base: VaultBase,
      input: { readonly version: string; readonly state: State; readonly point: Point },
      options?: CallOptions,
    ): Promise<ReturnType<typeof policySnapshotResponseSchema>>;
    permissions(base: VaultBase, options?: CallOptions): Promise<PermissionsSnapshot>;
    proposeConfigure(
      base: VaultBase,
      input: {
        readonly settings: State['settings'];
        readonly grants: State['grants'];
        readonly paused: boolean;
        readonly ref: string;
        readonly version: string;
        readonly expiry: string;
        readonly nonce?: string;
        readonly threshold?: string;
        readonly eligibleKeys?: readonly string[];
      },
      options?: CallOptions,
    ): Promise<ReturnType<typeof proposalCreateResponseSchema>>;
    readonly computeFee: typeof computeFee;
    readonly computeDebit: typeof computeDebit;
  };

  readonly payments: {
    preview(base: VaultBase, intent: Intent, options?: CallOptions): Promise<Preview>;
    pay(base: VaultBase, intent: Intent, digest: string, options?: CallOptions): Promise<Operation>;
    status(base: VaultBase, opId: string, options?: StatusOptions): Promise<Operation>;
    receipt(base: VaultBase, receiptId: string, options?: CallOptions): Promise<Receipt>;
    waitForOperation(base: VaultBase, opId: string, options?: WaitOptions): Promise<Operation>;
    readonly intentDigest: typeof intentDigestV2;
  };

  readonly treasury: {
    list(base: OrgBase, options?: OrgQueryOptions): Promise<PageResultV2<Record<string, unknown>>>;
    listExpenses(base: VaultBase, options?: SelectOptions): Promise<PageResultV2<ExpenseItem>>;
    createExpense(
      base: VaultBase,
      input: { readonly id?: string; readonly op: string; readonly category: string; readonly status?: ExpenseStatus },
      options?: CallOptions,
    ): Promise<ExpenseItem>;
    recordJournalLegs(
      base: VaultBase,
      legs: readonly JournalLegInput[],
      options?: CallOptions,
    ): Promise<{ readonly inserted: number }>;
    proposeAllocate(
      base: VaultBase,
      input: {
        readonly targetAddress: string;
        readonly datumHash: string;
        readonly asset: { readonly policy: string; readonly name: string };
        readonly q: string;
        readonly ref: string;
        readonly version: string;
        readonly expiry: string;
        readonly nonce?: string;
      },
      options?: CallOptions,
    ): Promise<ReturnType<typeof proposalCreateResponseSchema>>;
  };

  readonly payroll: {
    listLocks(base: OrgBase, options?: OrgQueryOptions): Promise<PageResultV2<Record<string, unknown>>>;
    upsertLock(
      base: OrgBase,
      input: { readonly id: string; readonly version: string; readonly lock: Lock },
      options?: CallOptions,
    ): Promise<ReturnType<typeof pageMetadataResponseSchema>>;
    readonly computeVestedAt: typeof computeVestedAt;
    readonly computeClaimableAt: typeof computeClaimableAt;
  };

  readonly rewards: {
    listPools(base: OrgBase, options?: OrgQueryOptions): Promise<PageResultV2<Record<string, unknown>>>;
    upsertPool(
      base: OrgBase,
      input: { readonly id: string; readonly version: string; readonly pool: Pool },
      options?: CallOptions,
    ): Promise<ReturnType<typeof pageMetadataResponseSchema>>;
    readonly validateRedemption: typeof validateRewardRedemptionPreview;
  };

  readonly governance: {
    listProposals(base: VaultBase, options?: SelectOptions): Promise<PageResultV2<ProposalItem>>;
    createProposal(
      base: VaultBase,
      input: {
        readonly action: Action;
        readonly expiry: string;
        readonly ref?: string;
        readonly version?: string;
        readonly nonce?: string;
        readonly digest?: string;
        readonly threshold?: string;
        readonly eligibleKeys?: readonly string[];
      },
      options?: CallOptions,
    ): Promise<ReturnType<typeof proposalCreateResponseSchema>>;
    castVote(
      base: VaultBase,
      digest: string,
      input: {
        readonly key: string;
        readonly witness: { readonly bodyHash: string; readonly witnessSetHex: string };
      },
      options?: CallOptions,
    ): Promise<ReturnType<typeof proposalVoteResponseSchema>>;
    executeProposal(
      base: VaultBase,
      digest: string,
      options?: CallOptions,
    ): Promise<ReturnType<typeof proposalExecuteResponseSchema>>;
    cancelProposal(
      base: VaultBase,
      digest: string,
      options?: CallOptions,
    ): Promise<ReturnType<typeof proposalCancelResponseSchema>>;
    readonly computeProposalDigest: typeof computeProposalDigestV2;
  };

  readonly analytics: {
    overview(base: OrgBase, options?: OrgQueryOptions): Promise<PageResultV2<Record<string, unknown>>>;
    summary(base: OrgBase, options?: OrgQueryOptions): Promise<PageResultV2<Record<string, unknown>>>;
  };

  readonly reports: {
    journalJson(base: OrgBase, options?: OrgQueryOptions): Promise<PageResultV2<JournalRow>>;
    journalCsv(base: OrgBase, options?: OrgQueryOptions): Promise<string>;
    exportPage(base: OrgBase, options?: OrgQueryOptions): Promise<PageResultV2<Record<string, unknown>>>;
  };

  readonly recovery: {
    readonly verifyDeploymentManifest: typeof verifyDeploymentManifest;
    readonly verifyAccountManifest: typeof verifyAccountManifest;
    readonly buildPlan: typeof buildOfflineRecoveryPlan;
    readonly createDirectSession: typeof createDirectRecoverySession;
  };
}
```

```ts
export function isSettledV2(op: Operation): boolean ;
```

```ts
export function createClientV2(options: ClientV2Options): WarpPactV2Client ;
```

## off-chain/sdk/src/v2/cli.ts

[Source](../../../off-chain/sdk/src/v2/cli.ts)

```ts
export type CliOutputFormat = 'json' | 'human';
```

```ts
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
```

```ts
export type ExtendedCliVerb = (typeof EXTENDED_CLI_VERBS)[number];
```

```ts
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
```

```ts
export type CliDeps = {
  readonly client?: WarpPactV2Client;
  readonly readInputJson?: (path: string) => unknown;
  readonly writeTokenFile?: (path: string, token: string) => void;
};
```

```ts
export function parseCliArgs(argv: readonly string[]): CliCommand ;
```

```ts
export function getCliUsageText(): string ;
```

```ts
export function formatCliOutput(
  result: unknown,
  format: CliOutputFormat = 'json',
  extraSecrets: readonly string[] = [],
): string ;
```

```ts
export function formatCliError(
  error: unknown,
  format: CliOutputFormat = 'json',
): string ;
```

```ts
export async function runCli(
  argv: readonly string[],
  deps: CliDeps = {},
): Promise<unknown> ;
```

```ts
export function loadCliEnvConfig(env: NodeJS.ProcessEnv): {
  readonly baseUrl: string;
  readonly token: string;
} ;
```

```ts
export async function executeCliProcess(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  io: {
    readonly stdout?: (line: string) => void;
    readonly stderr?: (line: string) => void;
    readonly clientFactory?: (cfg: { baseUrl: string; token: string }) => WarpPactV2Client;
  } = {},
): Promise<number> ;
```

## off-chain/sdk/src/v2/mcp.ts

[Source](../../../off-chain/sdk/src/v2/mcp.ts)

```ts
export type BoundMcpBase = OrgBase & {
  readonly account?: string;
};
```

```ts
export type McpCallExtras = {
  readonly commerce?: CommerceClientV2;
  readonly allowLoopbackHttp?: boolean;
};
```

```ts
export type AgentServerV2Options = {
  readonly includeMerchantTools?: boolean;
  readonly commerce?: CommerceClientV2;
  readonly allowLoopbackHttp?: boolean;
};
```

```ts
export const TOOLS_V2: readonly Tool[] = [
  makeTool(
    'wallet_select',
    {
      base: orgBaseSchema,
      after: { type: 'string', pattern: CURSOR },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
    },
    ['base'],
  ),
  makeTool('wallet_balance', { base: vaultBaseSchema }, ['base']),
  makeTool('wallet_permissions', { base: vaultBaseSchema }, ['base']),
  makeTool('wallet_preview', { base: vaultBaseSchema, intent: intentSchema }, ['base', 'intent']),
  makeTool(
    'wallet_pay',
    {
      base: vaultBaseSchema,
      intent: intentSchema,
      digest: { type: 'string', pattern: HEX64 },
    },
    ['base', 'intent', 'digest'],
  ),
  makeTool(
    'wallet_status',
    {
      base: vaultBaseSchema,
      opId: { type: 'string', pattern: UUID },
      waitMs: { type: 'integer', minimum: 0, maximum: MAX_WAIT_MS },
    },
    ['base', 'opId'],
  ),
  makeTool(
    'wallet_receipt',
    {
      base: vaultBaseSchema,
      receiptId: { type: 'string', pattern: UUID },
    },
    ['base', 'receiptId'],
  ),
];
```

```ts
export const MERCHANT_TOOLS_V2: readonly Tool[] = [
  makeMerchantTool(
    'merchant_quote',
    {
      base: vaultBaseSchema,
      principal: { type: 'string', pattern: UUID },
      resource: { type: 'string', pattern: RESOURCE_URL },
      intentKey: { type: 'string', pattern: UUID },
      expectedPayTo: { type: 'string', minLength: 10, maxLength: 256 },
      expectedAmount: { type: 'string', pattern: POSITIVE_AMOUNT },
      expectedAsset: { type: 'string', minLength: 1, maxLength: 128 },
    },
    ['base', 'principal', 'resource', 'intentKey'],
  ),
  makeMerchantTool(
    'merchant_fetch',
    {
      base: vaultBaseSchema,
      resource: { type: 'string', pattern: RESOURCE_URL },
      quoteId: { type: 'string', pattern: UUID },
      paymentSignature: { type: 'string', minLength: 4, maxLength: 65536 },
      expectedResourceHash: { type: 'string', pattern: HEX64 },
      expectedTxId: { type: 'string', pattern: HEX64 },
      expectedNetwork: { type: 'string', minLength: 3, maxLength: 64 },
    },
    ['base', 'resource', 'quoteId'],
  ),
];
```

```ts
export const FULL_TOOLS_V2: readonly Tool[] = [...TOOLS_V2, ...MERCHANT_TOOLS_V2];
```

```ts
export function isKnownMcpTool(name: string): name is AnyMcpToolName ;
```

```ts
export async function callToolV2(
  client: WarpPactV2Client,
  boundBase: BoundMcpBase | undefined,
  name: string,
  input: unknown,
  signal: AbortSignal,
  extras: McpCallExtras = {},
): Promise<CallToolResult> ;
```

```ts
export function createAgentServerV2(
  client: WarpPactV2Client,
  boundBase?: BoundMcpBase,
  options: AgentServerV2Options = {},
): Server ;
```

```ts
export function launchStdioConfig(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
): { readonly client: WarpPactV2Client; readonly boundBase: BoundMcpBase } ;
```

## off-chain/sdk/src/v2/remote-mcp.ts

[Source](../../../off-chain/sdk/src/v2/remote-mcp.ts)

```ts
export const MAX_REMOTE_TOKEN_TTL_SECONDS = 900;
```

```ts
export type ProtectedResourceMetadata = {
  readonly resource: string;
  readonly authorization_servers: readonly string[];
  readonly bearer_methods_supported: readonly ['header'];
  readonly scopes_supported: readonly VerbScope[];
};
```

```ts
export type AuthServerMetadata = {
  readonly issuer: string;
  readonly authorization_endpoint: string;
  readonly token_endpoint: string;
  readonly response_types_supported: readonly ['code'];
  readonly grant_types_supported: readonly ['authorization_code'];
  readonly code_challenge_methods_supported: readonly ['S256'];
  readonly token_endpoint_auth_methods_supported: readonly ['none'];
  readonly scopes_supported: readonly VerbScope[];
};
```

```ts
export type ScopedTokenClaims = {
  readonly sub: string;
  readonly aud: string;
  readonly iat: number;
  readonly exp: number;
  readonly scopes: readonly string[];
  readonly boundBase?: BoundMcpBase;
};
```

```ts
export type TokenVerifier = (token: string) => Promise<ScopedTokenClaims | null>;
```

```ts
export type OAuthAuthorizeRequest = {
  readonly response_type: string;
  readonly client_id: string;
  readonly redirect_uri: string;
  readonly code_challenge: string;
  readonly code_challenge_method: string;
  readonly resource: string;
  readonly scope: string;
  readonly state?: string;
};
```

```ts
export type StoredAuthCodeGrant = {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly resource: string;
  readonly scopes: readonly VerbScope[];
  readonly expiresAtEpochSeconds: number;
};
```

```ts
export type OAuthTokenExchangeRequest = {
  readonly grant_type: string;
  readonly client_id: string;
  readonly redirect_uri: string;
  readonly code: string;
  readonly code_verifier: string;
  readonly resource: string;
  readonly requestedTtlSeconds?: number;
};
```

```ts
export function validateRequestedScopes(rawScopes: readonly string[] | string): readonly VerbScope[] ;
```

```ts
export function buildProtectedResourceMetadata(
  origin: string,
  allowLoopbackHttp = false,
): ProtectedResourceMetadata ;
```

```ts
export function buildAuthServerMetadata(
  origin: string,
  allowLoopbackHttp = false,
): AuthServerMetadata ;
```

```ts
export async function derivePkceChallenge(verifier: string): Promise<string> ;
```

```ts
export async function createPkcePair(): Promise<{
  readonly verifier: string;
  readonly challenge: string;
  readonly method: 'S256';
}> ;
```

```ts
export async function verifyPkceChallenge(
  verifier: string,
  expectedChallenge: string,
  method: string,
): Promise<boolean> ;
```

```ts
export function validateOAuthAuthorizeRequest(
  req: OAuthAuthorizeRequest,
  origin: string,
  allowLoopbackHttp = false,
): {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly resource: string;
  readonly scopes: readonly VerbScope[];
} ;
```

```ts
export async function validateOAuthTokenExchange(
  req: OAuthTokenExchangeRequest,
  storedGrant: StoredAuthCodeGrant,
  origin: string,
  nowEpochSeconds: number,
  allowLoopbackHttp = false,
): Promise<{
  readonly scopes: readonly VerbScope[];
  readonly resource: string;
  readonly ttlSeconds: number;
}> ;
```

```ts
export function validateScopedBearerToken(
  claims: ScopedTokenClaims | null,
  requiredScope: VerbScope | null,
  expectedResource: string,
  nowEpochSeconds: number,
): ScopedTokenClaims ;
```

```ts
export type RemoteMcpRequest = {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body?: unknown;
  readonly nowEpochSeconds?: number;
};
```

```ts
export type RemoteMcpResponse = {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
};
```

```ts
export function createRemoteMcpHandler(deps: {
  readonly origin: string;
  readonly allowLoopbackHttp?: boolean;
  readonly allowedOrigins?: readonly string[];
  readonly verifyToken: TokenVerifier;
  readonly client: WarpPactV2Client;
  readonly defaultBoundBase?: OrgBase;
  readonly includeMerchantTools?: boolean;
  readonly commerce?: CommerceClientV2;
}) ;
```

## off-chain/sdk/src/v2/commerce.ts

[Source](../../../off-chain/sdk/src/v2/commerce.ts)

```ts
export const MAX_PAYMENT_REQUIRED_HEADER_BYTES = 16384;
```

```ts
export const MAX_COMMERCE_BODY_BYTES = 1048576;
```

```ts
export type CommerceClientV2Options = {
  readonly allowLoopbackHttp?: boolean;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly accessToken?: string;
  readonly fetchFn?: typeof fetch;
};
```

```ts
export type PaidResourceResult =
  | {
      readonly status: 'delivered';
      readonly txId: string | null;
      readonly resourceHash: string;
      readonly resource: DecodedMerchantResource;
    }
  | {
      readonly status: 'pending' | 'rejected';
      readonly operation: Operation;
    };
```

```ts
export type OwnerReceiptProof =
  | {
      readonly scheme: 'ed25519';
      readonly nonce: string;
      readonly publicKeyHex: string;
      readonly signatureHex: string;
    }
  | {
      readonly scheme: 'cip30-cose';
      readonly nonce: string;
      readonly coseKeyHex: string;
      readonly coseSign1Hex: string;
    };
```

```ts
export function assertCommerceOrigin(rawOrigin: string, allowLoopbackHttp = false): string ;
```

```ts
export function assertCommerceResourceUrl(rawUrl: string, allowLoopbackHttp = false): string ;
```

```ts
export function assertNoAgentHeaders(headers?: Readonly<Record<string, string | undefined>>): void ;
```

```ts
export function parseJsonBounded(text: string, maxBytes: number, maxDepth = 32): unknown ;
```

```ts
export function decodeBase64JsonBounded(
  encoded: string,
  maxBytes = MAX_PAYMENT_REQUIRED_HEADER_BYTES,
): unknown ;
```

```ts
export function parsePaymentRequiredHeader(
  headerValue: string | null,
  expected?: {
    readonly resourceUrl?: string;
    readonly network?: string;
    readonly payTo?: string;
    readonly amount?: string;
    readonly asset?: string;
  },
): {
  readonly required: X402PaymentRequiredV2;
  readonly requirements: X402PaymentRequirementsV2;
} ;
```

```ts
export function parsePaymentResponseHeader(
  headerValue: string | null,
  expectedTxId?: string,
  expectedNetwork?: string,
): X402PaymentResponseV2 ;
```

```ts
export function createCommerceClientV2(options: CommerceClientV2Options = {}) ;
```

```ts
export type CommerceClientV2 = ReturnType<typeof createCommerceClientV2>;
```

## off-chain/sdk/src/v2/recovery.ts

[Source](../../../off-chain/sdk/src/v2/recovery.ts)

```ts
export type RecoveryMode =
  | 'withdraw'
  | 'close'
  | 'recovery_start'
  | 'recovery_finish'
  | 'recovery_cancel';
```

```ts
export type OfflineRecoveryInput = {
  readonly deploymentManifest: DeploymentManifestV2;
  readonly accountManifest: AccountManifestV2;
  readonly read: Read;
  readonly signerKeyHash: string;
  readonly ownerDestinationAddress: string;
  readonly mode: RecoveryMode;
  readonly nowMs: string;
  readonly withdrawAsset?: { readonly policy: string; readonly name: string };
  readonly withdrawAmount?: string;
  readonly newOwners?: State['owners'];
};
```

```ts
export type RecoveryPayoutBreakdown = {
  readonly asset: { readonly policy: string; readonly name: string };
  readonly ownerPrincipalReturned: string;
  readonly accruedFeeSwept: string;
  readonly reserveReturned: string;
  readonly feeDestination: string | null;
};
```

```ts
export type RecoveryBuilderPlan = {
  readonly requiresGateway: false;
  readonly gatewayRequired: false;
  readonly observerMode: 'read-only';
  readonly signingMode: 'owner-wallet-or-cli-offline';
  readonly mode: RecoveryMode;
  readonly networkGenesis: string;
  readonly accountAddress: string;
  readonly consumedRef: string;
  readonly canonicalEnvelopeJson: string;
  readonly envelope: ReturnType<typeof c.envelope>;
  readonly payouts: readonly RecoveryPayoutBreakdown[];
  readonly burnMarker: boolean;
  readonly firstSortedOwnerKey: string;
  readonly verificationSteps: readonly string[];
};
```

```ts
export type NodeNetwork = 'preprod' | 'devnet';
```

```ts
export type NodeIdentity = {
  readonly provider: string;
  readonly kind: string;
  readonly network: NodeNetwork;
  readonly genesisHash: string;
};
```

```ts
export type NodeTip = {
  readonly provider: string;
  readonly network: NodeNetwork;
  readonly genesisHash: string;
  readonly point: Point;
  readonly height: string;
  readonly blockTimeMs: string;
};
```

```ts
export type NodeUtxo = {
  readonly ref: string;
  readonly txHash: string;
  readonly outputIndex: number;
  readonly address: string;
  readonly lovelace: string;
  readonly assets: Readonly<Record<string, string>>;
  readonly inlineDatumHex: string | null;
  readonly datumHash: string | null;
  readonly block: string | null;
  readonly slot: string | null;
};
```

```ts
export type NodeTxObservation = {
  readonly kind: 'included' | 'inMempool' | 'unseen' | 'conflicting' | 'expiredUnspent' | 'unknown';
  readonly txId: string;
  readonly point: Point;
  readonly depth: string;
  readonly validContract: boolean | null;
};
```

```ts
export type NodeSubmitResult = {
  readonly outcome: 'NOT_SUBMITTED' | 'REJECTED' | 'ACKNOWLEDGED' | 'AMBIGUOUS';
  readonly txId?: string;
};
```

```ts
export interface ReadOnlyNodePort {
  readonly name: string;
  readonly role: 'primary' | 'observer';
  readonly network: NodeNetwork;
  readonly genesisHash: string;
  verifyIdentity(nowMs?: bigint): Promise<NodeIdentity>;
  getTip(nowMs?: bigint): Promise<NodeTip>;
  getUtxosAtAddress(address: string, asset?: string): Promise<readonly NodeUtxo[]>;
  resolveUtxos?(refs: readonly string[]): Promise<readonly NodeUtxo[]>;
  observeTx(txId: string, stateRef?: string, validToSlot?: string | null): Promise<NodeTxObservation>;
  submitTx?(signedCborHex: string, expectedTxId?: string): Promise<NodeSubmitResult>;
}
```

```ts
export function verifyDeploymentManifest(raw: unknown): DeploymentManifestV2 ;
```

```ts
export function verifyAccountManifest(
  rawAccount: unknown,
  rawDeployment: unknown,
): { readonly account: AccountManifestV2; readonly deployment: DeploymentManifestV2 } ;
```

```ts
export function buildOfflineRecoveryPlan(input: OfflineRecoveryInput): RecoveryBuilderPlan ;
```

```ts
export function assertObserverReadOnly(observer: ReadOnlyNodePort): void ;
```

```ts
export type DualAgreementResult = {
  readonly primaryTip: NodeTip;
  readonly observerTip: NodeTip | null;
  readonly agreedPoint: Point;
  readonly confidence: 'confirmed' | 'pending';
};
```

```ts
export async function verifyNodeFreshnessAndAgreement(options: {
  readonly primary: ReadOnlyNodePort;
  readonly observer?: ReadOnlyNodePort;
  readonly expectedNetwork: NodeNetwork;
  readonly expectedGenesis: string;
  readonly nowMs: bigint;
  readonly maxStaleMs?: bigint;
  readonly maxTipSlotSkew?: bigint;
}): Promise<DualAgreementResult> ;
```

```ts
export type DirectRecoverySessionDeps = {
  readonly primary: ReadOnlyNodePort;
  readonly observer?: ReadOnlyNodePort;
  readonly network: NodeNetwork;
  readonly deploymentManifest: DeploymentManifestV2;
  readonly accountManifest: AccountManifestV2;
  readonly decodeInlineDatum?: (inlineDatumHex: string) => State;
  readonly maxStaleMs?: bigint;
  readonly maxTipSlotSkew?: bigint;
  readonly minConfirmations?: bigint;
  readonly clock?: () => bigint;
};
```

```ts
export function createDirectRecoverySession(deps: DirectRecoverySessionDeps) ;
```

```ts
export type HttpReadOnlyNodeConfig = {
  readonly name: string;
  readonly network: NodeNetwork;
  readonly genesisHash: string;
  readonly baseUrl: string;
  readonly allowLoopbackHttp?: boolean;
  readonly timeoutMs?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetchFn?: typeof fetch;
};
```

```ts
export function createHttpReadOnlyNodeAdapter(config: HttpReadOnlyNodeConfig): ReadOnlyNodePort ;
```

## off-chain/payroll/index.ts

[Source](../../../off-chain/payroll/index.ts)

```ts
export {
  FAILURE_HTTP_STATUS,
  PayrollError,
  assertAmount,
  assertAsset,
  assertEvenHex,
  assertHex56,
  assertHex64,
  assertOutRef,
  assertPlainObject,
  assertPositiveAmount,
  assertUuidV4,
  blake2bHex,
  canonicalJson,
  failPayroll,
  sha256Hex,
} from './errors.ts';
```

```ts
export type { Asset, FailureCode } from './errors.ts';
```

```ts
export {
  ADA_ASSET,
  LOCK_NFT_NAME_HEX,
  MAX_OWNERS,
  MAX_STEPS,
  MAX_UINT,
  PayrollPort,
  assetEqual,
  assertWellFormedLock,
  compareAsset,
  compareHexBytes,
  computeClaimableAt,
  computeVestedAt,
  createPayroll,
  evaluateMultiBeneficiaryBatch,
  evaluatePayrollTransition,
  isPosUint,
  isUint,
  isWellFormedLock,
  isWellFormedOwners,
  isWellFormedSteps,
  parseClaimAction,
  payroll,
} from './vesting.ts';
```

```ts
export type {
  ClaimableSummary,
  LockStep,
  MultiBeneficiaryItem,
  MultiBeneficiaryResultItem,
  Owners,
  PayrollTransitionResult,
} from './vesting.ts';
```

```ts
export {
  CLAIM_ACTION_CONSTRUCTORS,
  MINT_LOCK_CONSTRUCTORS,
  decodeClaimActionPlutusDataHex,
  decodeLockPlutusDataHex,
  encodeClaimActionPlutusDataHex,
  encodeLockPlutusDataHex,
  encodeMintLockActionPlutusDataHex,
  lockDatumHash,
} from './cbor.ts';
```

```ts
export {
  ConsentConflictGuard,
  PAYROLL_CONSENT_DOMAIN,
  PAYROLL_REINVEST_DOMAIN,
  buildContractorConsentMessage,
  buildReinvestIntentMessage,
  deriveCardanoKeyHash,
  hashLockTerms,
  issueContractorConsentPayload,
  issueReinvestIntentPayload,
  signCanonicalEd25519,
  verifyContractorConsentBeforeFunding,
  verifyEd25519Signature,
  verifyReinvestIntent,
} from './consent.ts';
```

```ts
export type {
  ContractorConsentPayload,
  CoseVerifier,
  ReinvestIntentPayload,
  SignatureProof,
  VerifiedContractorConsent,
  VerifiedReinvestIntent,
} from './consent.ts';
```

```ts
export {
  CONTRACTS_LIBRARY_VESTING_COMPARISON,
  PINNED_VESTING_SOURCE_VERSION,
  compareLinearWithLibraryVestedQuantity,
} from './comparison.ts';
```

```ts
export type { LibraryComparisonItem } from './comparison.ts';
```

```ts
export {
  PAYROLL_VALIDATOR_TITLES,
  addressHexToBech32,
  bech32OrHexToAddressHex,
  buildCancelAtBoundaryDraft,
  buildClaimDraft,
  buildCompleteDraft,
  buildCoreAllocateCreateLockDraft,
  buildCreateLockDraft,
  buildReinvestTransferDraft,
  computeExpectedLockValue,
  createEd25519KeySigner,
  createPayrollChainEnv,
  decodeTxFeeAndOutputAddresses,
  derivePayrollScriptInstance,
  encodeOutputReferenceParamCbor,
  extractAddressPaymentKeyHash,
  keyHashToEnterpriseAddress,
  loadPayrollBlueprint,
  posixMsToSlot,
  requiredAllocateQuantityForLock,
  signTxWithEd25519,
  slotToPosixMs,
} from './tx.ts';
```

```ts
export type {
  BuiltPayrollDraft,
  ConsentVerificationInput,
  Ed25519KeySigner,
  MeshUtxoLike,
  NetworkKind,
  PayrollBlueprint,
  PayrollChainEnv,
  PayrollScriptInstance,
  PlutusBlueprintJson,
  PlutusValidatorEntry,
  ProtocolParametersLike,
  RedeemerBudgetEval,
  ReferenceScriptSpec,
  SlotConfig,
  TxEvaluatorPort,
} from './tx.ts';
```

```ts
export {
  createPayrollAllocateBuilder,
  createPayrollLiveTreasuryDeps,
  createPayrollS2DevnetPlan,
  createPayrollTreasuryAdapter,
  verifyTreasuryAllocationTarget,
} from './treasury.ts';
```

```ts
export type {
  PayrollAllocateDraftPlan,
  PayrollAssetLockedSummary,
  PayrollDevnetS2Plan,
  PayrollDevnetS2StepId,
  PayrollLockSnapshot,
  PayrollScheduleRecord,
  PayrollScheduleStatus,
  PayrollSqlRow,
  PayrollTreasuryReconciliationReport,
  PayrollVaultRow,
  ReinvestRecordEntry,
} from './treasury.ts';
```

## off-chain/payroll/tx.ts

[Source](../../../off-chain/payroll/tx.ts)

```ts
export const PAYROLL_VALIDATOR_TITLES = [
  'v2/payroll.payroll.mint',
  'v2/payroll.payroll.spend',
  'v2/payroll.payroll.else',
] as const;
```

```ts
export type NetworkKind = 'preprod' | 'devnet' | 'mainnet';
```

```ts
export type SlotConfig = {
  readonly zeroTime: number;
  readonly zeroSlot: number;
  readonly slotLength: number;
  readonly startEpoch?: number;
  readonly epochLength?: number;
};
```

```ts
export type ProtocolParametersLike = {
  readonly minFeeA: number;
  readonly minFeeB: number;
  readonly minPoolCost: string;
  readonly keyDeposit: string;
  readonly poolDeposit: string;
  readonly maxTxSize: number;
  readonly maxValSize: number;
  readonly coinsPerUtxoSize: string;
  readonly collateralPercent: number;
  readonly maxCollateralInputs: number;
  readonly priceMem: number;
  readonly priceStep: number;
  readonly maxTxExMem: string;
  readonly maxTxExSteps: string;
  readonly [key: string]: unknown;
};
```

```ts
export type RedeemerBudgetEval = {
  readonly tag: 'SPEND' | 'MINT' | 'CERT' | 'REWARD' | 'VOTE' | 'PROPOSE';
  readonly index: number;
  readonly budget: { readonly mem: number; readonly steps: number };
};
```

```ts
export type TxEvaluatorPort = {
  evaluateTx(txHex: string): Promise<RedeemerBudgetEval[]>;
};
```

```ts
export type PayrollChainEnv = {
  readonly networkName: NetworkKind;
  readonly networkConfig: unknown;
  readonly slotConfig: SlotConfig;
  readonly params: ProtocolParametersLike;
  readonly costModels: readonly [readonly number[], readonly number[], readonly number[]];
  readonly evaluator: TxEvaluatorPort;
  readonly maxFeeLovelace?: bigint;
};
```

```ts
export type MeshUtxoLike = {
  readonly input: { readonly txHash: string; readonly outputIndex: number };
  readonly output: {
    readonly address: string;
    readonly amount: ReadonlyArray<{ readonly unit: string; readonly quantity: string }>;
    readonly plutusData?: string;
    readonly dataHash?: string;
    readonly scriptRef?: string;
  };
};
```

```ts
export type PlutusValidatorEntry = {
  readonly title: string;
  readonly compiledCode: string;
  readonly hash: string;
  readonly parameters?: ReadonlyArray<{ readonly title: string }>;
};
```

```ts
export type PlutusBlueprintJson = {
  readonly preamble?: {
    readonly plutusVersion?: string;
  };
  readonly validators: ReadonlyArray<PlutusValidatorEntry>;
  readonly definitions?: Readonly<Record<string, unknown>>;
};
```

```ts
export type PayrollBlueprint = {
  readonly compiledCode: string;
  readonly unappliedHash: string;
  readonly blueprintSha256: string;
  readonly plutusVersion: 'V3';
};
```

```ts
export type PayrollScriptInstance = {
  readonly genesis32: string;
  readonly seedTxHash: string;
  readonly seedOutputIndex: number;
  readonly seedRef: string;
  readonly scriptCode: string;
  readonly scriptHash: string;
  readonly policyId: string;
  readonly lockUnit: string;
  readonly lockAddress: string;
  readonly lockAddressHex: string;
  readonly networkId: 0 | 1;
};
```

```ts
export type Ed25519KeySigner = {
  readonly keyHash: string;
  readonly publicKeyHex: string;
  readonly signHashHex: (bodyHashHex: string) => string;
};
```

```ts
export type ConsentVerificationInput = {
  readonly network: string;
  readonly consent: ContractorConsentPayload | unknown;
  readonly proof: SignatureProof | unknown;
  readonly nowMs: string;
  readonly expectedStateVersion?: string;
  readonly usedNonces?: ReadonlySet<string>;
  readonly verifyCose?: CoseVerifier;
};
```

```ts
export type ReferenceScriptSpec = {
  readonly txHash: string;
  readonly outputIndex: number;
  readonly address: string;
  readonly lovelace: string;
  readonly scriptCode: string;
};
```

```ts
export type BuiltPayrollDraft = {
  readonly kind: 'CreateLock' | 'CoreAllocateCreateLock' | 'Claim' | 'FinalClaim' | 'Complete' | 'Reinvest';
  readonly draft: Draft;
  readonly txHex: string;
  readonly txHash: string;
  readonly fee: string;
  readonly lock: Lock;
  readonly nextLock: Lock | null;
  readonly lockInputRef: string | null;
  readonly nextLockRef: string | null;
  readonly lockAddress: string;
  readonly lockAddressHex: string;
  readonly scriptHash: string;
  readonly lockUnit: string;
  readonly datumHex: string;
  readonly datumHash: string;
  readonly requiredSigners: readonly string[];
  readonly validAfterSlot: number | null;
  readonly validUntilSlot: number | null;
  readonly effectiveLowerMs: string | null;
};
```

```ts
export function encodeOutputReferenceParamCbor(txHashHex: string, outputIndex: number | bigint | string): string ;
```

```ts
export function loadPayrollBlueprint(plutusJsonPath: string = DEFAULT_PLUTUS_JSON_PATH): PayrollBlueprint ;
```

```ts
export function derivePayrollScriptInstance(input: {
  readonly blueprint?: PayrollBlueprint;
  readonly plutusJsonPath?: string;
  readonly genesis32: string;
  readonly seedTxHash: string;
  readonly seedOutputIndex: number;
  readonly networkId?: 0 | 1;
}): PayrollScriptInstance ;
```

```ts
export function keyHashToEnterpriseAddress(
  keyHashHex: string,
  networkId: 0 | 1 = 0,
): { readonly bech32: string; readonly hex: string } ;
```

```ts
export function bech32OrHexToAddressHex(addressOrBech32: string): string ;
```

```ts
export function addressHexToBech32(addressHex: string): string ;
```

```ts
export function extractAddressPaymentKeyHash(addressOrBech32: string): string | null ;
```

```ts
export function slotToPosixMs(slot: number, slotConfig: SlotConfig): number ;
```

```ts
export function posixMsToSlot(
  posixMs: number | bigint,
  slotConfig: SlotConfig,
  rounding: 'floor' | 'ceil' = 'ceil',
): number ;
```

```ts
export function createPayrollChainEnv(options: {
  readonly networkName?: NetworkKind;
  readonly slotConfig?: SlotConfig;
  readonly params?: Partial<ProtocolParametersLike>;
  readonly costModels?: readonly [readonly number[], readonly number[], readonly number[]];
  readonly evaluator: TxEvaluatorPort;
  readonly maxFeeLovelace?: bigint;
}): PayrollChainEnv ;
```

```ts
export function createEd25519KeySigner(privateKey: KeyObject, publicKeyHex: string): Ed25519KeySigner ;
```

```ts
export async function signTxWithEd25519(
  txHex: string,
  signers: ReadonlyArray<Ed25519KeySigner>,
): Promise<string> ;
```

```ts
export function computeExpectedLockValue(
  lockInput: Lock,
  scriptHash: string,
): Record<string, bigint> ;
```

```ts
export function requiredAllocateQuantityForLock(lockInput: Lock): string ;
```

```ts
export async function buildCreateLockDraft(input: {
  readonly script: PayrollScriptInstance;
  readonly lock: Lock;
  readonly fundingUtxos: ReadonlyArray<MeshUtxoLike | CstUtxoCore | string>;
  readonly collateralUtxo: MeshUtxoLike | CstUtxoCore | string;
  readonly lockerSignerKeyHashes: ReadonlyArray<string>;
  readonly changeAddress: string;
  readonly consent?: ConsentVerificationInput;
  readonly env: PayrollChainEnv;
}): Promise<BuiltPayrollDraft> ;
```

```ts
export async function buildCoreAllocateCreateLockDraft(input: {
  readonly coreScriptCode?: string;
  readonly coreReferenceScript?: ReferenceScriptSpec;
  readonly payrollReferenceScript?: ReferenceScriptSpec;
  readonly coreStateUtxo: MeshUtxoLike | CstUtxoCore | string;
  readonly nextCoreStateDatumHex: string;
  readonly nextCoreStateValue: Readonly<Record<string, bigint>>;
  readonly allocateEnvelopeRedeemerHex: string;
  readonly payrollScript: PayrollScriptInstance;
  readonly lock: Lock;
  readonly externalFundingUtxos: ReadonlyArray<MeshUtxoLike | CstUtxoCore | string>;
  readonly collateralUtxo: MeshUtxoLike | CstUtxoCore | string;
  readonly requiredSignerKeyHashes: ReadonlyArray<string>;
  readonly changeAddress: string;
  readonly consent?: ConsentVerificationInput;
  readonly env: PayrollChainEnv;
}): Promise<BuiltPayrollDraft> ;
```

```ts
export async function buildClaimDraft(input: {
  readonly script: PayrollScriptInstance;
  readonly lock: Lock;
  readonly lockUtxo: MeshUtxoLike | CstUtxoCore | string;
  readonly claimQ: string;
  readonly feeUtxos: ReadonlyArray<MeshUtxoLike | CstUtxoCore | string>;
  readonly collateralUtxo: MeshUtxoLike | CstUtxoCore | string;
  readonly changeAddress: string;
  readonly validAfterSlot: number;
  readonly validUntilSlot: number;
  readonly env: PayrollChainEnv;
}): Promise<BuiltPayrollDraft> ;
```

```ts
export async function buildCompleteDraft(input: {
  readonly script: PayrollScriptInstance;
  readonly lock: Lock;
  readonly lockUtxo: MeshUtxoLike | CstUtxoCore | string;
  readonly feeUtxos: ReadonlyArray<MeshUtxoLike | CstUtxoCore | string>;
  readonly collateralUtxo: MeshUtxoLike | CstUtxoCore | string;
  readonly changeAddress: string;
  readonly signerKeyHashes: ReadonlyArray<string>;
  readonly validAfterSlot: number;
  readonly validUntilSlot: number;
  readonly env: PayrollChainEnv;
}): Promise<BuiltPayrollDraft> ;
```

```ts
export async function buildCancelAtBoundaryDraft(input: {
  readonly script: PayrollScriptInstance;
  readonly lock: Lock;
  readonly lockUtxo: MeshUtxoLike | CstUtxoCore | string;
  readonly feeUtxos: ReadonlyArray<MeshUtxoLike | CstUtxoCore | string>;
  readonly collateralUtxo: MeshUtxoLike | CstUtxoCore | string;
  readonly changeAddress: string;
  readonly signerKeyHashes: ReadonlyArray<string>;
  readonly validAfterSlot: number;
  readonly validUntilSlot: number;
  readonly env: PayrollChainEnv;
}): Promise<BuiltPayrollDraft> ;
```

```ts
export async function buildReinvestTransferDraft(input: {
  readonly script: PayrollScriptInstance;
  readonly lock: Lock;
  readonly network: string;
  readonly claimedQ: string;
  readonly intent: ReinvestIntentPayload | unknown;
  readonly proof: SignatureProof | unknown;
  readonly nowMs: string;
  readonly sourceUtxos: ReadonlyArray<MeshUtxoLike | CstUtxoCore | string>;
  readonly targetAddress: string;
  readonly targetAsset?: Asset;
  readonly targetQuantity?: string;
  readonly changeAddress: string;
  readonly usedIntentIds?: Set<string>;
  readonly forbiddenNonces?: ReadonlySet<string>;
  readonly verifyCose?: CoseVerifier;
  readonly env: PayrollChainEnv;
}): Promise<BuiltPayrollDraft> ;
```

```ts
export function decodeTxFeeAndOutputAddresses(txHex: string): {
  readonly txHash: string;
  readonly fee: string;
  readonly inputs: ReadonlyArray<string>;
  readonly outputAddressesHex: ReadonlyArray<string>;
} ;
```

## off-chain/payroll/vesting.ts

[Source](../../../off-chain/payroll/vesting.ts)

```ts
export const MAX_UINT = 9223372036854775807n;
```

```ts
export const MAX_OWNERS = 5;
```

```ts
export const MAX_STEPS = 32;
```

```ts
export const LOCK_NFT_NAME_HEX = '4c4f434b';
```

```ts
export const ADA_ASSET: Asset = { policy: '', name: '' };
```

```ts
export type Owners = Lock['lockerOwners'];
```

```ts
export type LockStep = Lock['steps'][number];
```

```ts
export interface ClaimableSummary {
  readonly vested: string;
  readonly claimed: string;
  readonly claimable: string;
  readonly remaining: string;
}
```

```ts
export interface PayrollTransitionResult {
  readonly nextLock: Lock;
  readonly payout: string;
  readonly reserveReturned: string;
  readonly burnNft: boolean;
  readonly isFinal: boolean;
  readonly vested: string;
  readonly remaining: string;
}
```

```ts
export interface MultiBeneficiaryItem {
  readonly lock: Lock;
  readonly action: Claim;
}
```

```ts
export interface MultiBeneficiaryResultItem {
  readonly id: string;
  readonly beneficiaryKey: string;
  readonly result: PayrollTransitionResult;
}
```

```ts
export function isUint(n: bigint): boolean ;
```

```ts
export function isPosUint(n: bigint): boolean ;
```

```ts
export function compareHexBytes(a: string, b: string): number ;
```

```ts
export function assetEqual(a: Asset, b: Asset): boolean ;
```

```ts
export function compareAsset(a: Asset, b: Asset): number ;
```

```ts
export function isWellFormedOwners(owners: Owners): boolean ;
```

```ts
export function isWellFormedSteps(
  steps: readonly LockStep[],
  cliff: bigint,
  end: bigint,
  total: bigint,
): boolean ;
```

```ts
export function isWellFormedLock(rawLock: unknown): rawLock is Lock ;
```

```ts
export function assertWellFormedLock(rawLock: unknown): Lock ;
```

```ts
export function parseClaimAction(rawAction: unknown): Claim ;
```

```ts
export function computeVestedAt(rawLock: Lock, atMs: bigint): bigint ;
```

```ts
export function computeClaimableAt(rawLock: Lock, lowerStr: string): ClaimableSummary ;
```

```ts
export function evaluatePayrollTransition(
  rawLock: Lock,
  rawAction: Claim,
  lowerStr: string,
  upperStr: string,
): PayrollTransitionResult ;
```

```ts
export function evaluateMultiBeneficiaryBatch(
  entries: readonly MultiBeneficiaryItem[],
  lowerStr: string,
  upperStr: string,
): readonly MultiBeneficiaryResultItem[] ;
```

```ts
export class PayrollPort { /* see source for methods */ }
```

```ts
export function createPayroll(): Payroll ;
```

```ts
export const payroll: Payroll = new PayrollPort();
```

## off-chain/payroll/consent.ts

[Source](../../../off-chain/payroll/consent.ts)

```ts
export const PAYROLL_CONSENT_DOMAIN = 'warppact-payroll-consent-v2' as const;
```

```ts
export const PAYROLL_REINVEST_DOMAIN = 'warppact-payroll-reinvest-v2' as const;
```

```ts
export interface ContractorConsentPayload {
  readonly domain: typeof PAYROLL_CONSENT_DOMAIN;
  readonly network: string;
  readonly lockId: string;
  readonly lockHash: string;
  readonly beneficiaryKey: string;
  readonly asset: Asset;
  readonly total: string;
  readonly start: string;
  readonly cliff: string;
  readonly end: string;
  readonly steps: Lock['steps'];
  readonly reserve: string;
  readonly stateVersion: string;
  readonly nonce: string;
  readonly issuedAtMs: string;
  readonly expiresAtMs: string;
}
```

```ts
export type SignatureProof =
  | {
      readonly scheme: 'ed25519';
      readonly publicKeyHex: string;
      readonly signatureHex: string;
    }
  | {
      readonly scheme: 'cip30-cose';
      readonly coseKeyHex: string;
      readonly coseSign1Hex: string;
    };
```

```ts
export type CoseVerifier = (
  messageBytes: Uint8Array,
  coseKeyHex: string,
  coseSign1Hex: string,
  expectedKeyHash: string,
) => Promise<boolean>;
```

```ts
export interface VerifiedContractorConsent {
  readonly consentDigest: string;
  readonly lockHash: string;
  readonly lockId: string;
  readonly beneficiaryKey: string;
  readonly stateVersion: string;
  readonly nonce: string;
}
```

```ts
export interface ReinvestIntentPayload {
  readonly domain: typeof PAYROLL_REINVEST_DOMAIN;
  readonly network: string;
  readonly intentId: string;
  readonly sourceLockId: string;
  readonly claimOpId: string;
  readonly beneficiaryKey: string;
  readonly asset: Asset;
  readonly q: string;
  readonly target: string;
  readonly targetKind: 'vault' | 'lock' | 'address';
  readonly nonce: string;
  readonly issuedAtMs: string;
  readonly expiresAtMs: string;
}
```

```ts
export interface VerifiedReinvestIntent {
  readonly intentDigest: string;
  readonly intentId: string;
  readonly sourceLockId: string;
  readonly beneficiaryKey: string;
  readonly q: string;
  readonly target: string;
  readonly targetKind: 'vault' | 'lock' | 'address';
  readonly nonce: string;
}
```

```ts
export function deriveCardanoKeyHash(publicKeyHex: string): string ;
```

```ts
export function verifyEd25519Signature(
  messageBytes: Uint8Array,
  publicKeyHex: string,
  signatureHex: string,
  expectedKeyHash: string,
): boolean ;
```

```ts
export function signCanonicalEd25519(messageBytes: Uint8Array, privateKey: KeyObject): string ;
```

```ts
export function hashLockTerms(rawLock: Lock): string ;
```

```ts
export function issueContractorConsentPayload(options: {
  readonly lock: Lock;
  readonly network: string;
  readonly stateVersion: string;
  readonly issuedAtMs: string;
  readonly expiresAtMs: string;
  readonly nonce?: string;
}): ContractorConsentPayload ;
```

```ts
export function buildContractorConsentMessage(payload: ContractorConsentPayload): {
  readonly text: string;
  readonly bytes: Buffer;
  readonly digest: string;
} ;
```

```ts
export async function verifyContractorConsentBeforeFunding(options: {
  readonly lock: Lock;
  readonly network: string;
  readonly consent: unknown;
  readonly proof: unknown;
  readonly nowMs: string;
  readonly expectedStateVersion?: string;
  readonly usedNonces?: ReadonlySet<string>;
  readonly verifyCose?: CoseVerifier;
}): Promise<VerifiedContractorConsent> ;
```

```ts
export class ConsentConflictGuard { /* see source for methods */ }
```

```ts
export function issueReinvestIntentPayload(options: {
  readonly lock: Lock;
  readonly network: string;
  readonly intentId: string;
  readonly claimOpId: string;
  readonly q: string;
  readonly target: string;
  readonly targetKind: 'vault' | 'lock' | 'address';
  readonly issuedAtMs: string;
  readonly expiresAtMs: string;
  readonly nonce?: string;
}): ReinvestIntentPayload ;
```

```ts
export function buildReinvestIntentMessage(payload: ReinvestIntentPayload): {
  readonly text: string;
  readonly bytes: Buffer;
  readonly digest: string;
} ;
```

```ts
export async function verifyReinvestIntent(options: {
  readonly lock: Lock;
  readonly network: string;
  readonly claimedQ: string;
  readonly intent: unknown;
  readonly proof: unknown;
  readonly nowMs: string;
  readonly usedIntentIds?: ReadonlySet<string>;
  readonly forbiddenNonces?: ReadonlySet<string>;
  readonly verifyCose?: CoseVerifier;
}): Promise<VerifiedReinvestIntent> ;
```

## off-chain/payroll/treasury.ts

[Source](../../../off-chain/payroll/treasury.ts)

```ts
export type PayrollScheduleStatus =
  | 'reserved'
  | 'submitted'
  | 'active'
  | 'partially-claimed'
  | 'completed'
  | 'cancelled-unfunded'
  | 'rolled-back';
```

```ts
export type ReinvestRecordEntry = {
  readonly intentId: string;
  readonly tx: string;
  readonly q: string;
  readonly target: string;
  readonly targetKind: 'vault' | 'lock' | 'address';
  readonly block: string;
  readonly slot: string;
};
```

```ts
export type PayrollLockSnapshot = {
  readonly lock: Lock;
  readonly ref: string;
  readonly block: string;
  readonly slot: string;
  readonly tx: string;
};
```

```ts
export type PayrollScheduleRecord = {
  readonly id: string;
  readonly account: string;
  readonly parentAccount: string | null;
  readonly idempotencyKey: string;
  readonly allocationId: string | null;
  readonly departmentId: string | null;
  readonly poolId: string | null;
  readonly status: PayrollScheduleStatus;
  readonly lock: Lock;
  readonly scriptHash: string;
  readonly lockAddress: string;
  readonly lockAddressHex: string;
  readonly genesis32: string;
  readonly seedRef: string;
  readonly fundingTx: string | null;
  readonly fundingBlock: string | null;
  readonly fundingSlot: string | null;
  readonly currentRef: string | null;
  readonly lastTx: string | null;
  readonly lastBlock: string | null;
  readonly lastSlot: string | null;
  readonly reserveFundedByAccount: boolean;
  readonly consentDigest: string;
  readonly consentNonce: string;
  readonly stateVersion: string;
  readonly lastCanonicalSnapshot: PayrollLockSnapshot | null;
  readonly reinvestHistory: ReadonlyArray<ReinvestRecordEntry>;
  readonly updatedAtMs: string;
  readonly version: string;
};
```

```ts
export type PayrollSqlRow = {
  readonly orgId: string;
  readonly network: string;
  readonly account: string;
  readonly id: string;
  readonly lockRecord: Lock;
  readonly ref: string;
};
```

```ts
export type PayrollAssetLockedSummary = {
  readonly asset: Asset;
  readonly principalRemaining: string;
  readonly reserveLocked: string;
  readonly totalLocked: string;
};
```

```ts
export type PayrollTreasuryReconciliationReport = {
  readonly orgId: string;
  readonly network: string;
  readonly account: string;
  readonly parentAccount: string | null;
  readonly locksTotalCount: number;
  readonly activeLocksCount: number;
  readonly completedLocksCount: number;
  readonly rolledBackLocksCount: number;
  readonly expectedLockedByAsset: ReadonlyArray<PayrollAssetLockedSummary>;
  readonly treasuryAccounting: VaultTreasuryAccounting;
  readonly internalNetZero: InternalNetAuditReport;
  readonly matched: boolean;
  readonly mismatches: ReadonlyArray<string>;
};
```

```ts
export type PayrollAllocateDraftPlan = {
  readonly lock: Lock;
  readonly script: PayrollScriptInstance;
  readonly env: PayrollChainEnv;
  readonly changeAddress: string;
  readonly collateralUtxo: MeshUtxoLike | string;
  readonly lockerSignerKeyHashes: ReadonlyArray<string>;
  readonly consent?: {
    readonly network: string;
    readonly consent: ContractorConsentPayload | unknown;
    readonly proof: SignatureProof | unknown;
    readonly nowMs: string;
    readonly expectedStateVersion?: string;
    readonly verifyCose?: CoseVerifier;
  };
  readonly mode: 'CreateLock' | 'CoreAllocateCreateLock' | 'SettlementAllocate';
  readonly fundingUtxos?: ReadonlyArray<MeshUtxoLike | string>;
  readonly settlementAllocate?: {
    readonly engine: Pick<SettlementEngine, 'buildAction'>;
    readonly scope: Scope;
    readonly context: SettlementAllocateContext;
  };
  readonly coreAllocate?: {
    readonly coreScriptCode?: string;
    readonly coreReferenceScript?: ReferenceScriptSpec;
    readonly payrollReferenceScript?: ReferenceScriptSpec;
    readonly coreStateUtxo: MeshUtxoLike | string;
    readonly nextCoreStateDatumHex: string;
    readonly nextCoreStateValue: Readonly<Record<string, bigint>>;
    readonly allocateEnvelopeRedeemerHex: string;
    readonly externalFundingUtxos: ReadonlyArray<MeshUtxoLike | string>;
    readonly requiredSignerKeyHashes: ReadonlyArray<string>;
  };
};
```

```ts
export type PayrollDevnetS2StepId =
  | 'create-consent'
  | 'reserve-treasury-allocation'
  | 'build-and-submit-create-lock'
  | 'confirm-allocation-and-record-lock'
  | 'partial-claim-and-record'
  | 'final-claim-or-complete-burn'
  | 'reconcile-and-verify-reports';
```

```ts
export type PayrollDevnetS2Plan = {
  readonly milestone: 'M10B';
  readonly scenario: 'S2';
  readonly genesis32: string;
  readonly lockId: string;
  readonly asset: Asset;
  readonly total: string;
  readonly reserve: string;
  readonly partialClaimQ: string;
  readonly remainingClaimQ: string;
  readonly steps: ReadonlyArray<{
    readonly id: PayrollDevnetS2StepId;
    readonly description: string;
    readonly requiresBurnNft: boolean;
  }>;
  readonly requiredEvidenceFields: readonly [
    'beforeUtxos',
    'afterUtxos',
    'txIds',
    'units',
    'points',
    'accountingSnapshot',
  ];
};
```

```ts
export function verifyTreasuryAllocationTarget(input: {
  readonly lock: Lock;
  readonly script: PayrollScriptInstance;
  readonly action: Extract<Action, { name: 'Allocate' }>;
}): void ;
```

```ts
export function createPayrollAllocateBuilder(options: {
  readonly resolvePlan: (
    action: Extract<Action, { name: 'Allocate' }>,
    childAccount: string,
    read: Read,
  ) => Promise<PayrollAllocateDraftPlan | null> | PayrollAllocateDraftPlan | null;
  readonly guard?: ConsentConflictGuard;
}): AllocateBuilder & {
  getBuiltDraftByBodyHash(bodyHash: string): BuiltPayrollDraft | undefined;
  getBuiltSettlementByBodyHash(bodyHash: string): BuiltSettlementResult | undefined;
} ;
```

```ts
export type PayrollVaultRow = {
  readonly orgId: string;
  readonly network: string;
  readonly account: string;
  readonly vaultType: 'dedicated' | 'default' | 'shared' | 'treasury' | 'child';
  readonly manifest: Record<string, unknown>;
  readonly version: string;
};
```

```ts
export function createPayrollLiveTreasuryDeps(
  options: LiveTreasuryExecutionDepsOptions & { readonly payrollAllocateBuilder?: AllocateBuilder },
) ;
```

```ts
export function createPayrollTreasuryAdapter(options: {
  readonly db: DbAdapter;
  readonly consentGuard?: ConsentConflictGuard;
  readonly service?: TreasuryService;
  readonly liveDeps?: LiveTreasuryExecutionDepsOptions & { readonly payrollAllocateBuilder?: AllocateBuilder };
  readonly deps?: TreasuryExecutionDeps;
  readonly clock?: () => bigint;
}) ;
```

```ts
export function createPayrollS2DevnetPlan(input: {
  readonly genesis32: string;
  readonly lock: Lock;
  readonly partialClaimQ: string;
}): PayrollDevnetS2Plan ;
```

## off-chain/rewards/src/index.ts

[Source](../../../off-chain/rewards/src/index.ts)

```ts
export { RewardsError } from './errors.ts';
```

```ts
export type { RewardsErrorOptions, RewardsFailureCode } from './errors.ts';
```

```ts
export {
  HASH28_RE,
  HASH32_RE,
  MAX_UINT,
  SIG64_RE,
  blake2b224Hex,
  blake2b256Hex,
  computeNullifier,
  deriveAttestorKeyHash,
  encodeAttestationMessage,
  encodeAttestationMessageHex,
  encodeNullifierInput,
  generateAttestorKeyPair,
  publicKeyFromPrivateKey,
  signAttestation,
  verifyAttestation,
} from './crypto.ts';
```

```ts
export type {
  AttestationFields,
  AttestorKeyPair,
  SignedAttestation,
} from './crypto.ts';
```

```ts
export {
  MARKER_NAME_HEX,
  MAX_REWARD_SLOTS,
  MINT_CONSTRUCTORS,
  REWARD_CONSTRUCTORS,
  compareHexBytes,
  decodeMintAction,
  decodePool,
  decodeReward,
  encodeMintAction,
  encodePool,
  encodeReward,
  insertSortedHash,
  isWellFormedOwners,
  isWellFormedPool,
  poolDatumHash,
  poolIdFromPolicy,
  validateRewardAction,
} from './codec.ts';
```

```ts
export type { MintAction } from './codec.ts';
```

```ts
export {
  RewardsTransition,
  createRewards,
  derivePoolState,
} from './rewards.ts';
```

```ts
export type { RewardsConfig } from './rewards.ts';
```

```ts
export {
  DEFAULT_PLUTUS_BLUEPRINT_PATH,
  DEFAULT_SLOT_CONFIG_PREPROD,
  REWARDS_MINT_TITLE,
  REWARDS_SPEND_TITLE,
  addWitnessesToRewardsTx,
  buildClosePoolTx,
  buildCreatePoolTx,
  buildRedeemTx,
  buildRevokeTx,
  computeMinPayoutLovelace,
  computeMinPoolReserve,
  createRewardsChainSubmitter,
  deriveCampaignScript,
  encodeOutputReferenceDataHex,
  keyHashToEnterpriseAddress,
  loadRewardsBlueprint,
  resolveNetworkId,
  resolvePaymentKeyHash,
  signBuiltRewardsTx,
} from './integration/tx.ts';
```

```ts
export type {
  BuiltRewardsTx,
  CampaignScriptRef,
  ClosePoolTxInput,
  CreatePoolTxInput,
  OutRefInput,
  RedeemTxInput,
  RevokeTxInput,
  RewardsBlueprint,
  RewardsChainSubmitter,
  RewardsNetworkInput,
  RewardsProtocolParams,
  RewardsTxOptions,
  SignedRewardsTx,
} from './integration/tx.ts';
```

```ts
export {
  CAMPAIGN_STATUSES,
  createCampaignAllocateBuilder,
  createCampaignSettlementAllocateBuilder,
  createLiveRewardsTreasuryDeps,
  createRewardsOrganizationBridge,
} from './integration/treasury.ts';
```

```ts
export type {
  CampaignAllocateBuilderOptions,
  CampaignChainAnchor,
  CampaignClaimView,
  CampaignConservationReport,
  CampaignFundingSource,
  CampaignMetadataRecord,
  CampaignPoolView,
  CampaignRecoveryDestination,
  CampaignStatus,
  CloseCampaignPoolInput,
  CreateCampaignPoolBridgeInput,
  LiveRewardsTreasuryDepsOptions,
  RedeemCampaignRewardInput,
  RevokeCampaignNullifierInput,
  RewardsOrganizationBridge,
  RewardsOrganizationBridgeOptions,
} from './integration/treasury.ts';
```

## off-chain/rewards/src/crypto.ts

[Source](../../../off-chain/rewards/src/crypto.ts)

```ts
export const MAX_UINT = 9223372036854775807n;
```

```ts
export const HASH28_RE = /^[a-f0-9]{56}$/;
```

```ts
export const HASH32_RE = /^[a-f0-9]{64}$/;
```

```ts
export const SIG64_RE = /^[a-f0-9]{128}$/;
```

```ts
export type AttestationFields = {
  readonly genesis: string;
  readonly poolId: string;
  readonly event: string;
  readonly key: string;
  readonly q: string;
  readonly expiry: string;
};
```

```ts
export type SignedAttestation = AttestationFields & {
  readonly signature: string;
  readonly messageHex: string;
  readonly nullifier: string;
  readonly publicKey: string;
  readonly attestorKey: string;
};
```

```ts
export type AttestorKeyPair = {
  readonly privateKeyHex: string;
  readonly publicKeyHex: string;
  readonly keyHash: string;
};
```

```ts
export function blake2b224Hex(bytes: Uint8Array): string ;
```

```ts
export function blake2b256Hex(bytes: Uint8Array): string ;
```

```ts
export function encodeAttestationMessage(fields: AttestationFields): Uint8Array ;
```

```ts
export function encodeAttestationMessageHex(fields: AttestationFields): string ;
```

```ts
export function encodeNullifierInput(poolId: string, event: string, key: string): Uint8Array ;
```

```ts
export function computeNullifier(poolId: string, event: string, key: string): string ;
```

```ts
export function deriveAttestorKeyHash(publicKeyHex: string): string ;
```

```ts
export function publicKeyFromPrivateKey(privateKeyHex: string): string ;
```

```ts
export function generateAttestorKeyPair(): AttestorKeyPair ;
```

```ts
export function signAttestation(
  fields: AttestationFields,
  privateKeyHex: string,
): SignedAttestation ;
```

```ts
export function verifyAttestation(
  fields: AttestationFields & { readonly signature: string },
  publicKeyHex: string,
): boolean ;
```

## off-chain/rewards/src/integration/tx.ts

[Source](../../../off-chain/rewards/src/integration/tx.ts)

```ts
export const DEFAULT_PLUTUS_BLUEPRINT_PATH = fileURLToPath(
  new URL('../../../../on-chain/plutus.json', import.meta.url),
);
```

```ts
export const DEFAULT_SLOT_CONFIG_PREPROD = {
  zeroTime: 1655769600000,
  zeroSlot: 86400,
  slotLength: 1000,
} as const;
```

```ts
export const REWARDS_SPEND_TITLE = 'v2/rewards.rewards.spend';
```

```ts
export const REWARDS_MINT_TITLE = 'v2/rewards.rewards.mint';
```

```ts
export type RewardsNetworkInput = TxBuilderOptions['network'];
```

```ts
export type RewardsProtocolParams = NonNullable<TxBuilderOptions['params']>;
```

```ts
export interface RewardsTxOptions {
  readonly network?: RewardsNetworkInput;
  readonly evaluator?: TxBuilderOptions['evaluator'];
  readonly provider?: TxBuilderOptions['provider'];
  readonly submitter?: TxBuilderOptions['submitter'];
  readonly params?: RewardsProtocolParams;
  readonly costModels?: TxBuilderOptions['costModels'];
  readonly blueprintPath?: string;
}
```

```ts
export interface RewardsBlueprint {
  readonly spendTitle: string;
  readonly mintTitle: string;
  readonly plutusVersion: string;
  readonly compiledCode: string;
  readonly hash: string;
  readonly parameters: readonly string[];
}
```

```ts
export interface OutRefInput {
  readonly txHash: string;
  readonly outputIndex: number | bigint | string;
}
```

```ts
export interface CampaignScriptRef {
  readonly policyId: string;
  readonly poolId: string;
  readonly scriptCode: string;
  readonly scriptAddress: string;
  readonly networkId: 0 | 1;
  readonly genesis: string;
  readonly seedRef: {
    readonly txHash: string;
    readonly outputIndex: number;
  };
  readonly attestorVk: string;
  readonly attestorKeyHash: string;
  readonly blueprintHash: string;
}
```

```ts
export interface BuiltRewardsTx {
  readonly action: 'CreatePool' | 'Redeem' | 'Revoke' | 'Close';
  readonly builtTx: BuiltTx;
  readonly bodyHash: string;
  readonly unsignedTxHex: string;
  readonly txHash: string;
  readonly fee: string;
  readonly exUnits: { readonly mem: string; readonly steps: string };
  readonly script: CampaignScriptRef;
  readonly pool: Pool | null;
  readonly poolDatumHex: string | null;
  readonly poolOutput: BuiltOutput | null;
  readonly payoutOutput: BuiltOutput | null;
  readonly recoveryOutput: BuiltOutput | null;
  readonly changeOutputs: readonly BuiltOutput[];
  readonly requiredSigners: readonly string[];
  readonly validFromMs: number | null;
  readonly validUntilMs: number | null;
  readonly draft: Draft;
}
```

```ts
export interface SignedRewardsTx {
  readonly signedTxHex: string;
  readonly txHash: string;
  readonly bodyHash: string;
  readonly witnessSetHex: string;
  readonly witness: Witness;
  readonly signedKeyHashes: readonly string[];
}
```

```ts
export interface CreatePoolTxInput {
  readonly blueprint?: RewardsBlueprint;
  readonly txOptions?: RewardsTxOptions;
  readonly genesis: string;
  readonly seedUtxo: UtxoInput;
  readonly owners: Pool['owners'];
  readonly attestorVk: string;
  readonly asset: Pool['asset'];
  readonly remaining: string | number | bigint;
  readonly end: string | number | bigint;
  readonly reserve?: string | number | bigint;
  readonly capacitySlots?: number;
  readonly signerKeyHashes?: readonly string[];
  readonly fundingUtxos?: readonly UtxoInput[];
  readonly collateralUtxo?: UtxoInput;
  readonly changeAddress: string;
}
```

```ts
export interface RedeemTxInput {
  readonly txOptions?: RewardsTxOptions;
  readonly script: CampaignScriptRef;
  readonly currentPool: Pool;
  readonly poolUtxo: UtxoInput;
  readonly attestation: {
    readonly event: string;
    readonly key: string;
    readonly q: string | number | bigint;
    readonly expiry: string | number | bigint;
    readonly signature: string;
  };
  readonly payoutAddress?: string;
  readonly payoutLovelace?: string | number | bigint;
  readonly feeUtxos: readonly UtxoInput[];
  readonly feeSignerKeyHashes?: readonly string[];
  readonly collateralUtxo: UtxoInput;
  readonly changeAddress: string;
  readonly nowMs?: number | bigint;
  readonly validFromMs?: number | bigint;
  readonly validUntilMs?: number | bigint;
}
```

```ts
export interface RevokeTxInput {
  readonly txOptions?: RewardsTxOptions;
  readonly script: CampaignScriptRef;
  readonly currentPool: Pool;
  readonly poolUtxo: UtxoInput;
  readonly hash: string;
  readonly signerKeyHashes?: readonly string[];
  readonly feeUtxos: readonly UtxoInput[];
  readonly feeSignerKeyHashes?: readonly string[];
  readonly collateralUtxo: UtxoInput;
  readonly changeAddress: string;
  readonly nowMs?: number | bigint;
}
```

```ts
export interface ClosePoolTxInput {
  readonly txOptions?: RewardsTxOptions;
  readonly script: CampaignScriptRef;
  readonly currentPool: Pool;
  readonly poolUtxo: UtxoInput;
  readonly signerKeyHashes?: readonly string[];
  readonly feeUtxos: readonly UtxoInput[];
  readonly feeSignerKeyHashes?: readonly string[];
  readonly collateralUtxo: UtxoInput;
  readonly changeAddress: string;
  readonly ownerRecoveryAddress?: string;
  readonly nowMs?: number | bigint;
  readonly validFromMs?: number | bigint;
  readonly validUntilMs?: number | bigint;
}
```

```ts
export interface RewardsChainSubmitter {
  buildCreatePool(input: CreatePoolTxInput): Promise<BuiltRewardsTx>;
  buildRedeem(input: RedeemTxInput): Promise<BuiltRewardsTx>;
  buildRevoke(input: RevokeTxInput): Promise<BuiltRewardsTx>;
  buildClosePool(input: ClosePoolTxInput): Promise<BuiltRewardsTx>;
  submitSignedTx(signedTxHex: string): Promise<string>;
}
```

```ts
export function resolveNetworkId(network: RewardsNetworkInput = 'preprod'): 0 | 1 ;
```

```ts
export function keyHashToEnterpriseAddress(keyHash: string, networkId: 0 | 1 = 0): string ;
```

```ts
export function resolvePaymentKeyHash(address: string): string ;
```

```ts
export function loadRewardsBlueprint(plutusJsonPath = DEFAULT_PLUTUS_BLUEPRINT_PATH): RewardsBlueprint ;
```

```ts
export function encodeOutputReferenceDataHex(txHash: string, outputIndex: number | bigint | string): string ;
```

```ts
export function deriveCampaignScript(input: {
  readonly blueprint?: RewardsBlueprint;
  readonly plutusJsonPath?: string;
  readonly genesis: string;
  readonly seedRef: OutRefInput;
  readonly attestorVk: string;
  readonly network?: RewardsNetworkInput;
}): CampaignScriptRef ;
```

```ts
export function computeMinPoolReserve(options: {
  readonly pool?: Pool;
  readonly owners?: Pool['owners'];
  readonly asset?: Pool['asset'];
  readonly remaining?: string | number | bigint;
  readonly end?: string | number | bigint;
  readonly reserveEstimate?: string | number | bigint;
  readonly targetSlots?: number;
  readonly params?: RewardsProtocolParams;
}): string ;
```

```ts
export function computeMinPayoutLovelace(options: {
  readonly asset: Pool['asset'];
  readonly q: string | number | bigint;
  readonly payoutAddress?: string;
  readonly params?: RewardsProtocolParams;
}): string ;
```

```ts
export async function buildCreatePoolTx(input: CreatePoolTxInput): Promise<BuiltRewardsTx> ;
```

```ts
export async function buildRedeemTx(input: RedeemTxInput): Promise<BuiltRewardsTx> ;
```

```ts
export async function buildRevokeTx(input: RevokeTxInput): Promise<BuiltRewardsTx> ;
```

```ts
export async function buildClosePoolTx(input: ClosePoolTxInput): Promise<BuiltRewardsTx> ;
```

```ts
export async function signBuiltRewardsTx(
  builtTx: BuiltTx,
  privateKeysHex: readonly string[],
): Promise<SignedRewardsTx> ;
```

```ts
export async function addWitnessesToRewardsTx(
  builtTx: BuiltTx,
  ...witnessesOrTxs: string[]
): Promise<SignedRewardsTx> ;
```

```ts
export function createRewardsChainSubmitter(txOptions: RewardsTxOptions): RewardsChainSubmitter ;
```

## off-chain/rewards/src/integration/treasury.ts

[Source](../../../off-chain/rewards/src/integration/treasury.ts)

```ts
export const CAMPAIGN_STATUSES = ['active', 'exhausted', 'closed'] as const;
```

```ts
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];
```

```ts
export type CampaignFundingSource = 'vault' | 'external';
```

```ts
export type CampaignRecoveryDestination = 'vault' | 'owner_external';
```

```ts
export interface CampaignMetadataRecord {
  readonly kind: 'campaign_pool';
  readonly poolId: string;
  readonly policyId: string;
  readonly scriptAddress: string;
  readonly account: string;
  readonly attestorVk: string;
  readonly seedTxHash: string | null;
  readonly seedOutputIndex: string | null;
  readonly budgetPoolId: string | null;
  readonly departmentId: string | null;
  readonly costCenter: string | null;
  readonly fundingSource: CampaignFundingSource;
  readonly status: CampaignStatus;
  readonly initialRemaining: string;
  readonly initialReserve: string;
  readonly claimedTotal: string;
  readonly claimCount: string;
  readonly revokedCount: string;
  readonly recoveredRemaining: string;
  readonly recoveredReserve: string;
  readonly recoveryDestination: CampaignRecoveryDestination | null;
  readonly createTx: string;
  readonly closeTx: string | null;
  readonly createdAtMs: string;
  readonly updatedAtMs: string;
  readonly version: string;
}
```

```ts
export interface CampaignPoolView {
  readonly account: string;
  readonly pool: Pool;
  readonly ref: string;
  readonly metadata: CampaignMetadataRecord;
}
```

```ts
export interface CampaignClaimView {
  readonly account: string;
  readonly poolId: string;
  readonly nullifier: string;
  readonly tx: string;
  readonly q: string;
}
```

```ts
export interface CampaignChainAnchor {
  readonly txHash: string;
  readonly outputIndex?: number | bigint | string;
  readonly block: string;
  readonly slot?: number | bigint | string;
  readonly parentBlock?: string;
}
```

```ts
export interface CreateCampaignPoolBridgeInput {
  readonly account: string;
  readonly owners: Pool['owners'];
  readonly attestorVk: string;
  readonly asset: Asset;
  readonly remaining: string | number | bigint;
  readonly end: string | number | bigint;
  readonly reserve?: string | number | bigint;
  readonly capacitySlots?: number;
  readonly budgetPoolId?: string | null;
  readonly departmentId?: string | null;
  readonly fundingSource?: CampaignFundingSource;
  readonly signerKeyHashes?: readonly string[];
  readonly blueprint?: RewardsBlueprint;
  readonly txOptions?: RewardsTxOptions;
  readonly verifyObserver?: boolean;
  readonly chain?: {
    readonly seedUtxo: UtxoInput;
    readonly fundingUtxos?: readonly UtxoInput[];
    readonly collateralUtxo?: UtxoInput;
    readonly changeAddress: string;
    readonly block: string;
    readonly slot: number | bigint | string;
    readonly parentBlock?: string;
  };
  readonly settlement?: {
    readonly poolId?: string;
    readonly seedRef?: { readonly txHash: string; readonly outputIndex: number | bigint | string };
    readonly txHash: string;
    readonly outputIndex?: number | bigint | string;
    readonly block: string;
    readonly slot: number | bigint | string;
    readonly parentBlock?: string;
    readonly scriptAddress?: string;
  };
}
```

```ts
export interface RedeemCampaignRewardInput {
  readonly account: string;
  readonly poolId: string;
  readonly attestation: {
    readonly event: string;
    readonly key: string;
    readonly q: string | number | bigint;
    readonly expiry: string | number | bigint;
    readonly signature: string;
  };
  readonly nowMs?: string | number | bigint;
  readonly validFromMs?: string | number | bigint;
  readonly validUntilMs?: string | number | bigint;
  readonly payoutAddress?: string;
  readonly payoutLovelace?: string | number | bigint;
  readonly txOptions?: RewardsTxOptions;
  readonly verifyObserver?: boolean;
  readonly chain?: {
    readonly script: CampaignScriptRef;
    readonly poolUtxo: UtxoInput;
    readonly feeUtxos: readonly UtxoInput[];
    readonly feeSignerKeyHashes?: readonly string[];
    readonly collateralUtxo: UtxoInput;
    readonly changeAddress: string;
    readonly block: string;
    readonly slot: number | bigint | string;
    readonly parentBlock?: string;
  };
  readonly settlement?: CampaignChainAnchor;
  readonly attributeExpense?: {
    readonly opId?: string;
    readonly category?: string;
    readonly description?: string;
    readonly merchant?: string | null;
    readonly policyId?: string | null;
    readonly fee?: string;
    readonly networkFee?: string;
    readonly autoReconcile?: boolean;
  };
  readonly projectOperation?: {
    readonly principal?: string;
    readonly eventId?: string;
    readonly version?: string;
    readonly op: Operation;
  };
}
```

```ts
export interface RevokeCampaignNullifierInput {
  readonly account: string;
  readonly poolId: string;
  readonly hash: string;
  readonly signerKeyHashes?: readonly string[];
  readonly nowMs?: string | number | bigint;
  readonly txOptions?: RewardsTxOptions;
  readonly chain?: {
    readonly script: CampaignScriptRef;
    readonly poolUtxo: UtxoInput;
    readonly feeUtxos: readonly UtxoInput[];
    readonly feeSignerKeyHashes?: readonly string[];
    readonly collateralUtxo: UtxoInput;
    readonly changeAddress: string;
    readonly block?: string;
    readonly slot?: number | bigint | string;
  };
  readonly settlement?: {
    readonly txHash: string;
    readonly outputIndex?: number | bigint | string;
  };
}
```

```ts
export interface CloseCampaignPoolInput {
  readonly account: string;
  readonly poolId: string;
  readonly signerKeyHashes?: readonly string[];
  readonly recoveryDestination?: CampaignRecoveryDestination;
  readonly ownerRecoveryAddress?: string;
  readonly nowMs?: string | number | bigint;
  readonly validFromMs?: string | number | bigint;
  readonly validUntilMs?: string | number | bigint;
  readonly txOptions?: RewardsTxOptions;
  readonly verifyObserver?: boolean;
  readonly chain?: {
    readonly script: CampaignScriptRef;
    readonly poolUtxo: UtxoInput;
    readonly feeUtxos: readonly UtxoInput[];
    readonly feeSignerKeyHashes?: readonly string[];
    readonly collateralUtxo: UtxoInput;
    readonly changeAddress: string;
    readonly block: string;
    readonly slot: number | bigint | string;
    readonly parentBlock?: string;
  };
  readonly settlement?: CampaignChainAnchor;
}
```

```ts
export interface CampaignConservationReport {
  readonly poolId: string;
  readonly account: string;
  readonly status: CampaignStatus;
  readonly initialRemaining: string;
  readonly claimedTotal: string;
  readonly claimRowsSum: string;
  readonly currentRemaining: string;
  readonly recoveredRemaining: string;
  readonly conserved: boolean;
  readonly claimCount: number;
  readonly usedHashesCount: number;
  readonly revokedHashesCount: number;
}
```

```ts
export interface CampaignAllocateBuilderOptions {
  readonly networkFee?: string;
  readonly fee?: string;
  readonly reserve?: string;
  readonly collateral?: string;
  readonly upperOffsetMs?: bigint;
  readonly customBuildDraft?: (
    read: Read,
    action: Extract<Action, { name: 'Allocate' }>,
    childAccount: string,
  ) => Promise<Draft>;
}
```

```ts
export interface RewardsOrganizationBridgeOptions {
  readonly db: DbAdapter;
  readonly treasuryService?: TreasuryService;
  readonly organization?: Organization;
  readonly genesis: string;
  readonly network?: RewardsNetworkInput;
  readonly txOptions?: RewardsTxOptions;
  readonly attestorKeys?: readonly string[] | Readonly<Record<string, string>>;
  readonly clock?: () => bigint;
  readonly treasuryDeps?: TreasuryExecutionDeps;
}
```

```ts
export interface RewardsOrganizationBridge {
  createCampaignPool(
    tenant: TenantScope,
    actorUserId: string,
    input: CreateCampaignPoolBridgeInput,
  ): Promise<{
    readonly campaign: CampaignPoolView;
    readonly builtTx: BuiltRewardsTx | null;
    readonly snapshot: VaultSnapshotSummary;
  }>;
  issueCampaignAttestation(input: {
    readonly poolId: string;
    readonly event: string;
    readonly key: string;
    readonly q: string | number | bigint;
    readonly expiry: string | number | bigint;
    readonly privateKeyHex: string;
  }): SignedAttestation;
  redeemCampaignReward(
    tenant: TenantScope,
    actorUserId: string | null,
    input: RedeemCampaignRewardInput,
  ): Promise<{
    readonly campaign: CampaignPoolView;
    readonly claim: CampaignClaimView;
    readonly builtTx: BuiltRewardsTx | null;
    readonly expenseId: string | null;
    readonly snapshot: VaultSnapshotSummary;
  }>;
  revokeCampaignNullifier(
    tenant: TenantScope,
    actorUserId: string,
    input: RevokeCampaignNullifierInput,
  ): Promise<{
    readonly campaign: CampaignPoolView;
    readonly builtTx: BuiltRewardsTx | null;
  }>;
  closeCampaignPool(
    tenant: TenantScope,
    actorUserId: string,
    input: CloseCampaignPoolInput,
  ): Promise<{
    readonly campaign: CampaignPoolView;
    readonly builtTx: BuiltRewardsTx | null;
    readonly recoveredRemaining: string;
    readonly recoveredReserve: string;
    readonly snapshot: VaultSnapshotSummary;
  }>;
  getCampaignPool(
    tenant: TenantScope,
    actorUserId: string,
    account: string,
    poolId: string,
  ): Promise<CampaignPoolView>;
  listCampaignPools(
    tenant: TenantScope,
    actorUserId: string,
    query?: { readonly account?: string; readonly status?: CampaignStatus; readonly limit?: number },
  ): Promise<readonly CampaignPoolView[]>;
  listCampaignClaims(
    tenant: TenantScope,
    actorUserId: string,
    account: string,
    poolId: string,
  ): Promise<readonly CampaignClaimView[]>;
  verifyCampaignConservation(
    tenant: TenantScope,
    actorUserId: string,
    account: string,
    poolId: string,
  ): Promise<CampaignConservationReport>;
}
```

```ts
export type LiveRewardsTreasuryDepsOptions = LiveTreasuryExecutionDepsOptions & {
  readonly fallbackCampaignAllocate?: CampaignAllocateBuilderOptions;
};
```

```ts
export function createCampaignSettlementAllocateBuilder(
  options: SettlementAllocateBuilderOptions,
): AllocateBuilder ;
```

```ts
export function createLiveRewardsTreasuryDeps(options: LiveRewardsTreasuryDepsOptions): {
  readonly deps: TreasuryExecutionDeps;
  readonly settlement: LiveSettlementBundle | null;
} ;
```

```ts
export function createCampaignAllocateBuilder(options: CampaignAllocateBuilderOptions = {}): AllocateBuilder ;
```

```ts
export function createRewardsOrganizationBridge(options: RewardsOrganizationBridgeOptions): RewardsOrganizationBridge ;
```

## off-chain/governance/index.ts

[Source](../../../off-chain/governance/index.ts)

```ts
export {
  ADDRESS_HEX_RE,
  EVEN_HEX_RE,
  FAILURE_HTTP_STATUS,
  GovernanceError,
  HEX56_RE,
  HEX64_RE,
  MAX_OWNERS,
  MAX_UINT,
  NONEMPTY_HEX_RE,
  OUTREF_RE,
  SIG64_RE,
  UUID4_RE,
  assertAddressHex,
  assertAmount,
  assertAsset,
  assertEvenHex,
  assertHex56,
  assertHex64,
  assertNoSecretFields,
  assertNonEmptyEvenHex,
  assertOutRef,
  assertPlainObject,
  assertPositiveAmount,
  assertUuidV4,
  blake2b224Hex,
  blake2b256Hex,
  canonicalJson,
  failGovernance,
  isGovernanceError,
  sha256Hex,
} from './errors.ts';
```

```ts
export type { Asset, FailureCode } from './errors.ts';
```

```ts
export {
  ACTION_CONSTRUCTORS,
  DEFAULT_RECOVERY_DELAY_MS,
  MARKER_NAME_HEX,
  MAX_FEE_BPS,
  compareAddress,
  compareAsset,
  compareHexBytes,
  computeProposalDigest,
  decodeAction,
  decodeGovernanceEnvelope,
  decodeOwners,
  decodePending,
  decodeRecovery,
  decodeSpendEnvelope,
  decodeState,
  encodeAction,
  encodeGovernanceEnvelope,
  encodeOwners,
  encodePending,
  encodeProposalDigestInput,
  encodeProposalDigestInputHex,
  encodeRecovery,
  encodeSpendEnvelope,
  encodeState,
  isUniqueSortedKeys,
  isWellFormedGrants,
  isWellFormedOwners,
  isWellFormedRecovery,
  isWellFormedSettings,
  isWellFormedState,
  ownersHash,
  parseGovernanceEnvelope,
  stateDatumHash,
  vaultIdFromPolicy,
} from './codec.ts';
```

```ts
export type {
  AssetThreshold,
  Balance,
  Counter,
  Fee,
  GovernanceEnvelope,
  Grant,
  HourSpan,
  Merchant,
  Owners,
  Pending,
  ProposalDigestInput,
  Recovery,
  Rule,
  Settings,
  SpendEnvelope,
  Window,
} from './codec.ts';
```

```ts
export {
  GovernanceCoordinator,
  createGovernanceCoordinator,
  createLiveM09GovernanceBridge,
  createLiveM09TreasuryAdapter,
  createM09TreasuryBridge,
  deriveCardanoKeyHash,
  deriveNextStateForAction,
  generateOwnerKeyPair,
  publicKeyFromPrivateKey,
  signProposalDigest,
  sortUniqueKeys,
  verifyDistinctSignerQuorum,
  verifyProposalWitness,
} from './governance.ts';
```

```ts
export type {
  CardanoTxVoteWitness,
  CardanoWitnessVerifier,
  CastGovernanceVoteInput,
  CreateGovernanceProposalInput,
  Ed25519VoteWitness,
  ExecuteGovernanceProposalInput,
  ExecutedProposalBundle,
  GovernanceCoordinatorConfig,
  GovernanceProposal,
  GovernanceTreasuryAdapter,
  LiveM09TreasuryAdapterOptions,
  NormalizedVoteWitness,
  ProposalStatus,
  QuorumKind,
  RecordedVote,
} from './governance.ts';
```

```ts
export {
  buildIndependentOwnerExitPlan,
  buildOwnerRotatePlan,
  buildRecoveryCancelPlan,
  buildRecoveryFinishPlan,
  buildRecoveryStartPlan,
  evaluateRecoveryTimelock,
} from './recovery.ts';
```

```ts
export type {
  GovernanceTxPayloadPlan,
  IndependentExitPayout,
  IndependentOwnerExitPlan,
  RecoveryTimelockEvaluation,
} from './recovery.ts';
```

## off-chain/governance/governance.ts

[Source](../../../off-chain/governance/governance.ts)

```ts
export type ProposalStatus =
  | 'open'
  | 'approved'
  | 'executed'
  | 'expired'
  | 'cancelled'
  | 'invalidated';
```

```ts
export type QuorumKind = 'owners' | 'approvalOwners' | 'recoveryOwners' | 'delegate';
```

```ts
export type Ed25519VoteWitness = {
  readonly scheme: 'ed25519';
  readonly publicKeyHex: string;
  readonly signatureHex: string;
};
```

```ts
export type CardanoTxVoteWitness = {
  readonly scheme: 'cardano-tx-witness';
  readonly bodyHash: string;
  readonly witnessSetHex: string;
};
```

```ts
export type NormalizedVoteWitness = Ed25519VoteWitness | CardanoTxVoteWitness;
```

```ts
export type CardanoWitnessVerifier = (
  digestHex: string,
  voterKeyHash: string,
  witness: CardanoTxVoteWitness,
) => Promise<boolean>;
```

```ts
export type RecordedVote = {
  readonly key: string;
  readonly witness: NormalizedVoteWitness;
  readonly votedAtMs: string;
};
```

```ts
export type GovernanceProposal = {
  readonly digest: string;
  readonly orgDigest: string;
  readonly unsignedBodyHex: string;
  readonly org: string;
  readonly network: string;
  readonly account: string;
  readonly genesis: string;
  readonly ref: string;
  readonly version: string;
  readonly nonce: string;
  readonly reserveIncrease: string;
  readonly expiry: string;
  readonly action: Action;
  readonly quorumKind: QuorumKind;
  readonly requiredThreshold: string;
  readonly eligibleKeys: readonly string[];
  readonly status: ProposalStatus;
  readonly votes: readonly RecordedVote[];
  readonly createdAtMs: string;
  readonly executedAtMs: string | null;
  readonly executedTx: string | null;
};
```

```ts
export type CreateGovernanceProposalInput = {
  readonly ref: string;
  readonly version: string;
  readonly nonce: string;
  readonly reserveIncrease?: string;
  readonly expiry: string;
  readonly action: Action;
  readonly nowMs: string;
};
```

```ts
export type CastGovernanceVoteInput = {
  readonly digest: string;
  readonly key: string;
  readonly witness: unknown;
  readonly nowMs: string;
};
```

```ts
export type ExecuteGovernanceProposalInput = {
  readonly digest: string;
  readonly validityLowerMs: string;
  readonly validityUpperMs: string;
  readonly cosigners?: readonly string[];
};
```

```ts
export type ExecutedProposalBundle = {
  readonly proposal: GovernanceProposal;
  readonly envelope: GovernanceEnvelope;
  readonly spendEnvelope: SpendEnvelope;
  readonly envelopeCborHex: string;
  readonly spendEnvelopeCborHex: string;
  readonly nextState: State | null;
  readonly nextStateCborHex: string | null;
  readonly nextStateHash: string | null;
};
```

```ts
export type GovernanceCoordinatorConfig = {
  readonly scope: Scope;
  readonly genesis?: string;
  readonly ref: string;
  readonly initialState: State;
  readonly cardanoWitnessVerifier?: CardanoWitnessVerifier;
};
```

```ts
export interface GovernanceTreasuryAdapter {
  loadVaultGovernanceContext(scope: {
    readonly org: string;
    readonly network: string;
    readonly account: string;
  }): Promise<{ readonly ref: string; readonly state: State }>;
  persistProposal(proposal: GovernanceProposal): Promise<void>;
  persistVote(
    scope: { readonly org: string; readonly network: string; readonly account: string },
    digest: string,
    voterKey: string,
    witness: NormalizedVoteWitness,
    nextStatus: ProposalStatus,
  ): Promise<void>;
  persistCancel?(
    scope: { readonly org: string; readonly network: string; readonly account: string },
    digest: string,
    actorKey: string,
  ): Promise<void>;
  persistExecutedState(params: {
    readonly org: string;
    readonly network: string;
    readonly account: string;
    readonly digest: string;
    readonly txHash: string;
    readonly nextState: State | null;
    readonly invalidatedDigests: readonly string[];
  }): Promise<void>;
}
```

```ts
export function deriveCardanoKeyHash(publicKeyHex: string): string ;
```

```ts
export function publicKeyFromPrivateKey(privateKeyHex: string): string ;
```

```ts
export function generateOwnerKeyPair(): {
  readonly privateKeyHex: string;
  readonly publicKeyHex: string;
  readonly keyHash: string;
} ;
```

```ts
export function signProposalDigest(digestHex: string, privateKeyHex: string): Ed25519VoteWitness ;
```

```ts
export async function verifyProposalWitness(
  digestHex: string,
  voterKeyHash: string,
  rawWitness: unknown,
  cardanoWitnessVerifier?: CardanoWitnessVerifier,
): Promise<NormalizedVoteWitness> ;
```

```ts
export function sortUniqueKeys(keys: readonly string[]): string[] ;
```

```ts
export function verifyDistinctSignerQuorum(
  owners: Owners,
  signers: readonly string[],
  label = 'quorum',
): string[] ;
```

```ts
export function deriveNextStateForAction(params: {
  readonly account?: string;
  readonly genesis: string;
  readonly ref: string;
  readonly state: State;
  readonly envelope: GovernanceEnvelope;
  readonly validityLowerMs: string;
  readonly validityUpperMs: string;
  readonly cosigners?: readonly string[];
}): State | null ;
```

```ts
export class GovernanceCoordinator { /* see source for methods */ }
```

```ts
export function createGovernanceCoordinator(config: GovernanceCoordinatorConfig): GovernanceCoordinator ;
```

```ts
export function createM09TreasuryBridge(params: {
  readonly scope: Scope;
  readonly genesis?: string;
  readonly adapter: GovernanceTreasuryAdapter;
  readonly cardanoWitnessVerifier?: CardanoWitnessVerifier;
}) ;
```

```ts
export type LiveM09TreasuryAdapterOptions = {
  readonly db: DbAdapter;
  readonly actorUserId: string;
  readonly engine?: Pick<Engine, 'read' | 'submit' | 'observe'>;
  readonly treasury?: Pick<TreasuryService, 'reconcileTreasury' | 'syncProjectedOperation'>;
  readonly clock?: () => bigint;
  readonly scopePrincipal?: string;
  readonly resolvePoint?: () => { readonly slot: string; readonly block: string };
  readonly reconcileOnExecute?: boolean;
};
```

```ts
export function createLiveM09TreasuryAdapter(options: LiveM09TreasuryAdapterOptions): GovernanceTreasuryAdapter ;
```

```ts
export function createLiveM09GovernanceBridge(
  options: LiveM09TreasuryAdapterOptions & {
    readonly scope: Scope;
    readonly genesis?: string;
    readonly cardanoWitnessVerifier?: CardanoWitnessVerifier;
  },
) ;
```

```ts
export { DEFAULT_RECOVERY_DELAY_MS, assertUuidV4 };
```

## off-chain/governance/recovery.ts

[Source](../../../off-chain/governance/recovery.ts)

```ts
export type RecoveryTimelockEvaluation = {
  readonly status: 'none' | 'pending_waiting' | 'ready';
  readonly startMs: string | null;
  readonly delayMs: string | null;
  readonly readyAtMs: string | null;
  readonly remainingMs: string;
  readonly pendingNewOwners: Owners | null;
  readonly recoveryOwners: Owners | null;
};
```

```ts
export type GovernanceTxPayloadPlan = {
  readonly actionName: Action['name'];
  readonly gatewayRequired: false;
  readonly genesis: string;
  readonly consumedRef: string;
  readonly currentVersion: string;
  readonly currentNonce: string;
  readonly validityLowerMs: string;
  readonly validityUpperMs: string;
  readonly expiryMs: string;
  readonly proposalDigest: string;
  readonly envelope: GovernanceEnvelope;
  readonly spendEnvelope: SpendEnvelope;
  readonly envelopeCborHex: string;
  readonly spendEnvelopeCborHex: string;
  readonly nextState: State | null;
  readonly nextStateCborHex: string | null;
  readonly nextStateHash: string | null;
  readonly readyAtMs: string | null;
  readonly burnMarker: boolean;
};
```

```ts
export type IndependentExitPayout = {
  readonly asset: Asset;
  readonly ownerPrincipalReturned: string;
  readonly accruedFeeSwept: string;
  readonly reserveReturned: string;
  readonly feeDestination: string | null;
};
```

```ts
export type IndependentOwnerExitPlan = GovernanceTxPayloadPlan & {
  readonly firstSortedOwnerKey: string;
  readonly payouts: readonly IndependentExitPayout[];
};
```

```ts
export function evaluateRecoveryTimelock(rawState: State, nowMsInput: string): RecoveryTimelockEvaluation ;
```

```ts
export function buildRecoveryStartPlan(input: {
  readonly genesis: string;
  readonly ref: string;
  readonly state: State;
  readonly newOwners: Owners;
  readonly recoverySigners: readonly string[];
  readonly incomingSigners: readonly string[];
  readonly validityLowerMs: string;
  readonly validityUpperMs: string;
  readonly expiryMs: string;
}): GovernanceTxPayloadPlan ;
```

```ts
export function buildRecoveryCancelPlan(input: {
  readonly genesis: string;
  readonly ref: string;
  readonly state: State;
  readonly ownerSigners: readonly string[];
  readonly validityLowerMs: string;
  readonly validityUpperMs: string;
  readonly expiryMs: string;
}): GovernanceTxPayloadPlan ;
```

```ts
export function buildRecoveryFinishPlan(input: {
  readonly genesis: string;
  readonly ref: string;
  readonly state: State;
  readonly recoverySigners: readonly string[];
  readonly incomingSigners: readonly string[];
  readonly validityLowerMs: string;
  readonly validityUpperMs: string;
  readonly expiryMs: string;
}): GovernanceTxPayloadPlan ;
```

```ts
export function buildOwnerRotatePlan(input: {
  readonly genesis: string;
  readonly ref: string;
  readonly state: State;
  readonly nextOwners: Owners;
  readonly nextRecovery: Recovery | null;
  readonly currentOwnerSigners: readonly string[];
  readonly incomingOwnerSigners: readonly string[];
  readonly existingRecoverySigners?: readonly string[];
  readonly validityLowerMs: string;
  readonly validityUpperMs: string;
  readonly expiryMs: string;
}): GovernanceTxPayloadPlan ;
```

```ts
export function buildIndependentOwnerExitPlan(input: {
  readonly genesis: string;
  readonly ref: string;
  readonly state: State;
  readonly mode: 'withdraw' | 'close' | 'cancel';
  readonly ownerSigners: readonly string[];
  readonly validityLowerMs: string;
  readonly validityUpperMs: string;
  readonly expiryMs: string;
  readonly withdrawAsset?: Asset;
  readonly withdrawAmount?: string;
  readonly feeDestinationOverride?: string;
}): IndependentOwnerExitPlan ;
```

```ts
export { DEFAULT_RECOVERY_DELAY_MS };
```

## off-chain/web/src/v2/owner-tx.ts

[Source](../../../off-chain/web/src/v2/owner-tx.ts)

```ts
export const OWNER_ACTION_NAMES = [
  'Create',
  'Fund',
  'Configure',
  'Withdraw',
  'Close',
  'Start',
  'Cancel',
  'Finish',
] as const;
```

```ts
export type OwnerActionName = (typeof OWNER_ACTION_NAMES)[number];
```

```ts
export type VaultManifestFields = {
  readonly seedRef: string;
  readonly genesis32: string;
  readonly initialOwnersHash32: string;
  readonly referenceScriptRef?: string | null;
};
```

```ts
export type BuildOwnerUnsignedTxInput = {
  readonly scope: Scope;
  readonly read: Read | null;
  readonly action: Action;
  readonly reserveIncrease?: string;
  readonly feeUtxos?: readonly ProviderUtxo[];
  readonly feeUtxosHex?: readonly string[];
  readonly collateralUtxo?: ProviderUtxo;
  readonly collateralUtxoHex?: string;
  readonly changeAddress: string;
  readonly signerKeyHashes: readonly string[];
  readonly role: 'owner' | 'recovery';
  readonly seedUtxo?: ProviderUtxo;
  readonly seedUtxoHex?: string;
  readonly initialState?: State;
  readonly allocateDatumInlineHex?: string;
  readonly referenceScriptUtxo?: ProviderUtxo;
  readonly referenceScriptRef?: string;
  readonly manifest?: VaultManifestFields;
  readonly nowMs?: string;
  readonly maxNetworkFee?: string;
  readonly maxCollateral?: string;
  readonly maxAttachment?: string;
};
```

```ts
export type PublishOwnerCoreScriptInput = {
  readonly scope: Scope;
  readonly seedUtxo?: ProviderUtxo;
  readonly seedUtxoHex?: string;
  readonly owners?: State['owners'];
  readonly initialOwnersHash32?: string;
  readonly feeUtxos?: readonly ProviderUtxo[];
  readonly feeUtxosHex?: readonly string[];
  readonly collateralUtxo?: ProviderUtxo;
  readonly collateralUtxoHex?: string;
  readonly changeAddress: string;
  readonly signerKeyHashes?: readonly string[];
};
```

```ts
export type PublishOwnerCoreScriptResult = {
  readonly draft: Draft;
  readonly unsignedTxHex: string;
  readonly txHash: string;
  readonly fee: string;
  readonly scriptHash: string;
  readonly scriptAddress: string;
  readonly genesis32: string;
  readonly seedRef: string;
  readonly initialOwnersHash32: string;
  readonly referenceOutputIndex: 0;
  readonly proposedReferenceScriptRef: string;
};
```

```ts
export type ReadOwnerVaultInput = {
  readonly scope: Scope;
  readonly manifest?: VaultManifestFields;
};
```

```ts
export type OwnerTxEngineRuntimeOptions = {
  readonly network: 'preprod' | 'devnet';
  readonly genesisHash?: string;
  readonly genesisDigest?: string;
  readonly genesis?: GenesisParameters;
  readonly era?: EraParameters;
  readonly provider?: ProviderAdapter;
  readonly scripts?: LiveVaultScriptRegistry;
  readonly evaluator?: SettlementEngineConfig['evaluator'];
  readonly referenceScriptUtxo?: ProviderUtxo;
  readonly guardRef?: string;
  readonly requireGuardRef?: boolean;
  readonly resolveVaultManifest?: (params: {
    readonly scope: Scope;
    readonly genesisHash: string;
    readonly authorizationHeader?: string;
  }) => Promise<VaultManifestFields | null> | VaultManifestFields | null;
  readonly clock?: () => bigint;
};
```

```ts
export type AssembleOwnerSignedTxInput = {
  readonly draft: Draft;
  readonly witness: Witness;
  readonly network?: 'preprod' | 'devnet';
};
```

```ts
export function decodeCip30UtxoHex(rawHex: unknown): ProviderUtxo ;
```

```ts
export async function publishOwnerCoreScriptV2(
  rawInput: unknown,
  runtime: OwnerTxEngineRuntimeOptions = { network: 'preprod' },
): Promise<PublishOwnerCoreScriptResult> ;
```

```ts
export async function readOwnerVaultV2(
  rawInput: unknown,
  runtime: OwnerTxEngineRuntimeOptions = { network: 'preprod' },
  context?: { readonly authorizationHeader?: string },
): Promise<{
  readonly found: boolean;
  readonly read: Read | null;
  readonly descriptor?: Omit<VaultScriptDescriptor, 'code' | 'settingsGuard'>;
}> ;
```

```ts
export async function buildOwnerUnsignedTxV2(
  rawInput: unknown,
  runtime: OwnerTxEngineRuntimeOptions = { network: 'preprod' },
  context?: { readonly authorizationHeader?: string },
): Promise<BuiltSettlementResult> ;
```

```ts
export async function assembleOwnerSignedTxV2(
  rawInput: unknown,
  runtime: OwnerTxEngineRuntimeOptions = { network: 'preprod' },
): Promise<{ readonly signedTxCborHex: string; readonly txHash: string }> ;
```

## off-chain/web/src/v2/recovery.ts

[Source](../../../off-chain/web/src/v2/recovery.ts)

```ts
export type RecoveryMode = 'withdraw' | 'close' | 'recovery_start' | 'recovery_finish';
```

```ts
export type DeploymentManifestV2 = {
  readonly sha: string;
  readonly genesis: string;
  readonly toolchain: string;
  readonly lockDigest: string;
  readonly imageDigests: readonly string[];
  readonly blueprintDigest: string;
  readonly scriptHashes: readonly string[];
  readonly addresses: readonly string[];
  readonly policyIds: readonly string[];
  readonly providerProfiles: readonly string[];
  readonly evidenceRoot: string;
};
```

```ts
export type AccountManifestV2 = {
  readonly version: string;
  readonly network: string;
  readonly group: 'dedicated' | 'shared' | 'treasury';
  readonly seed: string;
  readonly marker: '575032';
  readonly address: string;
  readonly creationTx: string;
  readonly ownerSetHash: string;
  readonly artifactDigest: string;
  readonly point: Point;
};
```

```ts
export type RecoveryPayoutBreakdown = {
  readonly asset: { readonly policy: string; readonly name: string };
  readonly ownerPrincipalReturned: string;
  readonly accruedFeeSwept: string;
  readonly reserveReturned: string;
  readonly feeDestination: string | null;
};
```

```ts
export type RecoveryTimelockStatus = {
  readonly status: 'none' | 'pending_waiting' | 'ready';
  readonly startMs: string | null;
  readonly delayMs: string | null;
  readonly readyAtMs: string | null;
  readonly remainingMs: string;
  readonly pendingNewOwners: State['owners'] | null;
  readonly recoveryOwners: State['recovery'] extends infer R
    ? R extends { readonly owners: infer O }
      ? O | null
      : null
    : null;
};
```

```ts
export type WebRecoveryPlanInput = {
  readonly deploymentManifest: unknown;
  readonly accountManifest: unknown;
  readonly read: Read;
  readonly signerKeyHash: string;
  readonly ownerDestinationAddress: string;
  readonly mode: RecoveryMode;
  readonly nowMs: string;
  readonly withdrawAsset?: { readonly policy: string; readonly name: string };
  readonly withdrawAmount?: string;
  readonly newOwners?: State['owners'];
};
```

```ts
export type WebRecoveryPlan = {
  readonly requiresGateway: false;
  readonly gatewayRequired: false;
  readonly observerMode: 'read-only';
  readonly signingMode: 'owner-wallet-or-cli-offline';
  readonly mode: RecoveryMode;
  readonly networkGenesis: string;
  readonly accountAddress: string;
  readonly consumedRef: string;
  readonly canonicalEnvelopeJson: string;
  readonly envelope: ReturnType<typeof c.envelope>;
  readonly payouts: readonly RecoveryPayoutBreakdown[];
  readonly burnMarker: boolean;
  readonly firstSortedOwnerKey: string;
  readonly verificationSteps: readonly string[];
  readonly recoveryCliInputJson: string;
};
```

```ts
export class WebRecoveryError { /* see source for methods */ }
```

```ts
export function verifyDeploymentManifestV2(raw: unknown): DeploymentManifestV2 ;
```

```ts
export function verifyAccountManifestV2(
  rawAccount: unknown,
  rawDeployment: unknown,
): { readonly account: AccountManifestV2; readonly deployment: DeploymentManifestV2 } ;
```

```ts
export function evaluateRecoveryTimelockV2(state: State, nowMsInput: string): RecoveryTimelockStatus ;
```

```ts
export function buildWebRecoveryPlan(input: WebRecoveryPlanInput): WebRecoveryPlan ;
```

```ts
export async function fetchIndependentReadOnlyState(
  observerBaseUrl: string,
  scopeVal: Pick<Scope, 'network' | 'org' | 'account'>,
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<{ readonly read: Read; readonly observerMode: 'read-only' }> ;
```

```ts
export type DirectRecoveryDraft = {
  readonly unsignedTxCborHex: string;
  readonly expectedTxHash: string;
};
```

```ts
export type ExecuteGatewayOffRecoveryInput = {
  readonly wallet: ConnectedCip30Wallet;
  readonly deploymentManifest: unknown;
  readonly accountManifest: unknown;
  readonly read: Read;
  readonly mode: RecoveryMode;
  readonly nowMs: string;
  readonly ownerDestinationAddress: string;
  readonly withdrawAsset?: { readonly policy: string; readonly name: string };
  readonly withdrawAmount?: string;
  readonly newOwners?: State['owners'];
  readonly buildUnsignedTx: (plan: WebRecoveryPlan) => Promise<DirectRecoveryDraft>;
  readonly assembleSignedTx: (draft: DirectRecoveryDraft, witnessSetHex: string) => Promise<string>;
  readonly directNodeSubmit?: (signedTxCborHex: string) => Promise<string>;
};
```

```ts
export type ExecuteGatewayOffRecoveryResult = {
  readonly plan: WebRecoveryPlan;
  readonly txHash: string;
  readonly submittedVia: 'cip30-wallet' | 'independent-node';
  readonly gatewayRequired: false;
};
```

```ts
export async function executeGatewayOffRecovery(
  input: ExecuteGatewayOffRecoveryInput,
): Promise<ExecuteGatewayOffRecoveryResult> ;
```

## off-chain/commerce/src/v2/owner-auth.ts

[Source](../../../off-chain/commerce/src/v2/owner-auth.ts)

```ts
export const OWNER_CHALLENGE_TTL_MS = 300_000n;
```

```ts
export const MERCHANT_RECEIPT_DOMAIN = 'warppact-merchant-receipt-v2';
```

```ts
export type OwnerChallengePayload = {
  readonly domain: 'warppact-owner-receipt-v2';
  readonly origin: string;
  readonly network: string;
  readonly org: string;
  readonly account: string;
  readonly ownerKeyHash: string;
  readonly nonce: string;
  readonly issuedAtMs: string;
  readonly expiresAtMs: string;
};
```

```ts
export type OwnerChallengeProof =
  | {
      readonly scheme: 'ed25519';
      readonly nonce: string;
      readonly publicKeyHex: string;
      readonly signatureHex: string;
    }
  | {
      readonly scheme: 'cip30-cose';
      readonly nonce: string;
      readonly coseKeyHex: string;
      readonly coseSign1Hex: string;
    };
```

```ts
export type OwnerCoseVerifier = (
  message: Uint8Array,
  coseKeyHex: string,
  coseSign1Hex: string,
  expectedOwnerKeyHash: string
) => Promise<boolean>;
```

```ts
export type SignedReceiptPayload = {
  readonly domain: 'warppact-merchant-receipt-v2';
  readonly quoteId: string;
  readonly network: string;
  readonly org: string;
  readonly account: string;
  readonly receipt: Receipt;
  readonly confirmed: boolean;
  readonly deliveredHistoryPreserved: boolean;
  readonly issuedAtMs: string;
};
```

```ts
export type SignedReceiptArtifact = {
  readonly keyId: string;
  readonly algorithm: 'Ed25519';
  readonly publicKeyHex: string;
  readonly payload: SignedReceiptPayload;
  readonly payloadHash: string;
  readonly signatureHex: string;
};
```

```ts
export type MerchantReceiptSigner = {
  readonly keyId: string;
  readonly publicKeyHex: string;
  signPayload(payloadBytes: Uint8Array): string;
};
```

```ts
export type OwnerReceiptResponse = {
  readonly receipt: Receipt;
  readonly confirmed: boolean;
  readonly delivery: Receipt['delivery'];
  readonly resourceHash: string | null;
  readonly resource: ResourceBlob | null;
  readonly deliveredHistoryPreserved: boolean;
  readonly signedReceipt?: SignedReceiptArtifact;
};
```

```ts
export function assertNoAgentCredentials(
  headers?: Readonly<Record<string, string | string[] | undefined>>
): void ;
```

```ts
export function buildOwnerChallengeMessage(challenge: OwnerChallengePayload): {
  readonly text: string;
  readonly bytes: Buffer;
  readonly hex: string;
} ;
```

```ts
export function deriveCardanoKeyHash(publicKeyHex: string): string ;
```

```ts
export function signOwnerChallengeEd25519(messageHex: string, privateKey: KeyObject): string ;
```

```ts
export function verifyEd25519OwnerSignature(
  messageBytes: Uint8Array,
  publicKeyHex: string,
  signatureHex: string,
  expectedOwnerKeyHash: string
): boolean ;
```

```ts
export type IssueChallengeOptions = {
  readonly store: MerchantOrderStore;
  readonly origin: string;
  readonly scope: Scope;
  readonly ownerKeyHash: string;
  readonly registeredOwners: readonly string[];
  readonly allowLoopbackHttp?: boolean;
  readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
  readonly clock?: () => bigint;
};
```

```ts
export function issueOwnerReceiptChallenge(options: IssueChallengeOptions): {
  readonly challenge: OwnerChallengePayload;
  readonly messageText: string;
  readonly messageHex: string;
  readonly nonce: string;
  readonly expiresAtMs: string;
} ;
```

```ts
export function createMerchantReceiptSigner(privateKey: KeyObject, publicKeyHex: string): MerchantReceiptSigner ;
```

```ts
export function signMerchantReceipt(input: {
  readonly order: StoredOrder;
  readonly receipt: Receipt;
  readonly issuedAtMs: bigint;
  readonly signer: MerchantReceiptSigner;
}): SignedReceiptArtifact ;
```

```ts
export function verifySignedReceipt(
  rawArtifact: unknown,
  expectedPublicKeyHex?: string
): { readonly valid: boolean; readonly artifact: SignedReceiptArtifact } ;
```

```ts
export type VerifyOwnerReceiptOptions = {
  readonly store: MerchantOrderStore;
  readonly origin: string;
  readonly network: string;
  readonly quoteId: string;
  readonly proof: unknown;
  readonly resolveVaultOwners: (org: string, network: string, account: string) => readonly string[] | Promise<readonly string[]>;
  readonly toReceipt: (order: StoredOrder) => Receipt;
  readonly reconcile?: (quoteId: string) => Promise<StoredOrder>;
  readonly merchantSigner?: MerchantReceiptSigner;
  readonly allowLoopbackHttp?: boolean;
  readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
  readonly clock?: () => bigint;
  readonly verifyCose?: OwnerCoseVerifier;
};
```

```ts
export async function authorizeOwnerReceiptLookup(
  options: VerifyOwnerReceiptOptions
): Promise<OwnerReceiptResponse> ;
```

```ts
export type ListOwnerReceiptsOptions = {
  readonly store: MerchantOrderStore;
  readonly origin: string;
  readonly scope: Scope;
  readonly proof: unknown;
  readonly resolveVaultOwners: (org: string, network: string, account: string) => readonly string[] | Promise<readonly string[]>;
  readonly toReceipt: (order: StoredOrder) => Receipt;
  readonly reconcile?: (quoteId: string) => Promise<StoredOrder>;
  readonly merchantSigner?: MerchantReceiptSigner;
  readonly limit?: number;
  readonly allowLoopbackHttp?: boolean;
  readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
  readonly clock?: () => bigint;
  readonly verifyCose?: OwnerCoseVerifier;
};
```

```ts
export async function authorizeOwnerReceiptList(
  options: ListOwnerReceiptsOptions
): Promise<readonly OwnerReceiptResponse[]> ;
```

## off-chain/commerce/src/v2/http.ts

[Source](../../../off-chain/commerce/src/v2/http.ts)

```ts
export async function requestBounded(
  url: string,
  init: RequestInit = {},
  options?: {
    readonly maxBytes?: number;
    readonly timeoutMs?: number;
    readonly allowLoopbackHttp?: boolean;
  }
): Promise<{ readonly status: number; readonly headers: Headers; readonly body: Buffer }> ;
```

```ts
export function createFacilitatorHttpClient(options: {
  readonly profile: 'x402-hosted' | 'x402-self-hosted';
  readonly endpoint: string;
  readonly expectedX402Network: string;
  readonly fullLedgerValidationHook?: boolean;
  readonly allowLoopbackHttp?: boolean;
  readonly timeoutMs?: number;
}): FacilitatorPort & {
  readonly profile: 'x402-hosted' | 'x402-self-hosted';
  supported(): Promise<FacilitatorSupportAssessment>;
} ;
```

```ts
export function createFacilitatorHttpServer(
  facilitator: SelfHostedFacilitator,
  options?: { readonly allowLoopbackHttp?: boolean }
): Server ;
```

```ts
export type MerchantServerOptions = {
  readonly resourcePath: string;
  readonly resourcePaths?: readonly string[];
  readonly allowedHosts?: readonly string[];
  readonly allowedOwnerOrigins?: readonly string[];
  readonly accessToken?: string;
  readonly defaultScope?: Scope;
  readonly allowLoopbackHttp?: boolean;
};
```

```ts
export function createMerchantHttpServer(
  merchant: CommerceMerchant,
  options: MerchantServerOptions
): Server ;
```

```ts
export type CommerceHttpClientOptions = {
  readonly registry: CodecVectorRegistry;
  readonly genesisHash: string;
  readonly accessToken?: string;
  readonly allowLoopbackHttp?: boolean;
  readonly timeoutMs?: number;
  readonly observe?: ChainObserver;
  readonly clock?: () => bigint;
};
```

```ts
export function createCommerceHttpClient(options: CommerceHttpClientOptions) ;
```
