# WarpPact V2 Release & Preprod Manifest Status

This directory tracks WarpPact V2 release readiness (`M14`), separately from frozen V0.1 evidence (`../preprod/manifest-v1.json`, `../acceptance-record.md`).

- **Validator Registry:** [`../../blueprint/v2/registry.json`](../../blueprint/v2/registry.json) (compiled `Aiken v1.1.24`, marker `575032`).
- **Preprod Live Drills & Final M14 Gate:** `NOT_RUN` until live Preprod tx hashes (`v2/guard` publish/register, `v2/core` publish, `Create`/`Fund`/`Configure`/`Pay`/`Revoke`/`Withdraw`/`Close`, `v2/payroll`, and gateway replay) are executed and verified against Koios/Blockfrost, and `M14B` completes.
- **Deployment Manifest Template:** [`preprod-manifest-v2.template.json`](preprod-manifest-v2.template.json) (fill only from observed live Preprod transactions and `git rev-parse HEAD`).
- **Acceptance & Limitations Record:** [`acceptance-record-v2.md`](acceptance-record-v2.md).

## Required Clean-Checkout Commands

```bash
npm ci --ignore-scripts
(cd on-chain && aiken build)
npm run build
npm run build:v2
docker compose -f deploy/v2/compose.yaml config --quiet
```
