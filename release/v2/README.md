# WarpPact V2 Release & Preprod Manifest Status

This directory tracks WarpPact V2 release readiness (`M14`), separately from frozen V0.1 evidence (`../preprod/manifest-v1.json`, `../acceptance-record.md`).

- **Validator Registry:** [`../../blueprint/v2/registry.json`](../../blueprint/v2/registry.json) (compiled `Aiken v1.1.24`, marker `575032`).
- **Preprod Live Drills:** Core V2 vault (`Create`, `Fund`, `Configure`, live HTTP Gateway `Pay` + 422 refusal + replay, `Revoke`), `v2/guard` (`5b354a3a...` + `fadbed5d...` stake reg), independent Gateway-OFF `Withdraw`/`Close`, and `v2/payroll` `CreateLock`/`Claim` confirmed on Cardano Preprod (`depth >= 3`; see [`preprod-evidence-v2.json`](preprod-evidence-v2.json) and [`acceptance-record-v2.md`](acceptance-record-v2.md)). USDM Preprod (`NOT_RUN`), hosted x402 facilitator (`INCOMPLETE`), `v2/rewards`/`v2/governance` Preprod (`NOT_RUN`), 7-container Docker Compose boot, `OP-01..OP-05` interviews (`NOT_RUN`), and final `L4` release seal remain open.
- **Populated Preprod Manifest & Template:** [`preprod-manifest-v2.json`](preprod-manifest-v2.json) (`sha: "PENDING_M14B_SEAL_MERGE"`) and reference schema [`preprod-manifest-v2.template.json`](preprod-manifest-v2.template.json).
- **Reconciled Acceptance & Audit Reports:**
  - [`acceptance-record-v2.md`](acceptance-record-v2.md)
  - [`release-status.md`](release-status.md) (`REP-01..REP-10` audit reconciliation)
  - [`requirements-matrix.md`](requirements-matrix.md) (`116/116` requirement-level matrix)
  - [`known-limitations.md`](known-limitations.md)
  - [`operator-validation-report.md`](operator-validation-report.md) (`OP-01..OP-05` honest report & Preprod cost metrics)

## Required Clean-Checkout Commands

```bash
npm ci --ignore-scripts
(cd on-chain && aiken build)
npm run build
npm run build:v2
docker compose -f deploy/v2/compose.yaml config --quiet
```
