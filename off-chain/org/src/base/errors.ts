import type { Failure } from '@warppact/contracts-v2';

export type FailureCode = Failure['code'];

const STATUS_BY_CODE: Record<FailureCode, number> = {
  INVALID: 400,
  AUTH: 401,
  SCOPE: 403,
  ABSENT: 404,
  CONFLICT: 409,
  POLICY: 422,
  STALE: 503,
  UNKNOWN: 503,
};

export class OrgError extends Error {
  readonly code: FailureCode;
  readonly op: string | null;
  readonly retryable: boolean;
  readonly status: number;

  constructor(
    code: FailureCode,
    message: string,
    options: { op?: string | null; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = 'OrgError';
    this.code = code;
    this.op = options.op ?? null;
    this.retryable = options.retryable ?? false;
    this.status = STATUS_BY_CODE[code];
  }

  toFailure(): Failure {
    return {
      code: this.code,
      op: this.op,
      retryable: this.retryable,
    };
  }
}

export function httpStatusFor(code: FailureCode): number {
  return STATUS_BY_CODE[code];
}

export function isOrgError(err: unknown): err is OrgError {
  return err instanceof OrgError;
}
