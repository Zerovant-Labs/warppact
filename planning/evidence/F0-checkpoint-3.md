# F0 checkpoint 3 evidence

WP-PLAN-R2 H1 foundation/f0; prior remotely verified head 1595292a79fffa1d202e98095d75656dfbb08cb0.

- npm ci from a lock regenerated in an empty manifest-only workspace: exit 0; Node22.22.0/npm10.9.4 explicitly selected. 442 lock records; every registry package has resolved tarball and integrity. Earlier locks inherited incomplete installed-tree metadata and are superseded by this checkpoint.
- npm run build --workspace @warppact/v1 and npm run build:packages: exit 0 for all five skeletons.
- node --test shared/v1/tests/contract.test.mjs tools/ownership/check.test.mjs tools/ownership/operator.test.mjs: exit 0, 14 pass, 0 skip. Log logs/f0-foundation-checks.log SHA-256 10423100b006187e0df3f6fb86f6d3975a225bd386943bdb58c21af5df575323.
- Ownership tests exercise real isolated index and PR diffs: E03 source accepted; nested dependency manifest rejected; unassigned path rejected. Competition index untouched by tests.
- Inventory: 148 source paths assigned exactly once. Import boundaries: 15 source files accepted. V1 artifact/lock check: 30 file hashes verified.
- just build: exit 0 with shared+five-package recipes wired into the generated aggregate.
- Root dependency lock SHA-256 ead669a77b153ec525c14b599aeb0c36aea4a8e538bb22d7d07ea20611cef7bf. Aiken lock SHA-256 8913d28251013ccbd2c62bfcfafd47ed53647135e23151b368971f72891ab05b. Manifest SHA-256 08116aaf2eeca081cf2eac5255bb0864c58a99441d2a031430759860ef635346.
- ABI fixture SHA-256 ca7c590adb5d2967622dbd60ac6c7222bf3838daff2a5f6a204035e17b5a60e0. Consumer fixture SHA-256 79fa9aaa368a53b3bb99cb43a73cf107f798b6565752c5a8d562fe40888a4d46.
- Final-lock npm audit exit 1: unchanged inventory of 2 critical,7 high,9 moderate. Dated independent reachability triage in planning/decisions/F0-dependencies.md; no audit-clean claim.
- .env.example values all blank; secret/runtime/artifact ignores in place. All five skeletons refuse live startup even after valid provider health, until actual owning implementations exist. Root clean now removes their build outputs; original scaffold recipes remain.

Checkpoint 1 local strict lifecycle evidence is preserved. After this checkpoint is committed and pushed, the exact candidate head must pass npm ci, 10 V1 tests, just build, strict just test, artifact/ownership/import checks, git diff --exit-code and clean status in a fresh checkout. Final exact-head logs/digests are attached to the foundation PR; F0 remains unaccepted until lead review/merge and integrated verification. No feature branches/writers are released.
