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
  deriveHmacKeys,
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
  assertPgParameterizedSql,
  loadMigrations,
  validatePgMigrations,
  verifyPgMigrationParity,
} from './migrations.ts';
export type {
  DbAdapter,
  DbRow,
  DbSession,
  MigrationFile,
  MigrationValidationReport,
  PgParityReport,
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
  deriveAgentScope,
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
  HUMAN_PAGES,
  advanceCanonicalBlock,
  assertHumanPage,
  cancelProposal,
  castProposalVote,
  claimDueJobs,
  completeJob,
  createOrganizationPort,
  createOutboxRelayRunner,
  createProposal,
  enqueueJob,
  executeProposal,
  exportJournalCsv,
  listAgents,
  listJournalReport,
  listOrgPage,
  listProjections,
  listProposals,
  listVaultExpenses,
  listVaults,
  rebuildVaultSnapshot,
  recordJournalLegs,
  recordPolicySnapshot,
  registerMerchant,
  relayOutboxBatch,
  rollbackToCommonParent,
  rotateVaultOwners,
  upsertOrgPageMetadata,
} from './projection.ts';
export type {
  AgentItem,
  HumanPage,
  JobRecord,
  JobStatus,
  JournalRow,
  OrgPortOptions,
  OutboxEvent,
  OutboxRelayReport,
  OutboxRelayRunnerOptions,
  PageMetadataItem,
  ProjectionItem,
  RollbackReport,
  VaultItem,
  VaultSnapshotAsset,
  VaultSnapshotSummary,
} from './projection.ts';

export {
  authenticateHumanHeader,
  authenticateInternalHeader,
  createOrgRouter,
  issueHumanToken,
  issueInternalToken,
} from './http.ts';
export type {
  InternalTokenScopeConstraint,
  OrgHttpRequest,
  OrgHttpResponse,
  OrgRouterOptions,
} from './http.ts';

export { createOrgHttpServer } from './server.ts';
export type { OrgHttpServerOptions, OrgServerHandle } from './server.ts';
