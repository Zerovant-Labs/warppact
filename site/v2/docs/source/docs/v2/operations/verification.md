# Verification and release evidence

Documentation validation never sends payments, deploys scripts or promotes a release gate. Build commands and local examples validate shape and tooling only.

```sh
npm run check:v2
npm run build:v2
node --test off-chain/sdk/src/v2/checks/M13-sdk-prep.test.mjs off-chain/sdk/src/v2/checks/package.test.mjs
```

Full validator tests use `just test-on-chain` or `aiken check` from `on-chain/`. Devnet runners and reports are under [verification/v2/devnet](../../../verification/v2/devnet/s1-report.json); read the recorded environment and candidate SHA rather than treating a report as a current rerun. [Release requirements matrix](../../../release/v2/requirements-matrix.md) maps 116 requirements with scope/caveats.

## Evidence hierarchy

| Source | Establishes |
|---|---|
| Runtime routes, builders, shared schemas | Implemented interfaces and behavior |
| `release/v2/` | Reconciled verification status and Preprod identifiers |
| `verification/v2/` | Command/test/browser/devnet artifacts at their recorded revisions |
| `planning/v2/` | Intended requirements and execution decisions |
| `site/v2/assets/replay-trace.json` | Synthetic read-only demonstration only |

The release currently records Preprod Core/Guard/Gateway/Payroll verification, local/devnet rewards/governance and passing Compose/browser runs. Hosted x402 is incomplete, USDM and rewards/governance Preprod are not run, and independent L4 clean-clone/final manifest sealing remain pending. Do not rewrite historical evidence to suggest this documentation pass closes them.

## Documentation checks

Use [maintenance commands](../../README.md) to regenerate source interfaces, API/OpenAPI and static pages, validate all documentation-relative links, decode example data, parse/render Mermaid, validate OpenAPI and test portal search/keyboard/mobile behavior. [Coverage](../coverage.md) separates feature coverage from functional completion. [Gap report](../gaps.md) records remaining implementation and evidence gaps.
