export { RewardsError } from './errors.ts';
export type { RewardsErrorOptions, RewardsFailureCode } from './errors.ts';

export {
  HASH28_RE,
  HASH32_RE,
  MAX_UINT,
  SIG64_RE,
  blake2b224Hex,
  blake2b256Hex,
  computeNullifier,
  deriveAttestorKeyHash,
  encodeAttestationMessage,
  encodeAttestationMessageHex,
  encodeNullifierInput,
  generateAttestorKeyPair,
  publicKeyFromPrivateKey,
  signAttestation,
  verifyAttestation,
} from './crypto.ts';
export type {
  AttestationFields,
  AttestorKeyPair,
  SignedAttestation,
} from './crypto.ts';

export {
  MARKER_NAME_HEX,
  MAX_REWARD_SLOTS,
  MINT_CONSTRUCTORS,
  REWARD_CONSTRUCTORS,
  compareHexBytes,
  decodeMintAction,
  decodePool,
  decodeReward,
  encodeMintAction,
  encodePool,
  encodeReward,
  insertSortedHash,
  isWellFormedOwners,
  isWellFormedPool,
  poolDatumHash,
  poolIdFromPolicy,
  validateRewardAction,
} from './codec.ts';
export type { MintAction } from './codec.ts';

export {
  RewardsTransition,
  createRewards,
  derivePoolState,
} from './rewards.ts';
export type { RewardsConfig } from './rewards.ts';

export {
  DEFAULT_PLUTUS_BLUEPRINT_PATH,
  DEFAULT_SLOT_CONFIG_PREPROD,
  REWARDS_MINT_TITLE,
  REWARDS_SPEND_TITLE,
  addWitnessesToRewardsTx,
  buildClosePoolTx,
  buildCreatePoolTx,
  buildRedeemTx,
  buildRevokeTx,
  computeMinPayoutLovelace,
  computeMinPoolReserve,
  createRewardsChainSubmitter,
  deriveCampaignScript,
  encodeOutputReferenceDataHex,
  keyHashToEnterpriseAddress,
  loadRewardsBlueprint,
  resolveNetworkId,
  resolvePaymentKeyHash,
  signBuiltRewardsTx,
} from './integration/tx.ts';
export type {
  BuiltRewardsTx,
  CampaignScriptRef,
  ClosePoolTxInput,
  CreatePoolTxInput,
  OutRefInput,
  RedeemTxInput,
  RevokeTxInput,
  RewardsBlueprint,
  RewardsChainSubmitter,
  RewardsNetworkInput,
  RewardsProtocolParams,
  RewardsTxOptions,
  SignedRewardsTx,
} from './integration/tx.ts';

export {
  CAMPAIGN_STATUSES,
  createCampaignAllocateBuilder,
  createCampaignSettlementAllocateBuilder,
  createLiveRewardsTreasuryDeps,
  createRewardsOrganizationBridge,
} from './integration/treasury.ts';
export type {
  CampaignAllocateBuilderOptions,
  CampaignChainAnchor,
  CampaignClaimView,
  CampaignConservationReport,
  CampaignFundingSource,
  CampaignMetadataRecord,
  CampaignPoolView,
  CampaignRecoveryDestination,
  CampaignStatus,
  CloseCampaignPoolInput,
  CreateCampaignPoolBridgeInput,
  LiveRewardsTreasuryDepsOptions,
  RedeemCampaignRewardInput,
  RevokeCampaignNullifierInput,
  RewardsOrganizationBridge,
  RewardsOrganizationBridgeOptions,
} from './integration/treasury.ts';
