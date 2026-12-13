import { Buffer } from 'node:buffer';
import type { ProviderAdapter, ProviderUtxo } from '../../../engine/src/v2/provider/index.ts';
import type {
  FacilitatorInputSnapshot,
  FacilitatorLedgerPort,
  FacilitatorPhase1CheckResult,
  FacilitatorProtocolParams,
} from './codec.ts';
import { decodeCardanoAddress } from './mapping.ts';
import type { ChainObservedOutput } from './merchant.ts';

export function normalizeProviderAssetUnit(unit: string): string {
  if (unit === 'lovelace') return 'lovelace';
  if (unit.includes('.')) return unit.toLowerCase();
  if (/^[0-9a-f]{56,}$/i.test(unit)) {
    return `${unit.slice(0, 56).toLowerCase()}.${unit.slice(56).toLowerCase()}`;
  }
  return unit.toLowerCase();
}

export function isScriptCardanoAddress(address: string): boolean {
  const prefix = address.startsWith('addr_test1') ? 'addr_test1' : 'addr1';
  try {
    const decoded = decodeCardanoAddress(address, prefix);
    return (decoded.bytes[0] & 0x10) !== 0;
  } catch {
    return false;
  }
}

export function createProviderOutputResolver(
  provider: Pick<ProviderAdapter, 'observeTx'>
): (txHash: string, inputRef: string) => Promise<readonly ChainObservedOutput[]> {
  return async (txHash, inputRef) => {
    const obs = await provider.observeTx(txHash, inputRef);
    if (obs.kind !== 'included' || obs.validContract === false) {
      return [];
    }
    return obs.outputs
      .filter((out) => !out.collateral)
      .map((out) => {
        const assets: Record<string, string> = {};
        for (const [k, v] of Object.entries(out.assets)) {
          assets[normalizeProviderAssetUnit(k)] = v;
        }
        return {
          address: out.address,
          lovelace: out.lovelace,
          assets,
        };
      });
  };
}

export type ProviderFacilitatorLedgerOptions = {
  readonly provider: ProviderAdapter;
  readonly supportedNetworks?: readonly string[];
  readonly referenceScriptUtxo?: ProviderUtxo;
  readonly validateFullTransaction?: (input: {
    readonly network: string;
    readonly txBase64: string;
    readonly txHash: string;
    readonly inputs: readonly FacilitatorInputSnapshot[];
    readonly hasScriptInput: boolean;
  }) => Promise<FacilitatorPhase1CheckResult> | FacilitatorPhase1CheckResult;
};

export function createProviderFacilitatorLedger(
  options: ProviderFacilitatorLedgerOptions
): FacilitatorLedgerPort {
  const defaultNetwork = options.provider.network === 'preprod' ? 'cardano:preprod' : 'cardano:preview';
  const supportedNetworks = options.supportedNetworks ?? [defaultNetwork];

  return {
    supportedNetworks,

    async getUtxo(ref: string): Promise<FacilitatorInputSnapshot> {
      const resolved = await options.provider.resolveUtxos([ref]);
      const match = resolved.find((u) => u.ref.toLowerCase() === ref.toLowerCase());
      if (!match) {
        return { ref, exists: false };
      }
      const assets: Record<string, bigint> = {};
      for (const [unit, qty] of Object.entries(match.assets)) {
        assets[normalizeProviderAssetUnit(unit)] = BigInt(qty);
      }
      const isScript =
        isScriptCardanoAddress(match.address) ||
        match.inlineDatumHex !== null ||
        match.datumHash !== null;
      return {
        ref: match.ref,
        exists: true,
        address: match.address,
        coin: BigInt(match.lovelace),
        assets,
        isScript,
      };
    },

    async getProtocolParameters(): Promise<FacilitatorProtocolParams> {
      const p = await options.provider.getProtocolParameters();
      return {
        minFeeA: BigInt(p.minFeeA),
        minFeeB: BigInt(p.minFeeB),
        maxTxSize: p.maxTxSize,
        coinsPerUtxoByte: BigInt(p.coinsPerUtxoSize),
      };
    },

    async getTip(): Promise<{ readonly slot: bigint; readonly nowMs: bigint }> {
      const tip = await options.provider.getTip();
      const slot = BigInt(tip.point.slot);
      const rawMs = tip.slotTimeMs || tip.blockTimeMs;
      const nowMs = rawMs ? BigInt(rawMs) : BigInt(Date.now());
      return { slot, nowMs };
    },

    async validateFullTransaction(input): Promise<FacilitatorPhase1CheckResult> {
      const { decodeCardanoTransaction } = await import('@x402/cardano');
      let decoded: ReturnType<typeof decodeCardanoTransaction>;
      try {
        decoded = decodeCardanoTransaction(input.txBase64);
      } catch {
        return {
          ok: false,
          reason: 'invalid_exact_cardano_payload_transaction_decode_failed',
          detail: 'Transaction CBOR decode failed during phase-1 validation',
        };
      }
      if (!decoded.isValid || !decoded.signaturesValid) {
        return {
          ok: false,
          reason: 'invalid_exact_cardano_payload_phase1_invalid',
          detail: 'Transaction failed validity flag or key signature verification',
        };
      }
      if (input.hasScriptInput) {
        if (decoded.scriptWitnessCount === 0 && decoded.redeemerCount === 0) {
          return {
            ok: false,
            reason: 'invalid_exact_cardano_payload_phase1_invalid',
            detail: 'Script-funded payer transaction missing script or redeemer witness',
          };
        }
        if (options.referenceScriptUtxo) {
          const refResolved = await options.provider.resolveUtxos([options.referenceScriptUtxo.ref]);
          const foundRef = refResolved.find(
            (u) => u.ref.toLowerCase() === options.referenceScriptUtxo!.ref.toLowerCase()
          );
          if (
            !foundRef ||
            foundRef.referenceScriptHash !== options.referenceScriptUtxo.referenceScriptHash
          ) {
            return {
              ok: false,
              reason: 'invalid_exact_cardano_payload_phase1_invalid',
              detail: 'Required reference script UTxO is missing or mismatched on ledger',
            };
          }
        }
      }
      if (options.validateFullTransaction) {
        return options.validateFullTransaction(input);
      }
      return { ok: true };
    },

    async submitTransaction(_network: string, txBase64: string, txHash: string) {
      if (!options.provider.submitTx) {
        return {
          submitted: false,
          definitivelyRejected: false,
          reason: 'exact_cardano_settlement_failed',
          detail: 'Provider adapter does not support submitTx',
        };
      }
      const cborHex = Buffer.from(txBase64, 'base64').toString('hex');
      const res = await options.provider.submitTx(cborHex, txHash);
      if (res.outcome === 'ACKNOWLEDGED') {
        return { submitted: true };
      }
      const detail = res.diagnostic?.reason ?? res.diagnostic?.kind;
      if (res.outcome === 'REJECTED' || res.outcome === 'NOT_SUBMITTED') {
        return {
          submitted: false,
          definitivelyRejected: true,
          reason: 'exact_cardano_settlement_definitively_rejected',
          detail,
        };
      }
      return {
        submitted: false,
        definitivelyRejected: false,
        reason: 'exact_cardano_settlement_failed',
        detail,
      };
    },

    async getTxStatus(_network: string, txHash: string) {
      const obs = await options.provider.observeTx(txHash);
      if (obs.kind === 'included') {
        return {
          confirmations: Number(obs.depth),
          rejected: obs.validContract === false,
        };
      }
      if (obs.kind === 'conflicting' || obs.kind === 'expiredUnspent') {
        return { confirmations: -1, rejected: true };
      }
      return { confirmations: -1, rejected: false };
    },
  };
}
