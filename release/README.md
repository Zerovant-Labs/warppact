# Release workspace

E07 is the sole deployment/evidence publisher after F0. No Preprod manifest exists until approved deployment and canonical inclusion (`E07-D`). F0 fixtures never supply release identities.

## E07-T02 Deployment Preflight and E07-D Prerequisites

`release/frontend.mjs` exports and enforces fail-closed deployment preflight before any public transaction:

- CLI command: `node release/frontend.mjs --deploy-preflight [--json] [--probe]`
- Programmatic exports: `PREPROD_DEFAULTS`, `EXPECTED_MANIFEST_SCHEMA`, `validateExpectedManifest`, `validateBlueprintArtifact`, `checkDedicatedAccounts`, `probeProviderReadiness`, `readLedgerGateStates`, `resolveDeploymentPreflight`.

Required prerequisites before running `E07-D` (`just deploy-preprod`):

1. **Ledger gates passed:** `CI0`, `E02-T02`, `E07-T02`, and `G1` (`E01-T03`) recorded as `PASSED` in `planning/integration-ledger.md`.
2. **G1 CIP-57 blueprint verified:** `blueprint/warppact-v1.json` and matching `blueprint/warppact-v1.sha256` exposing Plutus V3 `account.account.spend` and `account.account.mint` with parameters `[owner, seed]`.
3. **Provider readiness:** `WP_NETWORK=preprod`, `WP_PROVIDER_URL=https://cardano-preprod.blockfrost.io/api/v0`, HTTPS `WP_FACILITATOR_URL`, and server-only `BLOCKFROST_PROJECT_ID` (never written to git, manifests, or logs).
4. **Dedicated isolated Preprod accounts and UTxOs:** four distinct payment key hashes (`ownerKeyHash`, `delegateKeyHash`, `merchantAddress`, `sponsorChangeAddress`), distinct `seedRef`, `feeUtxoRef`, `collateralUtxoRef` (and separate `referenceFeeUtxoRef`), positive `reserve`, and operating sponsor float capped at `10000000` lovelace (10 ADA).
5. **Human deployment authorization:** explicit `WP_SMOKE_MODE=authorized` operator sign-off outside CI.
6. **Expected `release/preprod/manifest-v1.json` contract:** closed JSON fields covering `schemaVersion`, `network`, `genesisHash`, `blueprintSha256`, `appliedScriptHash`, `plutusVersion`, `parameterSchema`, `parameters`, `scriptAddress` (`0x70` script enterprise), `markerPolicyId`, `markerAssetName` (`5750`), `referenceTxOutRef`, `creationTxId`, `confirmation`, `sourceSha`, `verifiedBy`, and `tooling`.
