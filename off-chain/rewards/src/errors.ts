import type { Failure } from '@warppact/contracts-v2';

export type RewardsFailureCode = Extract<
  Failure['code'],
  'INVALID' | 'AUTH' | 'POLICY' | 'CONFLICT'
>;

export class RewardsError extends Error {
  readonly code: RewardsFailureCode;
  readonly reason: string;
  readonly op: string | null;
  readonly retryable: boolean;

  constructor(code: RewardsFailureCode, reason: string, message?: string) {
    super(message ?? `${code}: ${reason}`);
    this.name = 'RewardsError';
    this.code = code;
    this.reason = reason;
    this.op = null;
    this.retryable = false;
  }

  toFailure(): Failure {
    return {
      code: this.code,
      op: this.op,
      retryable: this.retryable,
    };
  }
}
