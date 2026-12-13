export { OrgError, httpStatusFor, isOrgError } from './errors.ts';
export type { FailureCode } from './errors.ts';

export {
  assertAsset,
  assertHex32,
  assertKeyHex,
  assertNonNegAmount,
  assertPlainRecord,
  assertPositiveAmount,
  assertRef,
  assertUuidV4,
  canonicalJson,
  hmacSha256Base64Url,
  hmacSha256Hex,
  sha256Hex,
  timingSafeEqualHex,
  timingSafeEqualUtf8,
  validateGrantRecord,
} from './crypto.ts';
export type { Asset, Grant } from './crypto.ts';

export {
  ALL_REQUIRED_TABLES,
  DEFAULT_MIGRATIONS_DIR,
  TENANT_SCOPED_TABLES,
  applyPgMigrations,
  loadMigrations,
  validatePgMigrations,
} from './migrations.ts';
export type {
  DbAdapter,
  DbRow,
  DbSession,
  MigrationFile,
  MigrationValidationReport,
  TenantScope,
} from './migrations.ts';

export { createSqlitePgDriver } from './sqlite-driver.ts';
export type { LocalDriverOptions } from './sqlite-driver.ts';

export {
  MEMBER_STATUSES,
  ORG_ROLES,
  ROLE_MATRIX,
  VAULT_TYPES,
  addMember,
  assertMemberStatus,
  assertOrgRole,
  assertVaultType,
  assignDepartmentVault,
  authorizeMember,
  enrollOrg,
  registerVault,
  updateMemberStatus,
  updateVaultVersionCas,
  validateTenantScope,
} from './rbac.ts';
export type {
  MemberContext,
  MemberStatus,
  OrgRole,
  RbacPermission,
  VaultType,
} from './rbac.ts';

export {
  AGENT_STATUSES,
  WALLET_VERBS,
  assertAgentStatus,
  authenticateCredential,
  normalizeWalletVerb,
  parseJsonColumn,
  provisionCredential,
  registerAgent,
  rotateCredential,
  transitionAgentStatus,
  updateAgentMetadata,
} from './credentials.ts';
export type { AgentStatus, WalletVerb } from './credentials.ts';

export {
  decodeCursor,
  encodeCursor,
  paginateRows,
  parseLimit,
} from './pagination.ts';
export type { CursorScope, PageResult } from './pagination.ts';

export {
  claimDueJobs,
  completeJob,
  createOrganizationPort,
  enqueueJob,
  listAgents,
  listProjections,
  listVaults,
  relayOutboxBatch,
} from './projection.ts';
export type {
  AgentItem,
  JobRecord,
  JobStatus,
  OrgPortOptions,
  OutboxEvent,
  ProjectionItem,
  VaultItem,
} from './projection.ts';

export {
  authenticateHumanHeader,
  createOrgRouter,
  issueHumanToken,
} from './http.ts';
export type {
  OrgHttpRequest,
  OrgHttpResponse,
  OrgRouterOptions,
} from './http.ts';
