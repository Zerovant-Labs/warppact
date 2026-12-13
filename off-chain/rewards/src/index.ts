export { RewardsError } from './errors.ts';
export type { RewardsFailureCode } from './errors.ts';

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
