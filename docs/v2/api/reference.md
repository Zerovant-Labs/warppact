# Registered V2 HTTP API reference

Generated from the reviewed [route inventory](../../tools/routes.mjs) with source-anchor checks. Source commit: `2e2ebe4`. API calls use JSON unless CSV/resource content is explicit. Services have different origins; equal paths on two services are different APIs.

## Authentication, authorization and safety

Gateway calls use scoped bearer identity, immutable genesis/org/vault/principal and `wallet.*` verbs. Human organization calls use a trusted `wph2` session plus RBAC; agent `wp2` tokens are refused for human administration. Internal `wps2` relay tokens constrain org/network/account, with network-level rollback requirements. Owner receipt calls use a separate origin-bound Ed25519 or CIP-30 proof, and reject agent credentials. Optional merchant pairing bearer is not an owner signature.

The shipped API entrypoint wires the treasury router without live `executionDeps`; allocation submission requires an embedded engine/builder adapter. Organization proposal execute changes database state only. Extended SDK payroll/campaign page calls are not registered here. Web unsigned builders and signed node submission are owner/browser surfaces with same-origin checks, separate from gateway agent verbs. Remote MCP/facilitator handlers are opt-in embeddable interfaces, not extra services started by Compose. Advertised OAuth authorize/token URLs are not registered handlers.

## Errors and retries

Canonical failure: `{code,op,retryable}` with nullable operation UUID. INVALID 400; AUTH 401; SCOPE 403; ABSENT 404; CONFLICT 409; POLICY 422; STALE/UNKNOWN 503. Some infrastructure/observer errors use a service-specific envelope, and merchant order rejection may be 403; see handler. A retryable flag never authorizes a new commercial key. Host/Origin checks, body limits, duplicate/unknown-query rejection and source semantic checks also apply.

Payment `intent.key` is durable idempotency identity. The optional Idempotency-Key header must match it (configurable requirement). Changed intent/digest conflicts. Allocation uses body `idempotencyKey`; metadata uses version/CAS or unique record identifiers, not universal payment idempotency. No general Idempotency-Key guarantee exists for other mutations.

## OpenAPI documents

- [Gateway](openapi.json)
- [Organization and treasury](org.openapi.json)
- [Merchant and optional facilitator](merchant.openapi.json)
- [Observer](observer.openapi.json)
- [Web and finite upstream proxies](web.openapi.json)
- [Embedded remote MCP](mcp.openapi.json)

Each operation has request shape, applicable responses/errors, authorization, financial-effect and source extensions. [Schema reference](schemas.md) preserves exact validator definitions for semantic constraints. Generated structural schemas retain `x-typescript`/`x-source-decoder` when an arbitrary callback/provider type cannot be represented completely; this specification is not a proof of runtime-equivalent validation.

## Endpoint inventory

### gateway

| Method / path | Authorization | Request → response | Financial effect / result | Source |
|---|---|---|---|---|
| `GET /health` | none | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/gateway/src/v2/index.ts) |
| `GET /healthz` | none | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/gateway/src/v2/index.ts) |
| `GET /v2/{network}/orgs/{org}/vaults` | wallet.select | none → sdk.vaultManifestPageSchema | Read only; no ledger mutation. | [handler](../../../off-chain/gateway/src/v2/index.ts) |
| `GET /v2/{network}/orgs/{org}/vaults/{account}/balance` | wallet.balance | none → sdk.balanceSnapshotSchema | Read only; no ledger mutation. | [handler](../../../off-chain/gateway/src/v2/index.ts) |
| `GET /v2/{network}/orgs/{org}/vaults/{account}/permissions` | wallet.permissions | none → sdk.permissionsSnapshotSchema | Read only; no ledger mutation. | [handler](../../../off-chain/gateway/src/v2/index.ts) |
| `GET /v2/{network}/orgs/{org}/vaults/{account}/operations/{opId}` | wallet.status | none → operation | Read only; no ledger mutation. | [handler](../../../off-chain/gateway/src/v2/index.ts) |
| `GET /v2/{network}/orgs/{org}/vaults/{account}/operations/{opId}/receipt` | wallet.receipt | none → receipt | Read only; no ledger mutation. | [handler](../../../off-chain/gateway/src/v2/index.ts) |
| `GET /v2/{network}/orgs/{org}/vaults/{account}/receipts/{receiptId}` | wallet.receipt | none → receipt | Read only; no ledger mutation. | [handler](../../../off-chain/gateway/src/v2/index.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/preview` | wallet.preview | intent → preview | Build/evaluate only; no signature or ledger submission. | [handler](../../../off-chain/gateway/src/v2/index.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/operations` | wallet.pay | PaymentRequest → operation | May sign/submit a constrained Pay and reserve principal; exact replay is idempotent. | [handler](../../../off-chain/gateway/src/v2/index.ts) |

### org

| Method / path | Authorization | Request → response | Financial effect / result | Source |
|---|---|---|---|---|
| `GET /healthz` | none | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/http.ts) |
| `GET /health` | none | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/api-main.ts) |
| `POST /v2/orgs` | human | sdk.orgEnrollmentRequestSchema → sdk.orgEnrollmentResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /internal/project` | internal | projectRequest → handler result | Projection/journal reconciliation; no ledger payment. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /internal/project/batch` | internal | projectBatch → handler result | Projection/journal reconciliation; no ledger payment. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /internal/rollback` | internal | rollback → handler result | Projection/journal reconciliation; no ledger payment. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /internal/blocks` | internal | cursorBlock → handler result | Projection/journal reconciliation; no ledger payment. | [handler](../../../off-chain/org/src/base/http.ts) |
| `GET /v2/{network}/orgs/{org}/members` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/members` | human | MemberPageWrite → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `GET /v2/{network}/orgs/{org}/vaults` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/vaults` | human | VaultPageWrite → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `GET /v2/{network}/orgs/{org}/agents` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/agents` | human | sdk.pageMetadataUpsertRequestSchema → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `GET /v2/{network}/orgs/{org}/merchants` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/merchants` | human | MerchantPageWrite → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `GET /v2/{network}/orgs/{org}/overview` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/overview` | human | sdk.pageMetadataUpsertRequestSchema → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `GET /v2/{network}/orgs/{org}/treasury` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/treasury` | human | sdk.pageMetadataUpsertRequestSchema → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `GET /v2/{network}/orgs/{org}/policies` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/policies` | human | sdk.pageMetadataUpsertRequestSchema → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `GET /v2/{network}/orgs/{org}/analytics` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/analytics` | human | sdk.pageMetadataUpsertRequestSchema → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `GET /v2/{network}/orgs/{org}/reports` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/reports` | human | sdk.pageMetadataUpsertRequestSchema → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `GET /v2/{network}/orgs/{org}/security` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/security` | human | sdk.pageMetadataUpsertRequestSchema → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `GET /v2/{network}/orgs/{org}/settings` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/settings` | human | sdk.pageMetadataUpsertRequestSchema → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `GET /v2/{network}/orgs/{org}/health` | human | none → sdk.orgHealthSchema | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/http.ts) |
| `GET /v2/{network}/orgs/{org}/reports/journal` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/members/{userId}/assignment` | human | sdk.memberAssignRequestSchema → sdk.memberAssignResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/members/{userId}/status` | human | sdk.memberStatusRequestSchema → sdk.memberStatusResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/authorize` | agent | sdk.agentAuthorizeRequestSchema → sdk.agentAuthorizeResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/agents` | human | sdk.registerAgentRequestSchema → sdk.registerAgentResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/agents/{principal}/provision` | human | sdk.provisionCredentialRequestSchema → sdk.provisionCredentialResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/agents/{principal}/rotate` | human | sdk.rotateCredentialRequestSchema → sdk.rotateCredentialResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/agents/{principal}/status` | human | sdk.agentStatusRequestSchema → sdk.agentStatusResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/credentials/rotate` | human | sdk.rotateVaultCredentialRequestSchema → sdk.rotateCredentialResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/proposals` | human | proposal → sdk.proposalCreateResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/proposals/{digest}/votes` | human | vote → sdk.proposalVoteResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/proposals/{digest}/execute` | human | none → sdk.proposalExecuteResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/proposals/{digest}/cancel` | human | none → sdk.proposalCancelResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/rotate` | human | sdk.vaultRotateOwnersRequestSchema → sdk.vaultRotateOwnersResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/policy` | human | sdk.policySnapshotRequestSchema → sdk.policySnapshotResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/expenses` | human | expense → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/journal` | human | journalLegs → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/base/http.ts) |
| `GET /v2/{network}/orgs/{org}/vaults/{account}/agents` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/http.ts) |
| `GET /v2/{network}/orgs/{org}/vaults/{account}/projections` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/http.ts) |
| `GET /v2/{network}/orgs/{org}/vaults/{account}/proposals` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/http.ts) |
| `GET /v2/{network}/orgs/{org}/vaults/{account}/expenses` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/base/http.ts) |

### treasury

| Method / path | Authorization | Request → response | Financial effect / result | Source |
|---|---|---|---|---|
| `GET /v2/{network}/orgs/{org}/treasury/departments` | human | none → Response_listDepartments | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `POST /v2/{network}/orgs/{org}/treasury/departments` | human | department → Response_upsertDepartment | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `GET /v2/{network}/orgs/{org}/treasury/pools` | human | none → Response_listBudgetPools | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `POST /v2/{network}/orgs/{org}/treasury/pools` | human | budgetPool → Response_upsertBudgetPool | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `GET /v2/{network}/orgs/{org}/treasury/allocations` | human | none → Response_listAllocations | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `POST /v2/{network}/orgs/{org}/treasury/allocations` | human | treasuryAllocation → Response_requestAllocation | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `GET /v2/{network}/orgs/{org}/treasury/expense-policies` | human | none → Response_listExpensePolicies | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `POST /v2/{network}/orgs/{org}/treasury/expense-policies` | human | expensePolicy → Response_upsertExpensePolicy | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `GET /v2/{network}/orgs/{org}/treasury/expenses` | human | none → Response_listExpenses | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `GET /v2/{network}/orgs/{org}/treasury/history` | human | none → Response_getIndependentTreasuryHistory | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `GET /v2/{network}/orgs/{org}/treasury/internal-audit` | human | none → Response_verifyInternalNetZero | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `GET /v2/{network}/orgs/{org}/treasury/reports` | human | none → Response_generateTreasuryReport | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `POST /v2/{network}/orgs/{org}/treasury/expenses/evaluate` | human | expensePolicyEvaluation → Response_evaluateExpensePolicy | Build/evaluate only; no signature or ledger submission. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/treasury/allocations` | human | allocationRequest → Response_requestAllocation | Durable allocation intent/reservation. No agent payment. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/treasury/allocations/confirm` | human | allocationConfirm → Response_confirmAllocation | Projection/journal reconciliation; no ledger payment. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/treasury/allocations/{allocationId}/cancel` | human | none → Response_cancelAllocation | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/treasury/allocations/{allocationId}/submit` | human | allocationSubmit → Response_submitAllocationWithEngine | May submit a matching externally signed allocation through the owner-authorized injected adapter; no owner private key is accepted. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/treasury/expenses` | human | expenseSubmit → Response_submitExpense | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/treasury/expenses/{expenseId}/approve` | human | none → Response_approveExpense | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/treasury/expenses/{expenseId}/reject` | human | expenseReject → Response_rejectExpense | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/treasury/expenses/{expenseId}/dispute` | human | expenseDispute → Response_disputeExpense | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/treasury/expenses/{expenseId}/reconcile` | human | expenseReconcile → Response_reconcileExpense | Projection/journal reconciliation; no ledger payment. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `POST /v2/{network}/orgs/{org}/vaults/{account}/treasury/reconcile` | human | none → Response_reconcileTreasuryState | Projection/journal reconciliation; no ledger payment. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `GET /v2/{network}/orgs/{org}/vaults/{account}/treasury/available` | human | none → Response_getAvailableTreasury | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/treasury/service.ts) |
| `GET /v2/{network}/orgs/{org}/vaults/{account}/treasury/accounting` | human | none → Response_getVaultTreasuryAccounting | Read only; no ledger mutation. | [handler](../../../off-chain/org/src/treasury/service.ts) |

### merchant

| Method / path | Authorization | Request → response | Financial effect / result | Source |
|---|---|---|---|---|
| `GET /health` | none | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/commerce/src/v2/http.ts) |
| `POST /owner/receipts/challenge` | owner-proof | OwnerChallengeRequest → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/commerce/src/v2/http.ts) |
| `OPTIONS /owner/receipts/challenge` | none | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/commerce/src/v2/http.ts) |
| `POST /owner/receipts` | owner-proof | OwnerReceiptListRequest → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/commerce/src/v2/http.ts) |
| `OPTIONS /owner/receipts` | none | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/commerce/src/v2/http.ts) |
| `POST /owner/receipts/{quoteId}` | owner-proof | OwnerReceiptRequest → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/commerce/src/v2/http.ts) |
| `OPTIONS /owner/receipts/{quoteId}` | none | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/commerce/src/v2/http.ts) |
| `POST /owner/receipts/{quoteId}/download` | owner-proof | OwnerReceiptRequest → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/commerce/src/v2/http.ts) |
| `OPTIONS /owner/receipts/{quoteId}/download` | none | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/commerce/src/v2/http.ts) |
| `GET /merchant/orders/{quoteId}` | merchant | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/commerce/src/v2/http.ts) |
| `POST /merchant/orders/{quoteId}` | merchant | MerchantOrderRequest → handler result | May submit/coordinate an already authorized signed settlement; confirmation and delivery remain distinct. | [handler](../../../off-chain/commerce/src/v2/http.ts) |
| `GET /{resourcePath}` | merchant | none → handler result | May issue quote/order or deliver paid resource; payment proof required for delivery. | [handler](../../../off-chain/commerce/src/v2/http.ts) |
| `GET /supported` | adapter | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/commerce/src/v2/http.ts) |
| `POST /verify` | adapter | FacilitatorEnvelope → handler result | Build/evaluate only; no signature or ledger submission. | [handler](../../../off-chain/commerce/src/v2/http.ts) |
| `POST /settle` | adapter | FacilitatorEnvelope → handler result | May submit/coordinate an already authorized signed settlement; confirmation and delivery remain distinct. | [handler](../../../off-chain/commerce/src/v2/http.ts) |

### observer

| Method / path | Authorization | Request → response | Financial effect / result | Source |
|---|---|---|---|---|
| `GET /health` | none | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/engine/src/v2/observer-main.ts) |
| `GET /readiness` | none | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/engine/src/v2/observer-main.ts) |
| `GET /tx/{tx}` | none | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/engine/src/v2/observer-main.ts) |

### web

| Method / path | Authorization | Request → response | Financial effect / result | Source |
|---|---|---|---|---|
| `GET /v2/api/config` | web | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/session` | web | SessionRequest → handler result | Sets/clears human session cookie; not on-chain authority. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `DELETE /v2/api/session` | web | none → handler result | Sets/clears human session cookie; not on-chain authority. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/recovery/plan` | web | WebRecoveryPlanInput → handler result | Build/evaluate only; no signature or ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/owner/tx/publish-script` | web | PublishOwnerCoreScriptInput → Response_publishOwnerCoreScriptV2 | Build/evaluate only; no signature or ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/owner/tx/build` | web | BuildOwnerUnsignedTxInput → Response_buildOwnerUnsignedTxV2 | Build/evaluate only; no signature or ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/owner/tx/assemble` | web | AssembleOwnerSignedTxInput → Response_assembleOwnerSignedTxV2 | Build/evaluate only; no signature or ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/owner/vault/read` | web | ReadOwnerVaultInput → Response_readOwnerVaultV2 | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/node/submit` | web | NodeSubmitRequest → handler result | Forwards supplied already signed CBOR to the configured node; does not sign or establish owner authorization. Ledger checks apply; this is a web surface, not a gateway verb. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /health` | none | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/observer/health` | web | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/observer/readiness` | web | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/observer/read` | web | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/observer/tip` | web | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/observer/utxo` | web | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/observer/manifest` | web | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/observer/tx/{tx}` | web | none → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/gateway/v2/{network}/orgs/{org}/vaults` | wallet.select | none → sdk.vaultManifestPageSchema | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/gateway/v2/{network}/orgs/{org}/vaults/{account}/balance` | wallet.balance | none → sdk.balanceSnapshotSchema | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/gateway/v2/{network}/orgs/{org}/vaults/{account}/permissions` | wallet.permissions | none → sdk.permissionsSnapshotSchema | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/gateway/v2/{network}/orgs/{org}/vaults/{account}/operations/{opId}` | wallet.status | none → operation | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/gateway/v2/{network}/orgs/{org}/vaults/{account}/operations/{opId}/receipt` | wallet.receipt | none → receipt | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/gateway/v2/{network}/orgs/{org}/vaults/{account}/receipts/{receiptId}` | wallet.receipt | none → receipt | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/gateway/v2/{network}/orgs/{org}/vaults/{account}/preview` | wallet.preview | intent → preview | Build/evaluate only; no signature or ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/orgs` | human | sdk.orgEnrollmentRequestSchema → sdk.orgEnrollmentResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/members` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/members` | human | MemberPageWrite → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/vaults` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults` | human | VaultPageWrite → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/agents` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/agents` | human | sdk.pageMetadataUpsertRequestSchema → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/merchants` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/merchants` | human | MerchantPageWrite → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/overview` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/overview` | human | sdk.pageMetadataUpsertRequestSchema → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/treasury` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/treasury` | human | sdk.pageMetadataUpsertRequestSchema → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/policies` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/policies` | human | sdk.pageMetadataUpsertRequestSchema → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/analytics` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/analytics` | human | sdk.pageMetadataUpsertRequestSchema → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/reports` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/reports` | human | sdk.pageMetadataUpsertRequestSchema → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/security` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/security` | human | sdk.pageMetadataUpsertRequestSchema → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/settings` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/settings` | human | sdk.pageMetadataUpsertRequestSchema → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/health` | human | none → sdk.orgHealthSchema | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/reports/journal` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/members/{userId}/assignment` | human | sdk.memberAssignRequestSchema → sdk.memberAssignResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/members/{userId}/status` | human | sdk.memberStatusRequestSchema → sdk.memberStatusResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/authorize` | agent | sdk.agentAuthorizeRequestSchema → sdk.agentAuthorizeResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/agents` | human | sdk.registerAgentRequestSchema → sdk.registerAgentResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/agents/{principal}/provision` | human | sdk.provisionCredentialRequestSchema → sdk.provisionCredentialResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/agents/{principal}/rotate` | human | sdk.rotateCredentialRequestSchema → sdk.rotateCredentialResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/agents/{principal}/status` | human | sdk.agentStatusRequestSchema → sdk.agentStatusResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/credentials/rotate` | human | sdk.rotateVaultCredentialRequestSchema → sdk.rotateCredentialResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/proposals` | human | proposal → sdk.proposalCreateResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/proposals/{digest}/votes` | human | vote → sdk.proposalVoteResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/proposals/{digest}/execute` | human | none → sdk.proposalExecuteResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/proposals/{digest}/cancel` | human | none → sdk.proposalCancelResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/rotate` | human | sdk.vaultRotateOwnersRequestSchema → sdk.vaultRotateOwnersResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/policy` | human | sdk.policySnapshotRequestSchema → sdk.policySnapshotResponseSchema | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/expenses` | human | expense → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/journal` | human | journalLegs → handler result | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/agents` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/projections` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/proposals` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/expenses` | human | none → Page | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/treasury/departments` | human | none → Response_listDepartments | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/treasury/departments` | human | department → Response_upsertDepartment | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/treasury/pools` | human | none → Response_listBudgetPools | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/treasury/pools` | human | budgetPool → Response_upsertBudgetPool | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/treasury/allocations` | human | none → Response_listAllocations | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/treasury/allocations` | human | treasuryAllocation → Response_requestAllocation | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/treasury/expense-policies` | human | none → Response_listExpensePolicies | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/treasury/expense-policies` | human | expensePolicy → Response_upsertExpensePolicy | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/treasury/expenses` | human | none → Response_listExpenses | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/treasury/history` | human | none → Response_getIndependentTreasuryHistory | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/treasury/internal-audit` | human | none → Response_verifyInternalNetZero | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/treasury/reports` | human | none → Response_generateTreasuryReport | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/treasury/expenses/evaluate` | human | expensePolicyEvaluation → Response_evaluateExpensePolicy | Build/evaluate only; no signature or ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/treasury/allocations` | human | allocationRequest → Response_requestAllocation | Durable allocation intent/reservation. No agent payment. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/treasury/allocations/confirm` | human | allocationConfirm → Response_confirmAllocation | Projection/journal reconciliation; no ledger payment. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/treasury/allocations/{allocationId}/cancel` | human | none → Response_cancelAllocation | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/treasury/allocations/{allocationId}/submit` | human | allocationSubmit → Response_submitAllocationWithEngine | May submit a matching externally signed allocation through the owner-authorized injected adapter; no owner private key is accepted. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/treasury/expenses` | human | expenseSubmit → Response_submitExpense | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/treasury/expenses/{expenseId}/approve` | human | none → Response_approveExpense | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/treasury/expenses/{expenseId}/reject` | human | expenseReject → Response_rejectExpense | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/treasury/expenses/{expenseId}/dispute` | human | expenseDispute → Response_disputeExpense | Organization metadata/proposal/credential mutation only; no ledger submission. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/treasury/expenses/{expenseId}/reconcile` | human | expenseReconcile → Response_reconcileExpense | Projection/journal reconciliation; no ledger payment. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/treasury/reconcile` | human | none → Response_reconcileTreasuryState | Projection/journal reconciliation; no ledger payment. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/treasury/available` | human | none → Response_getAvailableTreasury | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `GET /v2/api/org/v2/{network}/orgs/{org}/vaults/{account}/treasury/accounting` | human | none → Response_getVaultTreasuryAccounting | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/merchant/owner/receipts/challenge` | owner-proof | OwnerChallengeRequest → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/merchant/owner/receipts` | owner-proof | OwnerReceiptListRequest → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/merchant/owner/receipts/{quoteId}` | owner-proof | OwnerReceiptRequest → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |
| `POST /v2/api/merchant/owner/receipts/{quoteId}/download` | owner-proof | OwnerReceiptRequest → handler result | Read only; no ledger mutation. | [handler](../../../off-chain/web/src/v2/server.ts) |

### mcp

| Method / path | Authorization | Request → response | Financial effect / result | Source |
|---|---|---|---|---|
| `GET /.well-known/oauth-protected-resource` | none | none → handler result | Exported embeddable handler, not an automatically deployed service. | [handler](../../../off-chain/sdk/src/v2/remote-mcp.ts) |
| `GET /.well-known/oauth-authorization-server` | none | none → handler result | Exported embeddable handler, not an automatically deployed service. | [handler](../../../off-chain/sdk/src/v2/remote-mcp.ts) |
| `POST /v2/mcp` | oauth | JsonRpcRequest → handler result | Exported embeddable handler, not an automatically deployed service. | [handler](../../../off-chain/sdk/src/v2/remote-mcp.ts) |

## Assets, UI routes and resource paths

The static site and documentation serve checked-in files rather than financial APIs. Web UI GET routes are defined in [routes.ts](../../../off-chain/web/src/v2/routes.ts); rewards/recovery aliases redirect to campaigns/vaults. Web assets include `/v2/assets/styles.css`, `/v2/assets/app.js`, `/assets/styles.css` and `/favicon.ico`. Priced merchant paths are configured by [catalog](../../../deploy/v2/merchant-catalog.json), not an arbitrary wildcard payment API. Observer proxy paths `/read`, `/tip`, `/utxo`, `/manifest` are allowlisted but are not all implemented by the standalone observer; absent upstream paths can return 404.

## V2 console HTML routes

| Route | Catalog label | Declared focus (not a completion claim) |
|---|---|---|
| `/v2/overview` | Overview | Confirmed balances and utilization charts separated from pending work. |
| `/v2/treasury` | Treasury | Department allocations and categorized organization expenses. |
| `/v2/vaults` | Vaults | Vault manifests, multi-wallet selection, creation wizard, fund, withdraw, and close. |
| `/v2/agents` | Agents | Agent credential registry lifecycle, provisioning, suspension, and atomic rotation. |
| `/v2/policies` | Policies | Settings editor, grant updates preserving counters, revocation, and exact browser preview. |
| `/v2/commerce` | Commerce | Payment intent builder, x402 terms verification, and direct or merchant purchases. |
| `/v2/merchants` | Merchants | Approved merchant allowlist, denied addresses, and merchant-specific limits. |
| `/v2/payroll` | Payroll | Vesting lock schedules, cliff tracking, and beneficiary claim execution. |
| `/v2/campaigns` | Campaigns | Campaign reward pools, attested redemptions, and nullifier revocation. |
| `/v2/governance` | Governance | Multisig proposals, distinct quorum votes, and delayed recovery approvals. |
| `/v2/analytics` | Analytics | Canonical ledger journal aggregation and period utilization visualizations. |
| `/v2/activity` | Activity | Operation lifecycle, verified receipts, and Cardano network explorer links. |
| `/v2/developer` | Developer | SDK verbs, CLI usage, scoped stdio MCP, and remote OAuth PKCE metadata. |
| `/v2/reports` | Reports | Canonical journal CSV and JSON exports with full fee, collateral, and provenance fields. |
| `/v2/security` | Security | Independent gateway-off owner recovery builder link and emergency vault pause. |
| `/v2/settings` | Settings | Organization self-enrollment, member RBAC matrix, and billing tier selection. |

All are GET HTML pages. `/v2/rewards` redirects to `/v2/campaigns`; `/v2/recovery` redirects to `/v2/vaults`. Displayed write-role metadata does not replace API RBAC or ledger signatures.

## Exact organization RBAC source matrix

These database permissions do not grant Cardano signatures. Active membership, tenant scope and applicable department assignment are checked in addition. Dynamic status/expense permission selection is preserved as a source expression below.

| Role | Permissions |
|---|---|
| `owner` | `org:read`, `org:manage_members`, `vault:read`, `vault:write_metadata`, `proposal:read`, `proposal:create`, `proposal:vote`, `expense:read`, `expense:manage_assigned`, `agent:read`, `agent:register`, `agent:metadata`, `agent:provision`, `agent:rotate`, `agent:activate`, `agent:suspend`, `agent:resume`, `agent:revoke`, `agent:retire`, `developer:tools`, `health:read`, `report:read`, `report:export`, `job:read`, `job:manage` |
| `treasury_admin` | `org:read`, `vault:read`, `vault:write_metadata`, `proposal:read`, `proposal:create`, `expense:read`, `agent:read`, `report:read` |
| `finance` | `org:read`, `vault:read`, `proposal:read`, `proposal:vote`, `expense:read`, `report:read`, `report:export` |
| `department_manager` | `org:read`, `vault:read`, `expense:read`, `expense:manage_assigned` |
| `developer` | `org:read`, `vault:read`, `agent:read`, `agent:register`, `agent:metadata`, `agent:provision`, `agent:rotate`, `agent:activate`, `developer:tools` |
| `operator` | `org:read`, `vault:read`, `proposal:read`, `agent:read`, `agent:suspend`, `agent:resume`, `agent:revoke`, `health:read`, `job:read`, `job:manage` |
| `auditor` | `org:read`, `vault:read`, `proposal:read`, `expense:read`, `agent:read`, `health:read`, `report:read`, `report:export`, `job:read` |

### Permission checks in implementation functions

The endpoint inventory links its handler; these are the actual downstream authorization calls, including conditional checks. They are source expressions, not a claim that alternatives are all required simultaneously.

| Source function | Authorization expressions |
|---|---|
| [createExpenseRecord](../../../off-chain/org/src/base/http.ts) | `'expense:manage_assigned', checkedAccount` |
| [createOrgRouter](../../../off-chain/org/src/base/http.ts) | `'job:manage'`; `'health:read'` |
| [addMember](../../../off-chain/org/src/base/rbac.ts) | `'org:manage_members'` |
| [updateMemberStatus](../../../off-chain/org/src/base/rbac.ts) | `'org:manage_members'` |
| [assignDepartmentVault](../../../off-chain/org/src/base/rbac.ts) | `'org:manage_members'` |
| [registerVault](../../../off-chain/org/src/base/rbac.ts) | `'vault:write_metadata'` |
| [updateVaultVersionCas](../../../off-chain/org/src/base/rbac.ts) | `'vault:write_metadata'` |
| [registerAgent](../../../off-chain/org/src/base/credentials.ts) | `'agent:register'` |
| [updateAgentMetadata](../../../off-chain/org/src/base/credentials.ts) | `'agent:metadata'` |
| [provisionCredential](../../../off-chain/org/src/base/credentials.ts) | `'agent:provision'` |
| [transitionAgentStatus](../../../off-chain/org/src/base/credentials.ts) | `'agent:read'`; `checkPerm`; `requiredPerm` |
| [rotateCredential](../../../off-chain/org/src/base/credentials.ts) | `'agent:rotate'` |
| [enqueueJob](../../../off-chain/org/src/base/projection.ts) | `'job:manage'` |
| [claimDueJobs](../../../off-chain/org/src/base/projection.ts) | `'job:manage'` |
| [completeJob](../../../off-chain/org/src/base/projection.ts) | `'job:manage'` |
| [listVaults](../../../off-chain/org/src/base/projection.ts) | `'vault:read'` |
| [listAgents](../../../off-chain/org/src/base/projection.ts) | `'agent:read'` |
| [listProjections](../../../off-chain/org/src/base/projection.ts) | `'report:read'` |
| [registerMerchant](../../../off-chain/org/src/base/projection.ts) | `'vault:write_metadata'` |
| [upsertOrgPageMetadata](../../../off-chain/org/src/base/projection.ts) | `'vault:write_metadata'`; `'expense:manage_assigned', acct`; `pageWritePermission(page)` |
| [listJournalReport](../../../off-chain/org/src/base/projection.ts) | `'report:export'` |
| [listOrgPage](../../../off-chain/org/src/base/projection.ts) | `'expense:read', accountFilter`; `'vault:read'`; `pageReadPermission(page)` |
| [createProposal](../../../off-chain/org/src/base/projection.ts) | `'proposal:create'` |
| [castProposalVote](../../../off-chain/org/src/base/projection.ts) | `'proposal:vote'` |
| [listProposals](../../../off-chain/org/src/base/projection.ts) | `'proposal:read'` |
| [executeProposal](../../../off-chain/org/src/base/projection.ts) | `'vault:write_metadata'` |
| [cancelProposal](../../../off-chain/org/src/base/projection.ts) | `'proposal:create'` |
| [rotateVaultOwners](../../../off-chain/org/src/base/projection.ts) | `'vault:write_metadata'` |
| [recordPolicySnapshot](../../../off-chain/org/src/base/projection.ts) | `'vault:write_metadata'` |
| [recordJournalLegs](../../../off-chain/org/src/base/projection.ts) | `'job:manage'` |
| [listVaultExpenses](../../../off-chain/org/src/base/projection.ts) | `'expense:read', account` |
| [getAvailableTreasury](../../../off-chain/org/src/treasury/allocations.ts) | `'expense:read', account` |
| [upsertDepartment](../../../off-chain/org/src/treasury/allocations.ts) | `'vault:write_metadata'` |
| [listDepartments](../../../off-chain/org/src/treasury/allocations.ts) | `'expense:read', accountFilter`; `'vault:read'` |
| [upsertBudgetPool](../../../off-chain/org/src/treasury/allocations.ts) | `'vault:write_metadata'` |
| [listBudgetPools](../../../off-chain/org/src/treasury/allocations.ts) | `'expense:read', accountFilter`; `'vault:read'` |
| [requestAllocation](../../../off-chain/org/src/treasury/allocations.ts) | `'proposal:create'` |
| [submitAllocationWithEngine](../../../off-chain/org/src/treasury/allocations.ts) | `'vault:write_metadata'` |
| [confirmAllocation](../../../off-chain/org/src/treasury/allocations.ts) | `'vault:write_metadata'` |
| [cancelAllocation](../../../off-chain/org/src/treasury/allocations.ts) | `'proposal:create'` |
| [listAllocations](../../../off-chain/org/src/treasury/allocations.ts) | `'expense:read', accountFilter`; `'vault:read'` |
| [authorizeAnyMemberPermission](../../../off-chain/org/src/treasury/expenses.ts) | `perm, account` |
| [upsertExpensePolicy](../../../off-chain/org/src/treasury/expenses.ts) | `'vault:write_metadata'` |
| [listExpensePolicies](../../../off-chain/org/src/treasury/expenses.ts) | `'expense:read', accountFilter`; `'vault:read'` |
| [evaluateExpensePolicy](../../../off-chain/org/src/treasury/expenses.ts) | `'expense:read', account` |
| [submitExpense](../../../off-chain/org/src/treasury/expenses.ts) | `'expense:manage_assigned', account` |
| [approveExpense](../../../off-chain/org/src/treasury/expenses.ts) | `'proposal:vote'` |
| [rejectExpense](../../../off-chain/org/src/treasury/expenses.ts) | `'proposal:vote'` |
| [disputeExpense](../../../off-chain/org/src/treasury/expenses.ts) | `['proposal:vote', 'expense:manage_assigned'], account` |
| [reconcileExpense](../../../off-chain/org/src/treasury/expenses.ts) | `['proposal:vote', 'job:manage']` |
| [listExpenses](../../../off-chain/org/src/treasury/expenses.ts) | `'expense:read', accountFilter`; `'vault:read'` |

### Generic page permissions

```ts
function pageReadPermission(page: HumanPage): RbacPermission {
  switch (page) {
    case 'members':
    case 'settings':
      return 'org:read';
    case 'vaults':
    case 'merchants':
    case 'overview':
    case 'policies':
      return 'vault:read';
    case 'agents':
      return 'agent:read';
    case 'treasury':
      return 'expense:read';
    case 'analytics':
      return 'report:read';
    case 'reports':
      return 'report:export';
    case 'security':
      return 'health:read';
  }
}

function pageWritePermission(page: HumanPage): RbacPermission {
  switch (page) {
    case 'members':
    case 'reports':
    case 'settings':
      return 'org:manage_members';
    case 'agents':
      return 'agent:metadata';
    case 'security':
      return 'job:manage';
    case 'vaults':
    case 'merchants':
    case 'overview':
    case 'treasury':
    case 'policies':
    case 'analytics':
      return 'vault:write_metadata';
  }
}
```
