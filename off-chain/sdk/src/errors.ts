// V1 error codes carried through the SDK. Messages are SDK-owned fixed strings, so nothing a
// server, driver or header says can travel into an exception, a log or a model's context.
import {ContractError,type ErrorCode,type ErrorEnvelope} from '@warppact/v1';

const MESSAGES:Record<ErrorCode,string>={
  INVALID_INPUT:'The request is not valid V1 input',
  UNAUTHENTICATED:'A valid bearer token is required',
  SCOPE_DENIED:'The credential does not permit this request',
  POLICY_DENIED:'The account policy does not permit this payment',
  NOT_FOUND:'No such account or operation',
  STALE_STATE:'The account state changed; preview again',
  BUSY:'The account has outstanding work',
  IDEMPOTENCY_CONFLICT:'The intent key already names a different intent',
  NOT_CONFIRMED:'The payment is not confirmed yet',
  MIN_OUTPUT:'An output is below the ledger minimum',
  COST_LIMIT:'The fee or collateral bound would be exceeded',
  NETWORK_MISMATCH:'The network does not match',
  PROVIDER_UNAVAILABLE:'The gateway or its provider is unavailable',
  COMMERCE_UNAVAILABLE:'The merchant service is unavailable',
  RECONCILE_REQUIRED:'The outcome is unknown; check status or repeat with the same intent key only',
  SIGN_DENIED:'The signer refused the payment',
};

export class WarpPactError extends ContractError {
  constructor(code:ErrorCode,opId:string|null=null,retryable=false,
    /** The caller's key for a write, so an ambiguous outcome can be repeated without paying twice. */
    public intentKey:string|null=null) {
    super(code,MESSAGES[code],opId,retryable);
  }
}

/** The same envelope with its message replaced by the SDK's fixed text for the code. */
export const sanitized=({code,opId,retryable}:ErrorEnvelope):ErrorEnvelope=>({code,message:MESSAGES[code],opId,retryable});
