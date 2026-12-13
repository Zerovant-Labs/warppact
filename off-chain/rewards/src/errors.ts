import type { Failure } from '@warppact/contracts-v2';

export type RewardsFailureCode = Failure['code'];

export interface RewardsErrorOptions {
  readonly op?: string | null;
  readonly retryable?: boolean;
}

export class RewardsError extends Error {
  readonly code: RewardsFailureCode;
  readonly reason: string;
  readonly op: string | null;
  readonly retryable: boolean;

  constructor(
    code: RewardsFailureCode,
    reason: string,
    message?: string,
    options?: RewardsErrorOptions,
  ) {
    super(message ?? `${code}: ${reason}`);
    this.name = 'RewardsError';
    this.code = code;
    this.reason = reason;
    this.op = options?.op ?? null;
    this.retryable = options?.retryable ?? false;
  }

  toFailure(): Failure {
    return {
      code: this.code,
      op: this.op,
      retryable: this.retryable,
    };
  }
}
