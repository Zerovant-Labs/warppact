import type { NetworkKind } from './explorer.ts';

export interface Cip30DataSignature {
  readonly signature: string;
  readonly key: string;
}

export interface Cip30Api {
  getNetworkId(): Promise<number>;
  getChangeAddress(): Promise<string>;
  getUsedAddresses?(): Promise<string[]>;
  getUnusedAddresses?(): Promise<string[]>;
  getUtxos(...args: unknown[]): Promise<string[] | null | undefined>;
  getCollateral?(...args: unknown[]): Promise<string[] | null | undefined>;
  signTx(tx: string, partialSign?: boolean): Promise<string>;
  submitTx(tx: string): Promise<string>;
  signData?(addr: string, payload: string): Promise<Cip30DataSignature>;
}

export type Cip30WalletInfo = {
  readonly key: string;
  readonly name: string;
  readonly apiVersion: string;
};

export type ConnectedCip30Wallet = {
  readonly wallet: Cip30WalletInfo;
  readonly api: Cip30Api;
  readonly ownerKeyHash: string;
  readonly changeAddressHex: string;
  readonly networkId: number;
};

export type WalletConnectionState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'connecting'; readonly wallet: Cip30WalletInfo }
  | ({ readonly kind: 'connected' } & ConnectedCip30Wallet)
  | { readonly kind: 'refused'; readonly wallet: Cip30WalletInfo }
  | { readonly kind: 'wrongNetwork'; readonly wallet: Cip30WalletInfo }
  | { readonly kind: 'unsupported'; readonly wallet: Cip30WalletInfo }
  | { readonly kind: 'disconnected'; readonly wallet: Cip30WalletInfo };

export type MultiWalletRoster = {
  readonly active: WalletConnectionState;
  readonly connected: readonly ConnectedCip30Wallet[];
};

export type WalletInputsSelection = {
  readonly utxos: readonly string[];
  readonly collateral: readonly string[];
  readonly seedRef: string | null;
  readonly seedLovelace: string | null;
};

export type WalletSignResult =
  | { readonly ok: true; readonly witnessSetHex: string }
  | { readonly ok: false; readonly code: 'DECLINED' | 'ACCOUNT_CHANGED' | 'SIGN_ERROR'; readonly reason: string };

export type WalletSubmitResult =
  | { readonly ok: true; readonly txHash: string }
  | {
      readonly ok: false;
      readonly outcome: 'refused' | 'unknown';
      readonly reason: string;
      readonly expectedTxHash: string | null;
    };

export type OwnerCoseProofResult =
  | {
      readonly ok: true;
      readonly proof: {
        readonly scheme: 'cip30-cose';
        readonly nonce: string;
        readonly coseKeyHex: string;
        readonly coseSign1Hex: string;
      };
    }
  | { readonly ok: false; readonly code: 'UNSUPPORTED' | 'DECLINED' | 'ERROR'; readonly reason: string };

type InjectedCip30Entry = {
  name?: unknown;
  apiVersion?: unknown;
  enable?: unknown;
};

const SAFE_WALLET_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
const EVEN_HEX_RE = /^(?:[0-9a-f]{2})+$/i;
const TX_HASH_RE = /^[0-9a-f]{64}$/;
const KEY_PAYMENT_TYPES = new Set([0, 2, 4, 6]);

const CIP30_API_REFUSED = -3;
const CIP30_API_ACCOUNT_CHANGE = -4;
const CIP30_SIGN_USER_DECLINED = 2;
const CIP30_SEND_REFUSED = 1;

function extractCip30Code(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'number' ? code : null;
}

export function discoverCip30Wallets(cardano: unknown): readonly Cip30WalletInfo[] {
  if (cardano === null || typeof cardano !== 'object') return [];
  const found: Cip30WalletInfo[] = [];
  for (const key of Object.keys(cardano)) {
    if (!SAFE_WALLET_KEY_RE.test(key)) continue;
    let entry: InjectedCip30Entry;
    try {
      entry = (cardano as Record<string, InjectedCip30Entry>)[key];
    } catch {
      continue;
    }
    if (entry === null || typeof entry !== 'object' || typeof entry.enable !== 'function') {
      continue;
    }
    const name =
      typeof entry.name === 'string' && entry.name.trim()
        ? entry.name.trim().slice(0, 64)
        : key;
    const apiVersion =
      typeof entry.apiVersion === 'string' ? entry.apiVersion.slice(0, 16) : 'unknown';
    found.push({ key, name, apiVersion });
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

export function ownerKeyHashFromAddressHex(hex: string): string | null {
  if (typeof hex !== 'string' || !EVEN_HEX_RE.test(hex)) return null;
  const bytes = hex.toLowerCase();
  if (bytes.length < 58) return null;
  const header = Number.parseInt(bytes.slice(0, 2), 16);
  const addrType = header >> 4;
  const networkTag = header & 0x0f;
  if (networkTag !== 0) return null;
  if (!KEY_PAYMENT_TYPES.has(addrType)) return null;
  const expectedBytes = addrType <= 3 ? 57 : addrType <= 5 ? null : 29;
  if (expectedBytes !== null && bytes.length !== expectedBytes * 2) return null;
  return bytes.slice(2, 58);
}

export function isTestnetKeyAddressHex(hex: string): boolean {
  return ownerKeyHashFromAddressHex(hex) !== null;
}

export function outRefFromUtxoHex(hex: string): string | null {
  if (typeof hex !== 'string' || !EVEN_HEX_RE.test(hex)) return null;
  const s = hex.toLowerCase();
  if (!s.startsWith('82825820') || s.length < 74) return null;
  const txId = s.slice(8, 72);
  const head = Number.parseInt(s.slice(72, 74), 16);
  let index: number;
  if (head <= 0x17) {
    index = head;
  } else if (head === 0x18 && s.length >= 76) {
    index = Number.parseInt(s.slice(74, 76), 16);
  } else if (head === 0x19 && s.length >= 78) {
    index = Number.parseInt(s.slice(74, 78), 16);
  } else {
    return null;
  }
  return `${txId}#${index}`;
}

export function plainAdaLovelaceFromUtxoHex(hex: string): bigint | null {
  const ref = outRefFromUtxoHex(hex);
  if (ref === null) return null;
  const s = hex.toLowerCase();
  const head = s.slice(72, 74);
  const output = s.slice(head === '18' ? 76 : head === '19' ? 78 : 74);
  const match =
    /^(?:82|a200)58(?:1d[0-9a-f]{58}|39[0-9a-f]{114})(01)?(?:(0[0-9a-f]|1[0-7])|18([0-9a-f]{2})|19([0-9a-f]{4})|1a([0-9a-f]{8})|1b([0-9a-f]{16}))$/.exec(
      output,
    );
  if (!match || output.startsWith('a2') !== (match[1] !== undefined)) return null;
  const hexValue = match.slice(2).find((part) => part !== undefined);
  return hexValue ? BigInt(`0x${hexValue}`) : null;
}

export async function selectWalletInputs(
  api: Cip30Api,
  collateralLovelaceTarget = '5000000',
): Promise<WalletInputsSelection> {
  const allUtxos = (await api.getUtxos()) ?? [];
  let offeredCollateral: string[] | null | undefined;
  try {
    offeredCollateral = await api.getCollateral?.({ amount: collateralLovelaceTarget });
  } catch {
    offeredCollateral = null;
  }
  if (!offeredCollateral || offeredCollateral.length === 0) {
    offeredCollateral = await api.getCollateral?.();
  }
  const collateral = (offeredCollateral ?? []).slice(0, 1);
  const collateralRefs = new Set(collateral.map(outRefFromUtxoHex).filter((r): r is string => r !== null));
  const utxos = allUtxos.filter((hex) => {
    const ref = outRefFromUtxoHex(hex);
    return ref === null || !collateralRefs.has(ref);
  });

  let bestSeed: { ref: string; lovelace: bigint } | null = null;
  for (const hex of utxos) {
    const ref = outRefFromUtxoHex(hex);
    const lovelace = plainAdaLovelaceFromUtxoHex(hex);
    if (ref !== null && lovelace !== null) {
      if (bestSeed === null || lovelace > bestSeed.lovelace) {
        bestSeed = { ref, lovelace };
      }
    }
  }

  return {
    utxos,
    collateral,
    seedRef: bestSeed ? bestSeed.ref : null,
    seedLovelace: bestSeed ? bestSeed.lovelace.toString() : null,
  };
}

export async function connectCip30Wallet(
  cardano: unknown,
  wallet: Cip30WalletInfo,
  expectedNetwork: NetworkKind = 'preprod',
): Promise<WalletConnectionState> {
  void expectedNetwork;
  const entry = (cardano as Record<string, { enable?: () => Promise<Cip30Api> }> | undefined)?.[wallet.key];
  if (!entry || typeof entry.enable !== 'function') {
    return { kind: 'disconnected', wallet };
  }
  let api: Cip30Api;
  try {
    api = await entry.enable();
  } catch (err) {
    return extractCip30Code(err) === CIP30_API_ACCOUNT_CHANGE
      ? { kind: 'disconnected', wallet }
      : { kind: 'refused', wallet };
  }
  try {
    const networkId = await api.getNetworkId();
    if (networkId !== 0) {
      return { kind: 'wrongNetwork', wallet };
    }
    let changeAddressHex = await api.getChangeAddress();
    let ownerKeyHash = ownerKeyHashFromAddressHex(changeAddressHex);
    if (!ownerKeyHash && typeof api.getUsedAddresses === 'function') {
      const used = await api.getUsedAddresses();
      for (const candidate of used ?? []) {
        const parsed = ownerKeyHashFromAddressHex(candidate);
        if (parsed) {
          changeAddressHex = candidate.toLowerCase();
          ownerKeyHash = parsed;
          break;
        }
      }
    }
    if (!ownerKeyHash) {
      return { kind: 'unsupported', wallet };
    }
    return {
      kind: 'connected',
      wallet,
      api,
      ownerKeyHash,
      changeAddressHex: changeAddressHex.toLowerCase(),
      networkId,
    };
  } catch (err) {
    return extractCip30Code(err) === CIP30_API_REFUSED
      ? { kind: 'refused', wallet }
      : { kind: 'disconnected', wallet };
  }
}

export function emptyWalletRoster(): MultiWalletRoster {
  return { active: { kind: 'idle' }, connected: [] };
}

export function applyWalletConnection(
  roster: MultiWalletRoster,
  result: WalletConnectionState,
): MultiWalletRoster {
  if (result.kind !== 'connected') {
    return { active: result, connected: roster.connected };
  }
  const connectedEntry: ConnectedCip30Wallet = {
    wallet: result.wallet,
    api: result.api,
    ownerKeyHash: result.ownerKeyHash,
    changeAddressHex: result.changeAddressHex,
    networkId: result.networkId,
  };
  const connected = [
    ...roster.connected.filter((w) => w.wallet.key !== result.wallet.key),
    connectedEntry,
  ];
  return { active: result, connected };
}

export function switchActiveWallet(
  roster: MultiWalletRoster,
  walletKey: string,
): MultiWalletRoster {
  const match = roster.connected.find((w) => w.wallet.key === walletKey);
  if (!match) return roster;
  return { active: { kind: 'connected', ...match }, connected: roster.connected };
}

export function disconnectWalletFromRoster(
  roster: MultiWalletRoster,
  walletKey: string,
): MultiWalletRoster {
  const nextConnected = roster.connected.filter((w) => w.wallet.key !== walletKey);
  const wasActive = roster.active.kind === 'connected' && roster.active.wallet.key === walletKey;
  if (!wasActive) {
    return { active: roster.active, connected: nextConnected };
  }
  return {
    active: nextConnected.length > 0 ? { kind: 'connected', ...nextConnected[0] } : { kind: 'idle' },
    connected: nextConnected,
  };
}

export function findMatchingOwnerWallet(
  roster: MultiWalletRoster,
  ownerKeys: readonly string[],
): {
  readonly activeOwns: boolean;
  readonly matchingWallet: ConnectedCip30Wallet | null;
} {
  if (roster.active.kind === 'connected' && ownerKeys.includes(roster.active.ownerKeyHash)) {
    return { activeOwns: true, matchingWallet: roster.active };
  }
  const standby = roster.connected.find((w) => ownerKeys.includes(w.ownerKeyHash)) ?? null;
  return { activeOwns: false, matchingWallet: standby };
}

export async function verifyConnectedOwnerKey(
  connected: ConnectedCip30Wallet,
  expectedOwnerKeys: readonly string[],
): Promise<
  | { readonly ok: true; readonly keyHash: string }
  | { readonly ok: false; readonly reason: string }
> {
  try {
    const netId = await connected.api.getNetworkId();
    if (netId !== 0) {
      return { ok: false, reason: 'Wallet switched away from Preprod/Devnet testnet.' };
    }
    const freshKey = ownerKeyHashFromAddressHex(await connected.api.getChangeAddress());
    if (!freshKey || freshKey !== connected.ownerKeyHash) {
      return {
        ok: false,
        reason: 'Wallet account changed since connection. Reconnect before signing.',
      };
    }
    if (!expectedOwnerKeys.includes(freshKey)) {
      return {
        ok: false,
        reason: 'Connected wallet key hash is not listed in vault owner keys.',
      };
    }
    return { ok: true, keyHash: freshKey };
  } catch {
    return { ok: false, reason: 'Wallet did not respond while verifying owner account.' };
  }
}

export async function signTransactionWithCip30(
  api: Cip30Api,
  unsignedTxCborHex: string,
  partialSign = true,
): Promise<WalletSignResult> {
  if (!EVEN_HEX_RE.test(unsignedTxCborHex)) {
    return { ok: false, code: 'SIGN_ERROR', reason: 'Unsigned transaction must be canonical hex.' };
  }
  try {
    const witnessSetHex = await api.signTx(unsignedTxCborHex, partialSign);
    if (typeof witnessSetHex !== 'string' || !EVEN_HEX_RE.test(witnessSetHex)) {
      return { ok: false, code: 'SIGN_ERROR', reason: 'Wallet returned malformed witness CBOR hex.' };
    }
    return { ok: true, witnessSetHex: witnessSetHex.toLowerCase() };
  } catch (err) {
    const code = extractCip30Code(err);
    if (code === CIP30_API_ACCOUNT_CHANGE) {
      return {
        ok: false,
        code: 'ACCOUNT_CHANGED',
        reason: 'Wallet switched accounts. Nothing was signed.',
      };
    }
    if (code === CIP30_SIGN_USER_DECLINED || code === CIP30_API_REFUSED) {
      return {
        ok: false,
        code: 'DECLINED',
        reason: 'Signature declined in wallet. Nothing was signed or submitted.',
      };
    }
    return { ok: false, code: 'SIGN_ERROR', reason: 'Wallet failed to sign the transaction.' };
  }
}

export async function submitTransactionWithCip30(
  api: Cip30Api,
  signedTxCborHex: string,
  expectedTxHash: string | null = null,
): Promise<WalletSubmitResult> {
  if (!EVEN_HEX_RE.test(signedTxCborHex)) {
    return {
      ok: false,
      outcome: 'refused',
      reason: 'Signed transaction must be canonical hex.',
      expectedTxHash,
    };
  }
  try {
    const rawTxHash = await api.submitTx(signedTxCborHex);
    const normalized = typeof rawTxHash === 'string' ? rawTxHash.toLowerCase() : '';
    if (!TX_HASH_RE.test(normalized)) {
      return {
        ok: false,
        outcome: 'unknown',
        reason: 'Wallet submit returned an unparseable transaction hash. Check chain state before retrying.',
        expectedTxHash,
      };
    }
    if (expectedTxHash !== null && normalized !== expectedTxHash.toLowerCase()) {
      return {
        ok: false,
        outcome: 'unknown',
        reason: 'Submitted transaction hash differs from expected draft body hash. Reconcile before acting.',
        expectedTxHash,
      };
    }
    return { ok: true, txHash: normalized };
  } catch (err) {
    const code = extractCip30Code(err);
    // Only explicit CIP-30 refusals prove the transaction was never submitted.
    if (code === CIP30_SEND_REFUSED || code === CIP30_API_REFUSED || code === CIP30_API_ACCOUNT_CHANGE) {
      return {
        ok: false,
        outcome: 'refused',
        reason: 'Wallet refused transaction submission. Nothing reached the network.',
        expectedTxHash,
      };
    }
    return {
      ok: false,
      outcome: 'unknown',
      reason: 'Submission outcome is unknown. Wait for chain readback or expiry before retrying.',
      expectedTxHash,
    };
  }
}

export async function signOwnerChallengeWithCip30(
  api: Cip30Api,
  addressHex: string,
  messageHex: string,
  nonce: string,
): Promise<OwnerCoseProofResult> {
  if (typeof api.signData !== 'function') {
    return {
      ok: false,
      code: 'UNSUPPORTED',
      reason: 'Connected CIP-30 wallet does not implement CIP-8/CIP-30 signData for owner receipt proofs.',
    };
  }
  if (!EVEN_HEX_RE.test(addressHex) || !EVEN_HEX_RE.test(messageHex) || !TX_HASH_RE.test(nonce)) {
    return {
      ok: false,
      code: 'ERROR',
      reason: 'Invalid challenge payload parameters for signData.',
    };
  }
  try {
    const res = await api.signData(addressHex.toLowerCase(), messageHex.toLowerCase());
    if (
      !res ||
      typeof res.key !== 'string' ||
      typeof res.signature !== 'string' ||
      !EVEN_HEX_RE.test(res.key) ||
      !EVEN_HEX_RE.test(res.signature)
    ) {
      return { ok: false, code: 'ERROR', reason: 'Wallet returned malformed COSE signData payload.' };
    }
    return {
      ok: true,
      proof: {
        scheme: 'cip30-cose',
        nonce: nonce.toLowerCase(),
        coseKeyHex: res.key.toLowerCase(),
        coseSign1Hex: res.signature.toLowerCase(),
      },
    };
  } catch (err) {
    const code = extractCip30Code(err);
    if (code === CIP30_SIGN_USER_DECLINED || code === CIP30_API_REFUSED || code === CIP30_API_ACCOUNT_CHANGE) {
      return { ok: false, code: 'DECLINED', reason: 'Owner challenge signature was declined in wallet.' };
    }
    return { ok: false, code: 'ERROR', reason: 'Owner challenge signing failed in CIP-30 wallet.' };
  }
}
