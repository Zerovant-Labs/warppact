# F0 rollback fixture correction

Plan 05 requires rollback to reopen reconciliation. A new regression reproduced an inconsistency: the disputed receipt retained a confirmed operation. The fixture now returns reconciliation_required / RECONCILE_REQUIRED with delivery disputed, preserving original opId, txId, resource bytes and disabled retry. The published fixture includes the same rollbackOperation vector, asserted by conformance tests.

Test-first failure: logs/f0-rollback-red.log, 10 pass/1 fail (confirmed vs reconciliation_required). After the minimal fix, the combined foundation suite passes 15 tests, 0 skipped; logs/f0-rollback-green.log SHA-256 748e6e18c3f44e142d8300dfd36a8cb48e75bac05c380cf39938bbb472c6e312. Independent review reran rollback/active/timeout cases and found no blocker.

The earlier proposed head 8bc1b32ce9d9913d3adfd87e6526022cd76fb638 passed clean GitHub-clone acceptance, including actual strict Yaci lifecycle (10/10 off-chain tests), 14 foundation checks, 7 Aiken checks, clean status, artifact/import/ownership and secret checks. Raw log /private/tmp/warppact-f0-acceptance-35w6zhh6/acceptance.log SHA-256 e0137cbb891bedcf043d9c3a0a8c72539eaeca1af3a528d93a8cb6f2259fb4c3. That result is historical; the revised head must receive its own complete acceptance before the PR opens.

Current manifest digest fff1844d1c17c7554490e4b8b0568e28d686d804db8426561b91e57d763ba1d9; fixture digest 37c5a774265841d3c3b2176c7c451c8d647960bf1baa13864c9754a8d6d063e9; ABI digest ca7c590adb5d2967622dbd60ac6c7222bf3838daff2a5f6a204035e17b5a60e0. Dependency locks and ABI bytes are unchanged by this fix.
