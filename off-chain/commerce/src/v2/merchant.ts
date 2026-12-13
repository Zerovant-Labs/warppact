import { randomUUID } from 'node:crypto';
import {
  decode,
  encode,
  intent,
  preview,
  receipt,
  type Draft,
  type Engine,
  type Intent,
  type Merchant,
  type Operation,
  type Point,
  type Receipt,
  type Scope,
  type Terms,
  type Witness,
} from '../../../../shared/v2/index.ts';
import {
  assembleSignedTransaction,
  buildPaymentSignaturePayload,
  defaultTransactionInspector,
  MAX_QUOTE_TTL_MS,
  parsePaymentSignature,
  type SelfHostedFacilitator,
  validateRequirements,
  validateTermsExpiry,
  type TransactionInspector,
  type X402PaymentPayload,
  type X402PaymentRequirements,
} from './codec.ts';
import {
  assertAmount,
  assertHex64,
  assertPositiveAmount,
  assertResourceUrl,
  assertScope,
  assertUuid4,
  canonicalJson,
  fail,
  sha256Hex,
} from './errors.ts';
import {
  addressHashHex,
  CodecVectorRegistry,
  decodeCardanoAddress,
  formatX402Asset,
  LOCAL_MIN_CANONICAL_BLOCKS,
  profileToRail,
  requiredCanonicalBlocks,
  type CommerceProfile,
  type V2Asset,
} from './mapping.ts';
import {
  authorizeOwnerReceiptList,
  authorizeOwnerReceiptLookup,
  issueOwnerReceiptChallenge,
  type MerchantReceiptSigner,
  type OwnerCoseVerifier,
  type OwnerReceiptResponse,
} from './owner-auth.ts';
import {
  validateResourceBlob,
  type MerchantOrderStore,
  type QuoteStore,
  type ResourceBlob,
  type StoredOrder,
} from './store.ts';

export type ChainObservedOutput = {
  readonly address: string;
  readonly lovelace: string;
  readonly assets: Readonly<Record<string, string>>;
};

export type ChainObservation = {
  readonly kind:
    | 'unseen'
    | 'inMempool'
    | 'included'
    | 'expiredUnspent'
    | 'conflicting'
    | 'rolledBack'
    | 'unknown';
  readonly point: Point | null;
  readonly depth: string;
  readonly success: boolean | null;
  readonly outputs: readonly ChainObservedOutput[];
};

export type ChainObserver = (txHash: string, inputRef: string) => Promise<ChainObservation>;

export type FacilitatorPort = {
  verify(
    payload: X402PaymentPayload,
    requirements: X402PaymentRequirements
  ): Promise<{ readonly status: 'valid' | 'rejected' | 'unknown'; readonly invalidReason?: string }>;
  settle(
    payload: X402PaymentPayload,
    requirements: X402PaymentRequirements
  ): Promise<{
    readonly status: 'submitted' | 'pending' | 'rejected' | 'unknown';
    readonly txId: string | null;
    readonly reason?: string;
  }>;
};

export type MerchantOrderPort = {
  submitOrder(
    quoteId: string,
    txHash: string,
    signedTxBase64: string
  ): Promise<{
    readonly id: string;
    readonly tx: string;
    readonly status: 'submitted' | 'pending' | 'rejected' | 'unknown';
  }>;
  readOrder?(quoteId: string): Promise<{
    readonly id: string;
    readonly tx: string | null;
    readonly status: string;
  }>;
};

export type DirectSubmissionPort = {
  submitDirect(draft: Draft, witness: Witness, signedTxBase64: string): Promise<string>;
};

export type ResourceCatalogEntry = {
  readonly url: string;
  readonly matchByPath?: boolean;
  readonly payTo: string;
  readonly merchantHash?: string;
  readonly asset: V2Asset;
  readonly amount: string;
  readonly maxTimeoutSeconds?: number;
  readonly l1Confirmations?: number;
  readonly fetchResource: () => Promise<ResourceBlob>;
};

export type CommerceMerchantOptions = {
  readonly profile: CommerceProfile;
  readonly merchantStore: MerchantOrderStore;
  readonly quoteStore?: QuoteStore;
  readonly registry: CodecVectorRegistry;
  readonly observe: ChainObserver;
  readonly catalog?: readonly ResourceCatalogEntry[];
  readonly facilitator?: FacilitatorPort;
  readonly x402Available?: boolean;
  readonly x402Reason?: string | null;
  readonly fullLedgerValidationHook?: boolean;
  readonly merchantOrderPort?: MerchantOrderPort;
  readonly directSubmitter?: DirectSubmissionPort;
  readonly inspectTransaction?: TransactionInspector;
  readonly resolveVaultOwners?: (org: string, network: string, account: string) => readonly string[] | Promise<readonly string[]>;
  readonly verifyCose?: OwnerCoseVerifier;
  readonly merchantSigner?: MerchantReceiptSigner;
  readonly allowLoopbackHttp?: boolean;
  readonly clock?: () => bigint;
};

export type PaymentSignatureSettlementFees = {
  readonly fee?: string;
  readonly networkFee?: string;
  readonly collateralAtRisk?: string;
  readonly expectedResourceUrl?: string;
};

export type CommerceMerchant = Merchant & {
  readonly profile: CommerceProfile;
  readonly x402Available: boolean;
  readonly x402Reason: string | null;
  payFromPaymentSignature(
    quoteId: string,
    paymentSignatureHeaderOrObj: unknown,
    fees?: PaymentSignatureSettlementFees
  ): Promise<{ readonly operation: Operation; readonly order: StoredOrder }>;
  submitMerchantOrder(
    quoteId: string,
    txHash: string,
    signedTxBase64?: string
  ): Promise<{ readonly operation: Operation; readonly order: StoredOrder }>;
  settleDirect(
    s: Scope,
    intentInput: Intent,
    draft: Draft,
    witness: Witness,
    payTo: string
  ): Promise<Operation>;
  reconcile(quoteId: string): Promise<StoredOrder>;
  getOrderStatus(quoteId: string): StoredOrder;
  lookupOrderByOpId(opId: string): StoredOrder;
  getDeliveredResource(quoteId: string): {
    readonly receipt: Receipt;
    readonly resource: ResourceBlob | null;
    readonly confirmed: boolean;
  };
  issueOwnerReceiptChallenge(input: {
    readonly origin: string;
    readonly scope: Scope;
    readonly ownerKeyHash: string;
    readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
  }): ReturnType<typeof issueOwnerReceiptChallenge>;
  issueOwnerReceiptChallengeAsync?(input: {
    readonly origin: string;
    readonly scope: Scope;
    readonly ownerKeyHash: string;
    readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
  }): Promise<ReturnType<typeof issueOwnerReceiptChallenge>>;
  lookupOwnerReceipt(input: {
    readonly origin: string;
    readonly network: string;
    readonly quoteId: string;
    readonly proof: unknown;
    readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
  }): Promise<OwnerReceiptResponse>;
  listOwnerReceipts(input: {
    readonly origin: string;
    readonly scope: Scope;
    readonly proof: unknown;
    readonly limit?: number;
    readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
  }): Promise<readonly OwnerReceiptResponse[]>;
};

function freezeTerms(terms: Terms): Terms {
  const cloned = structuredClone(terms) as {
    quoteId: string;
    resource: string;
    requirements: Record<string, unknown>;
    expiresAtMs: string;
  };
  if (cloned.requirements && typeof cloned.requirements === 'object') {
    const extra = cloned.requirements.extra as Record<string, unknown> | undefined;
    if (extra && typeof extra === 'object') {
      if (extra.confirmationPolicy && typeof extra.confirmationPolicy === 'object') {
        Object.freeze(extra.confirmationPolicy);
      }
      Object.freeze(extra);
    }
    Object.freeze(cloned.requirements);
  }
  return Object.freeze(cloned);
}

function toOperation(order: StoredOrder): Operation {
  return {
    id: order.opId,
    status: order.status,
    tx: order.tx,
    delivery: order.delivery,
    receiptId: order.tx ? order.receiptId : null,
  };
}

function toReceipt(order: StoredOrder): Receipt {
  if (!order.tx) {
    fail('ABSENT', 'No settlement transaction recorded for quote', order.opId);
  }
  const raw: Receipt = {
    id: order.receiptId,
    op: order.opId,
    tx: order.tx,
    point: order.confirmed && order.point ? order.point : null,
    asset: order.asset,
    q: order.q,
    fee: order.fee,
    networkFee: order.networkFee,
    collateralLoss: order.collateralLoss,
    merchant: order.merchantHash,
    resourceHash:
      order.delivery === 'delivered' || order.delivery === 'disputed' ? order.resourceHash : null,
    delivery: order.delivery,
  };
  return decode(receipt, encode(receipt, raw));
}

function matchesPaidOutputs(order: StoredOrder, outputs: readonly ChainObservedOutput[]): boolean {
  const req = order.terms.requirements as unknown as X402PaymentRequirements;
  const matching = outputs.filter((out) => out.address === req.payTo);
  if (matching.length === 0) {
    return false;
  }
  const expected = BigInt(order.q);
  const assetUnit = formatX402Asset(order.asset);
  if (assetUnit === 'lovelace') {
    let totalCoin = 0n;
    for (const out of matching) {
      if (Object.keys(out.assets).length > 0) {
        return false;
      }
      totalCoin += BigInt(assertAmount(out.lovelace, 'observation.output.lovelace'));
    }
    return totalCoin >= expected;
  }
  let totalAsset = 0n;
  for (const out of matching) {
    const keys = Object.keys(out.assets);
    if (keys.length === 0) continue;
    const qty = out.assets[assetUnit];
    if (qty === undefined) continue;
    if (BigInt(assertAmount(out.lovelace, 'observation.output.lovelace')) <= 0n) {
      return false;
    }
    totalAsset += BigInt(assertAmount(qty, 'observation.output.asset'));
  }
  return totalAsset >= expected;
}

export function createCommerceMerchant(options: CommerceMerchantOptions): CommerceMerchant {
  const clock = options.clock ?? (() => BigInt(Date.now()));
  const allowLoopback = options.allowLoopbackHttp === true;
  const rail = profileToRail(options.profile);

  if (options.profile === 'x402-hosted' || options.profile === 'x402-self-hosted') {
    if (!options.facilitator) {
      fail('INVALID', `Profile ${options.profile} requires a facilitator adapter`);
    }
  }
  if (options.profile === 'merchant-operated' && !options.merchantOrderPort) {
    fail('INVALID', 'Profile merchant-operated requires a merchantOrderPort adapter');
  }

  const x402Profile = options.profile === 'x402-hosted' || options.profile === 'x402-self-hosted';
  const x402Available = x402Profile ? (options.x402Available ?? Boolean(options.facilitator)) : false;
  const x402Reason =
    options.x402Reason ??
    (x402Available
      ? null
      : x402Profile
        ? 'x402 facilitator is unavailable or not configured'
        : null);

  const catalogByUrl = new Map<string, ResourceCatalogEntry>();
  const catalogByPath = new Map<string, ResourceCatalogEntry>();
  for (const item of options.catalog ?? []) {
    const normalizedUrl = assertResourceUrl(item.url, allowLoopback);
    const entry = { ...item, url: normalizedUrl };
    catalogByUrl.set(normalizedUrl, entry);
    if (item.matchByPath === true) {
      catalogByPath.set(new URL(normalizedUrl).pathname, entry);
    }
  }

  const inflight = new Map<string, Promise<StoredOrder>>();

  const syncQuoteReceipt = (order: StoredOrder): void => {
    if (!options.quoteStore) return;
    const existingQuote = options.quoteStore.getByVaultQuote(
      order.org,
      order.network,
      order.account,
      order.id
    );
    if (!existingQuote) return;
    const scopeObj: Scope = {
      network: order.network,
      org: order.org,
      account: order.account,
      principal: existingQuote.principal,
    };
    if (existingQuote.op === null) {
      options.quoteStore.attachOperation(scopeObj, order.id, order.opId);
    }
    if (order.tx) {
      options.quoteStore.putReceipt(scopeObj, toReceipt(order), order.id);
    }
  };

  async function reconcile(quoteId: string): Promise<StoredOrder> {
    assertUuid4(quoteId, 'quoteId');
    const order = options.merchantStore.getOrder(quoteId);
    if (!order) {
      fail('ABSENT', 'Unknown merchant order');
    }
    if (!order.tx || !order.inputRef || (order.status === 'rejected' && !order.settlementStarted)) {
      return order;
    }
    const hadConfirmedOrProvisional = order.confirmed || order.firstConfirmedAtMs !== null;

    const req = order.terms.requirements as unknown as X402PaymentRequirements;
    const requiredBlocks =
      order.rail === 'direct'
        ? LOCAL_MIN_CANONICAL_BLOCKS
        : requiredCanonicalBlocks(req.extra.confirmationPolicy.l1Confirmations);

    let obs: ChainObservation;
    try {
      obs = await options.observe(order.tx, order.inputRef);
    } catch {
      const next = options.merchantStore.applyReconciliation({
        id: quoteId,
        status: 'reconciliation-required',
        confirmed: false,
        point: null,
        delivery: order.deliveredOnce ? 'disputed' : order.settlementStarted ? 'waiting' : 'none',
        deliveredNow: false,
        nowMs: clock(),
      });
      syncQuoteReceipt(next);
      return next;
    }

    const depth = BigInt(assertAmount(obs.depth, 'observation.depth'));
    let next: StoredOrder;

    if (obs.kind === 'rolledBack') {
      // Remove confirmation only while preserving delivered bytes and setting delivery to disputed.
      next = options.merchantStore.applyReconciliation({
        id: quoteId,
        status: 'reconciliation-required',
        confirmed: false,
        point: null,
        delivery: order.deliveredOnce ? 'disputed' : order.settlementStarted ? 'waiting' : 'none',
        deliveredNow: false,
        nowMs: clock(),
      });
    } else if (obs.kind === 'included') {
      const outputsMatch = matchesPaidOutputs(order, obs.outputs);
      if (obs.success === true && obs.point !== null && depth >= requiredBlocks && outputsMatch) {
        if (order.rail === 'x402' && !order.verified) {
          next = options.merchantStore.applyReconciliation({
            id: quoteId,
            status: 'reconciliation-required',
            confirmed: false,
            point: null,
            delivery: order.deliveredOnce ? 'disputed' : 'waiting',
            deliveredNow: false,
            nowMs: clock(),
          });
        } else {
          if (order.resource) {
            validateResourceBlob(order.resource, order.resourceHash ?? undefined);
          }
          const deliveryState: Operation['delivery'] = order.resource ? 'delivered' : 'none';
          next = options.merchantStore.applyReconciliation({
            id: quoteId,
            status: 'confirmed',
            confirmed: true,
            point: obs.point,
            delivery: deliveryState,
            deliveredNow: order.resource !== null,
            nowMs: clock(),
          });
        }
      } else if (obs.success === false) {
        if (depth >= LOCAL_MIN_CANONICAL_BLOCKS) {
          next = options.merchantStore.applyReconciliation({
            id: quoteId,
            status: 'failed',
            confirmed: false,
            point: null,
            delivery: order.deliveredOnce ? 'disputed' : 'none',
            deliveredNow: false,
            collateralLoss: order.collateralAtRisk,
            nowMs: clock(),
          });
        } else {
          next = options.merchantStore.applyReconciliation({
            id: quoteId,
            status: 'pending',
            confirmed: false,
            point: null,
            delivery: order.deliveredOnce ? 'disputed' : 'waiting',
            deliveredNow: false,
            nowMs: clock(),
          });
        }
      } else if (obs.success === true && depth >= requiredBlocks && !outputsMatch) {
        next = options.merchantStore.applyReconciliation({
          id: quoteId,
          status: 'failed',
          confirmed: false,
          point: null,
          delivery: order.deliveredOnce ? 'disputed' : 'none',
          deliveredNow: false,
          nowMs: clock(),
        });
      } else {
        next = options.merchantStore.applyReconciliation({
          id: quoteId,
          status: hadConfirmedOrProvisional ? 'reconciliation-required' : 'pending',
          confirmed: false,
          point: null,
          delivery: order.deliveredOnce ? 'disputed' : 'waiting',
          deliveredNow: false,
          nowMs: clock(),
        });
      }
    } else if (obs.kind === 'inMempool') {
      next = options.merchantStore.applyReconciliation({
        id: quoteId,
        status: hadConfirmedOrProvisional ? 'reconciliation-required' : 'pending',
        confirmed: false,
        point: null,
        delivery: order.deliveredOnce ? 'disputed' : 'waiting',
        deliveredNow: false,
        nowMs: clock(),
      });
    } else if (obs.kind === 'conflicting' || obs.kind === 'expiredUnspent') {
      if (order.status === 'rejected' && !hadConfirmedOrProvisional) {
        return order;
      }
      next = options.merchantStore.applyReconciliation({
        id: quoteId,
        status: depth >= LOCAL_MIN_CANONICAL_BLOCKS ? 'failed' : 'reconciliation-required',
        confirmed: false,
        point: null,
        delivery: order.deliveredOnce
          ? 'disputed'
          : depth >= LOCAL_MIN_CANONICAL_BLOCKS
            ? 'none'
            : order.settlementStarted
              ? 'waiting'
              : 'none',
        deliveredNow: false,
        nowMs: clock(),
      });
    } else {
      if (order.status === 'rejected' && !hadConfirmedOrProvisional && obs.kind === 'unseen') {
        return order;
      }
      next = options.merchantStore.applyReconciliation({
        id: quoteId,
        status: 'reconciliation-required',
        confirmed: false,
        point: null,
        delivery: order.deliveredOnce ? 'disputed' : order.settlementStarted ? 'waiting' : 'none',
        deliveredNow: false,
        nowMs: clock(),
      });
    }

    syncQuoteReceipt(next);
    return next;
  }

  async function executeFacilitatorSettlement(
    order: StoredOrder,
    payload: X402PaymentPayload
  ): Promise<StoredOrder> {
    if (options.profile === 'x402-self-hosted' && options.fullLedgerValidationHook !== true) {
      fail('POLICY', 'Self-hosted facilitator requires verified full ledger validation hook', order.opId);
    }
    const facilitator = options.facilitator;
    if (!facilitator) {
      fail('INVALID', 'Facilitator port is not configured', order.opId);
    }
    if (order.settlementStarted) {
      return reconcile(order.id);
    }
    if (order.status === 'rejected' || order.status === 'failed') {
      return order;
    }

    let current = order;
    if (!current.verified) {
      validateTermsExpiry(current.terms, clock());
      let verifyRes: Awaited<ReturnType<FacilitatorPort['verify']>>;
      try {
        verifyRes = await facilitator.verify(
          structuredClone(payload),
          structuredClone(current.terms.requirements as X402PaymentRequirements)
        );
      } catch {
        const next = options.merchantStore.applyReconciliation({
          id: current.id,
          status: 'reconciliation-required',
          confirmed: false,
          point: null,
          delivery: current.deliveredOnce ? 'disputed' : 'none',
          deliveredNow: false,
          nowMs: clock(),
        });
        syncQuoteReceipt(next);
        return next;
      }
      if (verifyRes.status === 'unknown') {
        const next = options.merchantStore.applyReconciliation({
          id: current.id,
          status: 'reconciliation-required',
          confirmed: false,
          point: null,
          delivery: current.deliveredOnce ? 'disputed' : 'none',
          deliveredNow: false,
          nowMs: clock(),
        });
        syncQuoteReceipt(next);
        return next;
      }
      if (verifyRes.status === 'rejected') {
        const next = options.merchantStore.applyReconciliation({
          id: current.id,
          status: 'rejected',
          confirmed: false,
          point: null,
          delivery: current.deliveredOnce ? 'disputed' : 'none',
          deliveredNow: false,
          nowMs: clock(),
        });
        syncQuoteReceipt(next);
        return next;
      }
      current = options.merchantStore.markVerified(current.id, clock());
    }

    try {
      validateTermsExpiry(current.terms, clock());
    } catch {
      const next = options.merchantStore.applyReconciliation({
        id: current.id,
        status: 'rejected',
        confirmed: false,
        point: null,
        delivery: current.deliveredOnce ? 'disputed' : 'none',
        deliveredNow: false,
        nowMs: clock(),
      });
      syncQuoteReceipt(next);
      return next;
    }

    current = options.merchantStore.startSettlement(current.id, clock());

    try {
      const settled = await facilitator.settle(
        structuredClone(payload),
        structuredClone(current.terms.requirements as X402PaymentRequirements)
      );
      if (settled.txId !== null && settled.txId !== current.tx) {
        const next = options.merchantStore.applyReconciliation({
          id: current.id,
          status: 'reconciliation-required',
          confirmed: false,
          point: null,
          delivery: current.deliveredOnce ? 'disputed' : 'waiting',
          deliveredNow: false,
          nowMs: clock(),
        });
        syncQuoteReceipt(next);
        return next;
      }
      if (settled.status === 'rejected') {
        const next = options.merchantStore.applyReconciliation({
          id: current.id,
          status: 'rejected',
          confirmed: false,
          point: null,
          delivery: current.deliveredOnce ? 'disputed' : 'none',
          deliveredNow: false,
          nowMs: clock(),
        });
        syncQuoteReceipt(next);
        return next;
      }
      if (settled.status === 'unknown') {
        const next = options.merchantStore.applyReconciliation({
          id: current.id,
          status: 'reconciliation-required',
          confirmed: false,
          point: null,
          delivery: current.deliveredOnce ? 'disputed' : 'waiting',
          deliveredNow: false,
          nowMs: clock(),
        });
        syncQuoteReceipt(next);
        return next;
      }
    } catch {
      const next = options.merchantStore.applyReconciliation({
        id: current.id,
        status: 'reconciliation-required',
        confirmed: false,
        point: null,
        delivery: current.deliveredOnce ? 'disputed' : 'waiting',
        deliveredNow: false,
        nowMs: clock(),
      });
      syncQuoteReceipt(next);
      return next;
    }

    return reconcile(current.id);
  }

  async function executeMerchantOperatedSettlement(
    order: StoredOrder,
    signedTxBase64: string
  ): Promise<StoredOrder> {
    const port = options.merchantOrderPort;
    if (!port) {
      fail('INVALID', 'Merchant-operated order port is not configured', order.opId);
    }
    if (order.settlementStarted) {
      return reconcile(order.id);
    }
    if (order.status === 'rejected' || order.status === 'failed') {
      return order;
    }
    validateTermsExpiry(order.terms, clock());
    const started = options.merchantStore.startSettlement(order.id, clock());
    try {
      const res = await port.submitOrder(started.id, started.tx!, signedTxBase64);
      if (res.id !== started.id || res.tx !== started.tx) {
        const next = options.merchantStore.applyReconciliation({
          id: started.id,
          status: 'reconciliation-required',
          confirmed: false,
          point: null,
          delivery: started.deliveredOnce ? 'disputed' : 'waiting',
          deliveredNow: false,
          nowMs: clock(),
        });
        syncQuoteReceipt(next);
        return next;
      }
      if (res.status === 'rejected') {
        const next = options.merchantStore.applyReconciliation({
          id: started.id,
          status: 'rejected',
          confirmed: false,
          point: null,
          delivery: started.deliveredOnce ? 'disputed' : 'none',
          deliveredNow: false,
          nowMs: clock(),
        });
        syncQuoteReceipt(next);
        return next;
      }
      if (port.readOrder) {
        const readback = await port.readOrder(started.id);
        if (readback.id !== started.id || (readback.tx !== null && readback.tx !== started.tx)) {
          const next = options.merchantStore.applyReconciliation({
            id: started.id,
            status: 'reconciliation-required',
            confirmed: false,
            point: null,
            delivery: started.deliveredOnce ? 'disputed' : 'waiting',
            deliveredNow: false,
            nowMs: clock(),
          });
          syncQuoteReceipt(next);
          return next;
        }
      }
    } catch {
      const next = options.merchantStore.applyReconciliation({
        id: started.id,
        status: 'reconciliation-required',
        confirmed: false,
        point: null,
        delivery: started.deliveredOnce ? 'disputed' : 'waiting',
        deliveredNow: false,
        nowMs: clock(),
      });
      syncQuoteReceipt(next);
      return next;
    }
    return reconcile(started.id);
  }

  function runSingleFlight(quoteId: string, work: () => Promise<StoredOrder>): Promise<StoredOrder> {
    const active = inflight.get(quoteId);
    if (active) return active;
    const p = work().finally(() => inflight.delete(quoteId));
    inflight.set(quoteId, p);
    return p;
  }

  return {
    profile: options.profile,
    x402Available,
    x402Reason,

    async quote(s, resource, key) {
      if (options.profile === 'direct') {
        fail('POLICY', 'Direct profile does not issue payment challenges or quotes');
      }
      if (x402Profile && !x402Available) {
        fail('UNKNOWN', x402Reason ?? 'x402 facilitator is unavailable or not configured');
      }
      const checkedScope = assertScope(s);
      const intentKey = assertUuid4(key, 'key');
      const normalizedUrl = assertResourceUrl(resource, allowLoopback);
      const entry = catalogByUrl.get(normalizedUrl) ?? catalogByPath.get(new URL(normalizedUrl).pathname);
      if (!entry) {
        fail('ABSENT', 'Unregistered commerce resource');
      }

      const existing = options.merchantStore.getOrderByIntent(checkedScope, intentKey);
      if (existing) {
        if (existing.url !== normalizedUrl || existing.profile !== options.profile) {
          fail('CONFLICT', 'Intent key already bound to another resource or profile');
        }
        return freezeTerms(existing.terms);
      }

      const netVec = options.registry.resolveNetwork(checkedScope.network);
      const x402Asset = options.registry.encodeAsset(entry.asset);
      decodeCardanoAddress(entry.payTo, netVec.addressPrefix);
      const q = assertPositiveAmount(entry.amount, 'catalog.amount');
      const maxTimeoutSeconds = entry.maxTimeoutSeconds ?? 120;
      if (!Number.isSafeInteger(maxTimeoutSeconds) || maxTimeoutSeconds < 1 || maxTimeoutSeconds > 120) {
        fail('INVALID', 'maxTimeoutSeconds must be 1..120');
      }
      const l1Confirmations = entry.l1Confirmations ?? 1;
      requiredCanonicalBlocks(l1Confirmations);

      const fetchedBlob = await entry.fetchResource();
      const { blob, hash: resourceHash } = validateResourceBlob(fetchedBlob);

      const nowMs = clock();
      const ttlMs = BigInt(maxTimeoutSeconds) * 1000n;
      const boundedTtl = ttlMs <= MAX_QUOTE_TTL_MS ? ttlMs : MAX_QUOTE_TTL_MS;
      const expiresAtMs = String(nowMs + boundedTtl);
      const quoteId = randomUUID();
      const opId = randomUUID();
      const receiptId = randomUUID();
      const merchantHash = entry.merchantHash
        ? assertHex64(entry.merchantHash, 'merchantHash')
        : addressHashHex(entry.payTo, netVec.addressPrefix);

      const requirements: X402PaymentRequirements = {
        scheme: 'exact',
        network: netVec.x402Network,
        asset: x402Asset,
        amount: q,
        payTo: entry.payTo,
        maxTimeoutSeconds,
        extra: {
          assetTransferMethod: 'default',
          confirmationPolicy: { l1Confirmations },
        },
      };

      const terms: Terms = freezeTerms({
        quoteId,
        resource: normalizedUrl,
        requirements: requirements as unknown as Readonly<Record<string, unknown>>,
        expiresAtMs,
      });

      const digest = sha256Hex(
        canonicalJson({
          method: 'GET',
          url: normalizedUrl,
          resourceHash,
          requirements,
          expiresAtMs,
        })
      );

      if (options.quoteStore) {
        options.quoteStore.issue({
          scope: checkedScope,
          intentKey,
          rail,
          method: 'GET',
          url: normalizedUrl,
          digest,
          terms,
          op: opId,
          createdAtMs: nowMs,
        });
      }

      const stored = options.merchantStore.issueOrder({
        scope: checkedScope,
        id: quoteId,
        intent: intentKey,
        digest,
        rail,
        profile: options.profile,
        method: 'GET',
        url: normalizedUrl,
        terms,
        opId,
        receiptId,
        merchantHash,
        asset: entry.asset,
        q,
        resource: blob,
        nowMs,
      });

      return freezeTerms(stored.terms);
    },

    async settle(id, draft, witness) {
      if (options.profile === 'direct') {
        fail('POLICY', 'Direct profile does not settle quote challenges; use settleDirect');
      }
      const quoteId = assertUuid4(id, 'quoteId');
      let checkedPreview: Draft['preview'];
      try {
        checkedPreview = preview(draft.preview);
      } catch {
        fail('INVALID', 'Invalid draft preview');
      }

      const order = options.merchantStore.getOrder(quoteId);
      if (!order) {
        fail('ABSENT', 'Unknown quote for settlement');
      }
      if (order.profile !== options.profile) {
        fail('POLICY', `Order profile ${order.profile} cannot settle on ${options.profile}`);
      }
      if (checkedPreview.q !== order.q) {
        fail('POLICY', 'Draft preview amount disagrees with durable quote terms', order.opId);
      }

      const assembled = assembleSignedTransaction(draft, witness);
      if (
        order.confirmed &&
        order.delivery === 'delivered' &&
        order.tx === assembled.txHash
      ) {
        return toOperation(order);
      }
      if (order.tx === null) {
        validateTermsExpiry(order.terms, clock());
      }

      const payload = await buildPaymentSignaturePayload(
        order.terms,
        assembled.signedTxBase64,
        checkedPreview.ref,
        order.tx === null ? clock() : BigInt(order.terms.expiresAtMs) - 1n,
        options.registry,
        order.network
      );

      await parsePaymentSignature(payload, {
        expectedTerms: order.terms,
        registry: options.registry,
        genesisHash: order.network,
        expectedResourceUrl: order.url,
        allowLoopbackHttp: allowLoopback,
        inspectTransaction: options.inspectTransaction,
        expectedTxHash: assembled.txHash,
      });

      const proofHash = sha256Hex(canonicalJson(payload));
      const claimed = options.merchantStore.claimTransaction({
        id: quoteId,
        tx: assembled.txHash,
        inputRef: checkedPreview.ref,
        bodyHash: draft.bodyHash,
        proofHash,
        fee: checkedPreview.fee,
        networkFee: checkedPreview.networkFee,
        collateralAtRisk: checkedPreview.collateral,
        collateralLoss: '0',
        nowMs: clock(),
      });
      syncQuoteReceipt(claimed);

      const finalOrder = await runSingleFlight(quoteId, async () => {
        if (options.profile === 'merchant-operated') {
          return executeMerchantOperatedSettlement(claimed, assembled.signedTxBase64);
        }
        return executeFacilitatorSettlement(claimed, payload);
      });
      return toOperation(finalOrder);
    },

    async lookup(id) {
      const quoteId = assertUuid4(id, 'quoteId');
      const existing = options.merchantStore.getOrder(quoteId);
      if (!existing) {
        fail('ABSENT', 'Unknown quote');
      }
      if (!existing.tx) {
        fail('ABSENT', 'No settlement transaction recorded for quote', existing.opId);
      }
      const latest = await reconcile(quoteId);
      return toReceipt(latest);
    },

    async payFromPaymentSignature(quoteId, paymentSignatureHeaderOrObj, fees) {
      if (options.profile !== 'x402-hosted' && options.profile !== 'x402-self-hosted') {
        fail('POLICY', 'PAYMENT-SIGNATURE is only valid on x402 profiles');
      }
      const id = assertUuid4(quoteId, 'quoteId');
      const order = options.merchantStore.getOrder(id);
      if (!order) {
        fail('ABSENT', 'Unknown quote for payment');
      }
      if (order.profile !== options.profile) {
        fail('POLICY', 'Order profile mismatch');
      }
      if (fees?.expectedResourceUrl !== undefined && order.url !== fees.expectedResourceUrl) {
        fail('POLICY', 'Quote resource URL does not match requested resource', order.opId);
      }
      if (order.confirmed && order.delivery === 'delivered') {
        return { operation: toOperation(order), order };
      }

      const { payload, inspection } = await parsePaymentSignature(paymentSignatureHeaderOrObj, {
        expectedTerms: order.terms,
        registry: options.registry,
        genesisHash: order.network,
        expectedResourceUrl: fees?.expectedResourceUrl ?? order.url,
        allowLoopbackHttp: allowLoopback,
        inspectTransaction: options.inspectTransaction ?? defaultTransactionInspector,
      });

      const txHash = inspection
        ? inspection.txHash
        : fail('INVALID', 'Transaction inspection required to bind txHash', order.opId);
      if (order.tx === null) {
        validateTermsExpiry(order.terms, clock());
      }
      const txBytes = Buffer.from(payload.payload.transaction, 'base64');
      const proofHash = sha256Hex(canonicalJson(payload));

      const claimed = options.merchantStore.claimTransaction({
        id,
        tx: txHash,
        inputRef: payload.payload.nonce,
        bodyHash: sha256Hex(txBytes),
        proofHash,
        fee: assertAmount(fees?.fee ?? '0', 'fee'),
        networkFee: assertAmount(fees?.networkFee ?? '0', 'networkFee'),
        collateralAtRisk: assertAmount(fees?.collateralAtRisk ?? '0', 'collateralAtRisk'),
        collateralLoss: '0',
        nowMs: clock(),
      });
      syncQuoteReceipt(claimed);

      const finalOrder = await runSingleFlight(id, () =>
        executeFacilitatorSettlement(claimed, payload)
      );
      return { operation: toOperation(finalOrder), order: finalOrder };
    },

    async submitMerchantOrder(quoteId, txHash, signedTxBase64) {
      if (options.profile !== 'merchant-operated') {
        fail('POLICY', 'Direct /merchant/orders endpoint is only valid on merchant-operated profile');
      }
      const id = assertUuid4(quoteId, 'quoteId');
      const tx = assertHex64(txHash, 'tx');
      const order = options.merchantStore.getOrder(id);
      if (!order) {
        fail('ABSENT', 'Unknown merchant order');
      }
      if (order.profile !== 'merchant-operated') {
        fail('POLICY', 'Order does not belong to merchant-operated profile');
      }
      if (order.confirmed && order.delivery === 'delivered' && order.tx === tx) {
        return { operation: toOperation(order), order };
      }
      if (order.tx === null) {
        validateTermsExpiry(order.terms, clock());
      }
      let inspectedTx = tx;
      let inputRef = order.inputRef ?? `${tx}#0`;
      if (signedTxBase64 !== undefined) {
        const inspect =
          options.inspectTransaction ??
          (async (b64: string, h: string) => {
            const { defaultTransactionInspector } = await import('./codec.ts');
            return defaultTransactionInspector(b64, h);
          });
        const decoded = await inspect(signedTxBase64, tx);
        if (!decoded.isValid || !decoded.signaturesValid) {
          fail('POLICY', 'Merchant order transaction failed validity or signature check', order.opId);
        }
        inspectedTx = decoded.txHash;
        if (decoded.inputs.length > 0) {
          inputRef = decoded.inputs[0];
        }
      }

      const proofHash = sha256Hex(canonicalJson({ id, tx: inspectedTx, profile: 'merchant-operated' }));
      const claimed = options.merchantStore.claimTransaction({
        id,
        tx: inspectedTx,
        inputRef,
        bodyHash: inspectedTx,
        proofHash,
        fee: '0',
        networkFee: '0',
        collateralAtRisk: '0',
        collateralLoss: '0',
        nowMs: clock(),
      });
      syncQuoteReceipt(claimed);
      const finalOrder = await runSingleFlight(id, () =>
        executeMerchantOperatedSettlement(claimed, signedTxBase64 ?? '')
      );
      return { operation: toOperation(finalOrder), order: finalOrder };
    },

    async settleDirect(s, intentInput, draft, witness, payTo) {
      if (options.profile !== 'direct') {
        fail('POLICY', 'settleDirect is only valid on direct profile');
      }
      const checkedScope = assertScope(s);
      let checkedIntent: Intent;
      try {
        checkedIntent = intent(intentInput);
      } catch {
        fail('INVALID', 'Invalid direct V2 Intent');
      }
      if (checkedIntent.rail !== 'direct') {
        fail('POLICY', 'Direct settlement requires rail=direct without quoteId or resource');
      }
      let checkedPreview: Draft['preview'];
      try {
        checkedPreview = preview(draft.preview);
      } catch {
        fail('INVALID', 'Invalid draft preview');
      }
      if (checkedPreview.q !== checkedIntent.q) {
        fail('POLICY', 'Draft preview amount differs from direct intent');
      }

      const netVec = options.registry.resolveNetwork(checkedScope.network);
      options.registry.encodeAsset(checkedIntent.asset);
      decodeCardanoAddress(payTo, netVec.addressPrefix);
      const assembled = assembleSignedTransaction(draft, witness);
      const inspect = options.inspectTransaction ?? defaultTransactionInspector;
      const inspected = await inspect(assembled.signedTxBase64, assembled.txHash);
      if (!inspected.isValid || !inspected.signaturesValid) {
        fail('POLICY', 'Direct transaction failed signature or validity inspection');
      }
      if (inspected.inputs.length === 0 || !inspected.inputs.includes(checkedPreview.ref)) {
        fail('POLICY', 'Direct transaction does not consume preview ref');
      }
      if (inspected.networkId !== undefined && inspected.networkId !== netVec.cardanoNetworkId) {
        fail('POLICY', 'Direct transaction networkId disagrees with approved network vector');
      }
      if (inspected.outputs) {
        const unit = formatX402Asset(checkedIntent.asset);
        const expectedQty = BigInt(checkedIntent.q);
        const matching = inspected.outputs.filter((out) => out.address === payTo);
        const paid = matching.reduce((acc, out) => {
          if (unit === 'lovelace') {
            return acc + out.coin;
          }
          if ((out.assets[unit] ?? 0n) > 0n && out.coin <= 0n) {
            fail('POLICY', 'Direct asset output to merchant must carry non-zero min-ADA');
          }
          return acc + (out.assets[unit] ?? 0n);
        }, 0n);
        if (paid < expectedQty) {
          fail('POLICY', 'Direct transaction outputs do not satisfy required payment amount');
        }
      }

      const existing = options.merchantStore.getOrderByIntent(checkedScope, checkedIntent.key);
      if (existing && existing.confirmed && existing.tx === assembled.txHash) {
        return toOperation(existing);
      }

      const nowMs = clock();
      const orderId = existing?.id ?? randomUUID();
      const opId = existing?.opId ?? randomUUID();
      const receiptId = existing?.receiptId ?? randomUUID();
      const directTerms: Terms = freezeTerms({
        quoteId: orderId,
        resource: 'https://direct.local/none',
        requirements: {
          scheme: 'exact',
          network: netVec.x402Network,
          asset: formatX402Asset(checkedIntent.asset),
          amount: checkedIntent.q,
          payTo,
          maxTimeoutSeconds: 120,
          extra: {
            assetTransferMethod: 'default',
            confirmationPolicy: { l1Confirmations: 2 },
          },
        },
        expiresAtMs: String(nowMs + MAX_QUOTE_TTL_MS),
      });

      const order =
        existing ??
        options.merchantStore.issueOrder({
          scope: checkedScope,
          id: orderId,
          intent: checkedIntent.key,
          digest: sha256Hex(canonicalJson(checkedIntent)),
          rail: 'direct',
          profile: 'direct',
          method: 'DIRECT',
          url: 'https://direct.local/none',
          terms: directTerms,
          opId,
          receiptId,
          merchantHash: checkedIntent.merchant,
          asset: checkedIntent.asset,
          q: checkedIntent.q,
          resource: null,
          nowMs,
        });

      const proofHash = sha256Hex(canonicalJson({ direct: order.id, tx: assembled.txHash }));
      const claimed = options.merchantStore.claimTransaction({
        id: order.id,
        tx: assembled.txHash,
        inputRef: checkedPreview.ref,
        bodyHash: draft.bodyHash,
        proofHash,
        fee: checkedPreview.fee,
        networkFee: checkedPreview.networkFee,
        collateralAtRisk: checkedPreview.collateral,
        collateralLoss: '0',
        nowMs,
      });

      const finalOrder = await runSingleFlight(order.id, async () => {
        if (claimed.settlementStarted) {
          return reconcile(claimed.id);
        }
        const started = options.merchantStore.startSettlement(claimed.id, clock());
        if (options.directSubmitter) {
          try {
            const submittedTx = await options.directSubmitter.submitDirect(
              draft,
              witness,
              assembled.signedTxBase64
            );
            if (submittedTx !== started.tx) {
              return options.merchantStore.applyReconciliation({
                id: started.id,
                status: 'reconciliation-required',
                confirmed: false,
                point: null,
                delivery: 'waiting',
                deliveredNow: false,
                nowMs: clock(),
              });
            }
          } catch {
            return options.merchantStore.applyReconciliation({
              id: started.id,
              status: 'reconciliation-required',
              confirmed: false,
              point: null,
              delivery: 'waiting',
              deliveredNow: false,
              nowMs: clock(),
            });
          }
        }
        return reconcile(started.id);
      });
      return toOperation(finalOrder);
    },

    reconcile,

    getOrderStatus(quoteId) {
      const order = options.merchantStore.getOrder(assertUuid4(quoteId, 'quoteId'));
      if (!order) fail('ABSENT', 'Unknown merchant order');
      return order;
    },

    lookupOrderByOpId(opId) {
      const order = options.merchantStore.getOrderByOpId(assertUuid4(opId, 'opId'));
      if (!order) fail('ABSENT', 'Unknown merchant operation');
      return order;
    },

    getDeliveredResource(quoteId) {
      const order = options.merchantStore.getOrder(assertUuid4(quoteId, 'quoteId'));
      if (!order) fail('ABSENT', 'Unknown merchant order');
      const r = toReceipt(order);
      const confirmed = order.confirmed && order.point !== null;
      return {
        receipt: r,
        confirmed,
        resource: confirmed && order.delivery === 'delivered' ? order.resource : null,
      };
    },

    issueOwnerReceiptChallenge(input) {
      const ownersOrPromise = options.resolveVaultOwners
        ? options.resolveVaultOwners(input.scope.org, input.scope.network, input.scope.account)
        : fail('POLICY', 'Owner registry not configured');
      if (!Array.isArray(ownersOrPromise)) {
        fail('INVALID', 'Use issueOwnerReceiptChallengeAsync for async vault owner resolver');
      }
      return issueOwnerReceiptChallenge({
        store: options.merchantStore,
        origin: input.origin,
        scope: input.scope,
        ownerKeyHash: input.ownerKeyHash,
        registeredOwners: ownersOrPromise,
        allowLoopbackHttp: allowLoopback,
        headers: input.headers,
        clock,
      });
    },

    async issueOwnerReceiptChallengeAsync(input) {
      const owners = options.resolveVaultOwners
        ? await options.resolveVaultOwners(input.scope.org, input.scope.network, input.scope.account)
        : fail('POLICY', 'Owner registry not configured');
      return issueOwnerReceiptChallenge({
        store: options.merchantStore,
        origin: input.origin,
        scope: input.scope,
        ownerKeyHash: input.ownerKeyHash,
        registeredOwners: owners,
        allowLoopbackHttp: allowLoopback,
        headers: input.headers,
        clock,
      });
    },

    lookupOwnerReceipt(input) {
      const resolveOwners = options.resolveVaultOwners
        ? options.resolveVaultOwners
        : () => fail('POLICY', 'Owner registry not configured');
      return authorizeOwnerReceiptLookup({
        store: options.merchantStore,
        origin: input.origin,
        network: input.network,
        quoteId: input.quoteId,
        proof: input.proof,
        resolveVaultOwners: resolveOwners,
        toReceipt,
        reconcile,
        merchantSigner: options.merchantSigner,
        allowLoopbackHttp: allowLoopback,
        headers: input.headers,
        clock,
        verifyCose: options.verifyCose,
      });
    },

    listOwnerReceipts(input) {
      const resolveOwners = options.resolveVaultOwners
        ? options.resolveVaultOwners
        : () => fail('POLICY', 'Owner registry not configured');
      return authorizeOwnerReceiptList({
        store: options.merchantStore,
        origin: input.origin,
        scope: input.scope,
        proof: input.proof,
        resolveVaultOwners: resolveOwners,
        toReceipt,
        reconcile,
        merchantSigner: options.merchantSigner,
        limit: input.limit,
        allowLoopbackHttp: allowLoopback,
        headers: input.headers,
        clock,
        verifyCose: options.verifyCose,
      });
    },
  };
}

export function facilitatorToPort(facilitator: SelfHostedFacilitator): FacilitatorPort {
  return {
    async verify(payload, requirements) {
      const res = await facilitator.verify({
        x402Version: 2,
        paymentPayload: payload,
        paymentRequirements: requirements,
      });
      if (res.isValid) {
        return { status: 'valid' };
      }
      if (
        res.invalidReason === 'exact_cardano_facilitator_chain_lookup_failed' ||
        res.invalidReason === 'exact_cardano_facilitator_input_value_unavailable' ||
        res.invalidReason === 'exact_cardano_facilitator_evidence_unavailable'
      ) {
        return { status: 'unknown', invalidReason: res.invalidReason };
      }
      return { status: 'rejected', invalidReason: res.invalidReason };
    },
    async settle(payload, requirements) {
      const res = await facilitator.settle({
        x402Version: 2,
        paymentPayload: payload,
        paymentRequirements: requirements,
      });
      if (res.success) {
        return {
          status: 'submitted',
          txId: res.transaction || null,
        };
      }
      if (res.errorReason === 'settlement_pending') {
        return {
          status: 'pending',
          txId: res.transaction || null,
          reason: res.errorReason,
        };
      }
      if (
        res.errorReason === 'exact_cardano_facilitator_chain_lookup_failed' ||
        res.errorReason === 'exact_cardano_settlement_failed'
      ) {
        return {
          status: 'unknown',
          txId: res.transaction || null,
          reason: res.errorReason,
        };
      }
      return {
        status: 'rejected',
        txId: res.transaction || null,
        reason: res.errorReason ?? res.errorMessage,
      };
    },
  };
}

export function createEngineSubmitter(engine: Pick<Engine, 'submit'>): DirectSubmissionPort {
  return {
    submitDirect(draft, witness) {
      return engine.submit(draft, witness);
    },
  };
}

export type BridgeProviderPort = {
  observeTx(
    txId: string,
    inputRef?: string
  ): Promise<{
    readonly kind: 'included' | 'inMempool' | 'unseen' | 'conflicting' | 'expiredUnspent' | 'unknown';
    readonly depth: string;
    readonly txBlock: string | null;
    readonly txSlot: string | null;
    readonly validContract: boolean | null;
    readonly outputs: ReadonlyArray<{
      readonly address: string;
      readonly lovelace: string;
      readonly assets: Readonly<Record<string, string>>;
      readonly collateral?: boolean;
    }>;
  }>;
};

function normalizeBridgeAssetUnit(unit: string): string {
  if (unit === 'lovelace') return 'lovelace';
  if (unit.includes('.')) return unit.toLowerCase();
  if (/^[0-9a-f]{56,}$/i.test(unit)) {
    return `${unit.slice(0, 56).toLowerCase()}.${unit.slice(56).toLowerCase()}`;
  }
  return unit.toLowerCase();
}

export function createEngineObserver(input: {
  readonly engine: Pick<Engine, 'observe'>;
  readonly provider?: BridgeProviderPort;
  readonly minConfirmations?: bigint;
  readonly resolveOutputs?: (
    txHash: string,
    inputRef: string,
    point: Point
  ) => Promise<readonly ChainObservedOutput[]>;
}): ChainObserver {
  const seenPoints = new Map<string, Point>();
  const confirmedDepth = input.minConfirmations ?? LOCAL_MIN_CANONICAL_BLOCKS;
  return async (txHash, inputRef) => {
    if (input.provider) {
      const obs = await input.provider.observeTx(txHash, inputRef);
      if (obs.kind === 'conflicting') {
        seenPoints.delete(txHash);
        return {
          kind: 'rolledBack',
          point: null,
          depth: '0',
          success: null,
          outputs: [],
        };
      }
      if (obs.kind === 'unseen' || obs.kind === 'inMempool' || obs.kind === 'expiredUnspent' || obs.kind === 'unknown') {
        if (seenPoints.has(txHash) && obs.kind === 'unseen') {
          seenPoints.delete(txHash);
          return {
            kind: 'rolledBack',
            point: null,
            depth: '0',
            success: null,
            outputs: [],
          };
        }
        return {
          kind: obs.kind,
          point: null,
          depth: obs.depth,
          success: obs.validContract,
          outputs: [],
        };
      }
      const point: Point | null =
        obs.txSlot && obs.txBlock ? { slot: obs.txSlot, block: obs.txBlock } : await input.engine.observe(txHash);
      if (point === null) {
        return {
          kind: 'unseen',
          point: null,
          depth: '0',
          success: null,
          outputs: [],
        };
      }
      const previous = seenPoints.get(txHash);
      if (previous && (previous.block !== point.block || previous.slot !== point.slot)) {
        seenPoints.delete(txHash);
        return {
          kind: 'rolledBack',
          point: null,
          depth: '0',
          success: null,
          outputs: [],
        };
      }
      seenPoints.set(txHash, point);
      const outputs = input.resolveOutputs
        ? await input.resolveOutputs(txHash, inputRef, point)
        : obs.outputs
            .filter((o) => !o.collateral)
            .map((o) => {
              const normalizedAssets: Record<string, string> = {};
              for (const [k, v] of Object.entries(o.assets)) {
                normalizedAssets[normalizeBridgeAssetUnit(k)] = v;
              }
              return {
                address: o.address,
                lovelace: o.lovelace,
                assets: normalizedAssets,
              };
            });
      return {
        kind: 'included',
        point,
        depth: obs.depth,
        success: obs.validContract,
        outputs,
      };
    }

    const point = await input.engine.observe(txHash);
    if (point === null) {
      if (seenPoints.has(txHash)) {
        seenPoints.delete(txHash);
        return {
          kind: 'rolledBack',
          point: null,
          depth: '0',
          success: null,
          outputs: [],
        };
      }
      return {
        kind: 'unseen',
        point: null,
        depth: '0',
        success: null,
        outputs: [],
      };
    }
    const previous = seenPoints.get(txHash);
    if (previous && (previous.block !== point.block || previous.slot !== point.slot)) {
      seenPoints.delete(txHash);
      return {
        kind: 'rolledBack',
        point: null,
        depth: '0',
        success: null,
        outputs: [],
      };
    }
    seenPoints.set(txHash, point);
    const outputs = input.resolveOutputs ? await input.resolveOutputs(txHash, inputRef, point) : [];
    return {
      kind: 'included',
      point,
      depth: String(confirmedDepth),
      success: true,
      outputs,
    };
  };
}

export function createEngineCommerceBridge(input: {
  readonly engine: Engine;
  readonly provider?: BridgeProviderPort;
  readonly minConfirmations?: bigint;
  readonly resolveOutputs?: (
    txHash: string,
    inputRef: string,
    point: Point
  ) => Promise<readonly ChainObservedOutput[]>;
}): {
  readonly directSubmitter: DirectSubmissionPort;
  readonly observe: ChainObserver;
} {
  return {
    directSubmitter: createEngineSubmitter(input.engine),
    observe: createEngineObserver({
      engine: input.engine,
      provider: input.provider,
      minConfirmations: input.minConfirmations,
      resolveOutputs: input.resolveOutputs,
    }),
  };
}
