# WarpPact V2 release index

The [release status](release-status.md) records verification by commit. The [V0.1 acceptance record](../acceptance-record.md) and [V0.1 Preprod manifest](../preprod/manifest-v1.json) cover the original wallet.

| Document | What it records |
|---|---|
| [Release status](release-status.md) | Release SHA, CI and replay results, audit reconciliation |
| [Acceptance record](acceptance-record-v2.md) | Validator hashes and sizes, confirmed Preprod lifecycle and migration |
| [Preprod manifest](preprod-manifest-v2.json) and [transaction evidence](preprod-evidence-v2.json) | Published identities, signed transaction hashes, and confirmation scope |
| [Requirements matrix](requirements-matrix.md) | Traceability for all 116 requirements |
| [Known limitations](known-limitations.md) | Security, operating constraints, and open Preprod gaps |
| [Operator validation](operator-validation-report.md) | Observed testnet costs and external interview status |
| [Deployment runbook](../../deploy/v2/README.md) | Runtime configuration, service roles and startup |

## Verify the release

Use Node 22.22.0, npm 10.9.4, Aiken 1.1.24, just 1.46.0, Gitleaks 8.24.3, and Yaci DevKit 0.12.0. Run these from the repository root in a fresh checkout at the SHA recorded in [release status](release-status.md).

```bash
git rev-parse HEAD
npm ci --ignore-scripts
just build
npm run build:v2
node tools/v2/check.mjs M00B
node --test verification/v2/final/M14B.test.mjs
sh release/fresh-clone-verify.sh https://github.com/Zerovant-Labs/warppact.git "$(git rev-parse HEAD)"
```

`just build` generates the blueprint M14B reads. L4 verifies the Git history, pinned artifacts, and strict Yaci devnet tests. Use the deployment runbook for the separate Preprod frontend smoke with an external provider credential.
