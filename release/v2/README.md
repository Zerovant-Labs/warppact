# WarpPact V2 Release & Preprod Manifest Status

This directory tracks WarpPact V2 release readiness (`M14`), separately from frozen V0.1 evidence (`../preprod/manifest-v1.json`, `../acceptance-record.md`).

- **Validator Registry:** [`../../blueprint/v2/registry.json`](../../blueprint/v2/registry.json) (compiled `Aiken v1.1.24`, marker `575032`).
- **Preprod Live Drills:** Core V2 vault, `v2/guard`, HTTP Gateway V2 payment, independent Gateway-OFF `Withdraw`/`Close`, and `v2/payroll` `CreateLock`/`Claim` confirmed on Cardano Preprod (`depth >= 3`; see [`acceptance-record-v2.md`](acceptance-record-v2.md)); Docker Compose smoke, `OP-01..OP-05` operator notes, and final `M14B` freeze remain pending.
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
