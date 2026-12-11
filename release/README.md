# Release workspace

E07 is the sole deployment/evidence publisher after F0. No Preprod manifest exists until approved deployment and canonical inclusion (`E07-D`). F0 fixtures never supply release identities.

## E07-T02 Deployment Preflight and E07-D Prerequisites

`release/frontend.mjs` exports and enforces fail-closed deployment preflight before any public transaction:

- CLI command: `node release/frontend.mjs --deploy-preflight [--json] [--probe]`
- Programmatic exports: `PREPROD_DEFAULTS`, `EXPECTED_MANIFEST_SCHEMA`, `validateExpectedManifest`, `validateBlueprintArtifact`, `checkDedicatedAccounts`, `probeProviderReadiness`, `readLedgerGateStates`, `resolveDeploymentPreflight`.

Required prerequisites before running `E07-D` (`just deploy-preprod`):

1. **Ledger gates passed:** `CI0`, `E02-T02`, `E07-T02`, and `G1` (`E01-T03`) recorded as `PASSED` in `planning/integration-ledger.md`.
2. **G1 CIP-57 blueprint verified:** `blueprint/warppact-v1.json` and matching `blueprint/warppact-v1.sha256` exposing Plutus V3 `account.account.spend` and `account.account.mint` with parameters `[owner, seed]`, consumed read-only without regeneration.
3. **Pinned Aiken `v1.1.24` prerequisite (deployment and owner recovery):** `aiken v1.1.24+...` must be on `PATH`. Both `just deploy-preprod` (`E07-D`) and `just recover-owner` reconstruct applied scripts via `@warppact/engine` `createScriptSource` (`aiken blueprint apply`). Do not use Mesh `applyParamsToScript`, which diverges from G1 hashes.
4. **Provider readiness:** `WP_NETWORK=preprod`, `WP_PROVIDER_URL=https://cardano-preprod.blockfrost.io/api/v0`, HTTPS `WP_FACILITATOR_URL`, and server-only `BLOCKFROST_PROJECT_ID` (never written to git, manifests, or logs).
5. **Dedicated isolated Preprod accounts and UTxOs:** four distinct payment key hashes (`ownerKeyHash`, `delegateKeyHash`, `merchantAddress`, `sponsorChangeAddress`), distinct `seedRef`, `feeUtxoRef`, `collateralUtxoRef`, `referenceFeeUtxoRef`, positive `reserve`, operating sponsor float capped at `10000000` lovelace (10 ADA), and a `referenceHolderAddress` whose key hash differs from `owner`, `delegate`, and `merchant` (so `engine/blockfrost.ts` never encounters `reference_script_hash` outputs when listing account UTxOs).
6. **Human deployment authorization:** explicit `WP_SMOKE_MODE=authorized` plus operator preview approval outside CI.
7. **Confirmation and resumable state rules:** persist prospective `referenceTxOutRef` and `creationTxId` outside the checkout (`WP_DEPLOY_STATE_FILE`) before submission, publish the reference output even when V1 uses inline script witnesses (`DEC-G1-CONSUMERS` D1), verify independent on-chain inclusion at depth `>= 2` (inclusion plus 1 newer block), and write sanitized `release/preprod/manifest-v1.json` only after both checks pass.
