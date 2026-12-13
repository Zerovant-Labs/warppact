# F0 checkpoint 2 evidence

WP-PLAN-R2 H1 foundation/f0. Previous checkpoint remotely verified: bcebea47b67815e831feddb4f1ff1526091c91ad.

- Initial test-first run failed with missing V1 implementation. Review regressions reproduced 3 failing test groups; after fixes all 10 tests pass, 0 skipped.
- node --test shared/v1/tests/contract.test.mjs: exit 0; log digest 3943c4ed40a6e2a4bf4c0ad69985e00386a546384e12ae5bb16cd8a755bad097.
- just build: exit 0. Canonical TypeScript build: exit 0. Five consumer projects independently compile and execute using injected test ports.
- ABI generator: exit 0; all parameter/datum/action vectors decode through pinned Mesh; enterprise address independently matches Mesh. ABI JSON digest ca7c590adb5d2967622dbd60ac6c7222bf3838daff2a5f6a204035e17b5a60e0; fixture JSON digest 79fa9aaa368a53b3bb99cb43a73cf107f798b6565752c5a8d562fe40888a4d46.
- Root dependency lock digest 4ba1a7d9453bdbd0bc9a3628a82e455f57d7c9dac115a5f6fa6c8dfbe519fcdb. npm ci: exit 0 after fetching a missing cached package; offline attempt correctly failed ENOTCACHED.
- Chrome isolated context: actual fixture heading/main, principal 100000000 and spendable 25000000. Desktop width 1200 observed. Mobile emulation actual width=375, document scrollWidth=375, reduced motion; zero console warnings/errors and both file/script loads HTTP-equivalent 200. Screenshot inspected. No production wallet/chain UI claim.
- Independent review: all five findings fixed and local boundary cases independently rerun. Create public parameters, full 16KiB receipt, closed Pay, bounded Create sum and valid live genesis/funding checks verified.

Checkpoint 1 strict local lifecycle remains passing evidence; no validator or sample-transaction code changed in this checkpoint. Fresh final-head strict acceptance remains required.
