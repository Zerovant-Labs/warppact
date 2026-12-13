import type { Failure } from '@warppact/contracts-v2';
import { ProviderV2Error, scrubProviderSecret } from '../provider/index.ts';

export type SettlementFailureCode = Failure['code'];

export type SettlementReasonCode =
  | 'INVALID_INTEGER'
  | 'INTEGER_OVERFLOW'
  | 'INVALID_ADDRESS'
  | 'INVALID_ASSET'
  | 'UNREGISTERED_ASSET'
  | 'SAME_TICKER_WRONG_BYTES'
  | 'NETWORK_MISMATCH'
  | 'GENESIS_MISMATCH'
  | 'SCRIPT_IDENTITY_MISMATCH'
  | 'VAULT_NOT_FOUND'
  | 'DUPLICATE_MARKER_UTXO'
  | 'UNCONFIRMED_STATE'
  | 'STALE_STATE'
  | 'INSUFFICIENT_BALANCE'
  | 'INSUFFICIENT_RESERVE'
  | 'MIN_ADA_VIOLATION'
  | 'COIN_SELECTION_FAILED'
  | 'INSUFFICIENT_COLLATERAL'
  | 'COLLATERAL_SEPARATION_FAILED'
  | 'FEE_CEILING_EXCEEDED'
  | 'ATTACHMENT_CEILING_EXCEEDED'
  | 'COLLATERAL_CEILING_EXCEEDED'
  | 'CONSERVATION_VIOLATION'
  | 'SWEEP_BELOW_THRESHOLD'
  | 'POLICY_VIOLATION'
  | 'ROLE_BOUNDARY_VIOLATION'
  | 'SIGN_VERIFICATION_FAILED'
  | 'TX_SIZE_EXCEEDED'
  | 'EX_UNITS_EXCEEDED'
  | 'PROVIDER_UNAVAILABLE'
  | 'SUBMISSION_REJECTED'
  | 'SUBMISSION_AMBIGUOUS'
  | 'ROLLBACK_DETECTED'
  | 'SCRIPT_FAILED_COLLATERAL_LOST'
  | 'TX_EXPIRED_UNSPENT';

export class SettlementError extends Error {
  readonly code: SettlementFailureCode;
  readonly reason: SettlementReasonCode;
  readonly op: string | null;
  readonly retryable: boolean;

  constructor(
    code: SettlementFailureCode,
    reason: SettlementReasonCode,
    message: string,
    retryable = code === 'STALE',
    op: string | null = null
  ) {
    super(scrubProviderSecret(message));
    this.name = 'SettlementError';
    this.code = code;
    this.reason = reason;
    this.op = op;
    this.retryable = retryable;
  }

  toFailure(op: string | null = this.op): Failure {
    return {
      code: this.code,
      op,
      retryable: this.retryable,
    };
  }
}

export function isFailureCode(value: unknown): value is SettlementFailureCode {
  return (
    value === 'INVALID' ||
    value === 'AUTH' ||
    value === 'SCOPE' ||
    value === 'ABSENT' ||
    value === 'CONFLICT' ||
    value === 'POLICY' ||
    value === 'STALE' ||
    value === 'UNKNOWN'
  );
}

export function toSettlementError(
  err: unknown,
  fallbackCode: SettlementFailureCode = 'UNKNOWN',
  fallbackReason: SettlementReasonCode = 'PROVIDER_UNAVAILABLE',
  op: string | null = null
): SettlementError {
  if (err instanceof SettlementError) {
    return err;
  }
  if (err instanceof ProviderV2Error) {
    return new SettlementError(
      err.code,
      err.code === 'STALE' ? 'STALE_STATE' : 'PROVIDER_UNAVAILABLE',
      err.message,
      err.retryable,
      op
    );
  }
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    if (isFailureCode(rec.code)) {
      const msg = typeof rec.message === 'string' ? rec.message : `Operation rejected (${rec.code})`;
      const retryable = typeof rec.retryable === 'boolean' ? rec.retryable : rec.code === 'STALE';
      const mappedReason =
        rec.code === 'POLICY'
          ? 'POLICY_VIOLATION'
          : rec.code === 'STALE'
            ? 'STALE_STATE'
            : rec.code === 'INVALID'
              ? 'INVALID_INTEGER'
              : fallbackReason;
      return new SettlementError(rec.code, mappedReason, msg, retryable, op);
    }
  }
  const message = err instanceof Error ? err.message : 'Settlement execution error';
  return new SettlementError(fallbackCode, fallbackReason, message, fallbackCode === 'STALE', op);
}
