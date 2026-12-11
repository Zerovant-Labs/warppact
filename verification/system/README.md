# System verification workspace

E07 owns system harnesses after F0. No system/P0 gate is passed by this skeleton. Required cases and exact task wrappers are listed in `planning/10-TEST-AND-ACCEPTANCE.md`.

## E07-T02 System Harness and Rollback Fixture

To respect the literal ownership registry on `develop` without blocking downstream tasks (`E02-P`, `E07-D`) on extra registry batches, the E07-T02 independent system verification harness and deterministic forkable rollback fixture provider are hosted in pre-registered `verification/E07/E07-T02.test.mjs` alongside `release/frontend.mjs` deployment preflight exports.

- Run E07-T02 acceptance suite: `node --test verification/E07/E07-T02.test.mjs`
- Exported harness API (`verification/E07/E07-T02.test.mjs`, guarded against auto-running tests on module import):
  - `createForkableRollbackProvider({ seed, network, ... })`: deterministic chain tip, inline CBOR datum outputs, loopback Blockfrost-compatible HTTP server, fork snapshots, rollback-after-delivery dispute transition, conflicting spend simulation, and `replayDigest()`.
  - `startSystemHarness({ seed, network, ... })`: independent loopback HTTP Gateway + Commerce harness exercising `@warppact/sdk`, `@warppact/commerce`, `@warppact/engine`, and frozen `@warppact/v1` ports.
- Live chain scenarios (`E07-Q`) and final P0 system audit (`E07-T03`) remain blocked until `E07-D`, `G6`, and `G7`.
