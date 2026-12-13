# Financial authority and operational trust

Owner device and signature may administer and liquidate an entire account. A delegate key authorizes restricted Pay, even outside the gateway. A bearer token authenticates a runtime to a limited HTTP principal. Merchant/facilitator statements, model output, indexers and browser state carry no mandate authority. A compromised delegate can use its full permitted allowance. Loss of the owner key can permanently strand funds. Confirmation is probabilistic. A merchant can withhold useful service after payment.

|Invariant|Enforcement and owner|Acceptance case / gate|
|---|---|---|
|WP-01 Owner admin and recovery|owner required signer, owner payout and bound seed (E01)|`owner_only` / G1|
|WP-02 Delegate role|Pay exclusively, active delegate witness (E01)|`delegate_only` / G1|
|WP-03 Fixed total|cumulative spent ≤ non-increasing ceiling (E01)|`lifetime_limit` / G1|
|WP-04 Per-payment cap|positive exact amount ≤ cap (E01)|`cap_bounds` / G1|
|WP-05 Recipient and asset|unique exact ADA output and exact full address (E01)|`fixed_output` / G1|
|WP-06 Non-expansion|only owner sets grant, no spent reset (E01)|`no_self_grant` / G1|
|WP-07 Expiry and revoke|finite upper bound before expiry, enabled flag, canonical input (E01)|`revoked_expired` / G1|
|WP-08 Independent recovery|owner Close path + local service, independent provider (E02)|`offline_gateway_recovery` / G2|
|WP-09 Account isolation|instance-specific seed, hash and unique marker (E01)|`distinct_instances` / G1|
|WP-10 Conservation|exact principal delta, reserve, seq and mint/burn (E01)|`value_conservation` / G1|
|WP-11 Operating costs|fixed principal delta on-chain, bounded signer fee/collateral and limited sponsor float (E02)|`cost_separation` / G2|
|WP-12 Duplicate/ambiguous|unique durable intent, tx binding, pre-broadcast commit (E04)|`ambiguous_restart` / G5|
|WP-13 Concurrent spends|one authentic input and per-account reservation (E04)|`concurrent_limit` / G5|
|WP-14 Ledger authority|direct validator rejection without gateway preflight (E01)|`ledger_policy` / G1|
|WP-15 Secret containment|process/OS boundaries, redaction, token scope (E05)|`redacted_mcp` / G6|
|WP-16 Payment vs delivery|independent merchant records, canonical chain observations (E04)|`rollback_receipt` / G5|

Issue cryptographically random tokens out of band, store only keyed hashes and principal/account/scopes, use constant-time comparison and revoke/rotate without changing principal identity. Return only account-scoped results. Run MCP and agent as an unprivileged OS identity that cannot read delegate/owner files, IPC socket, SQLite files, provider project ID or service environment. The signer reads a protected test key from an OS-protected file and binds an authenticated local peer. It decodes the proposed signed-body intent before permitting the one allowed Pay operation. Never expose a generic sign-bytes RPC, network URL override or owner capability. Fee payer is separately funded from principal and inaccessible to agent tools. On compromise revoke token, pause signer and confirm owner revoke; report effective slot.

Merchant quotes and resource text may contain model instructions. Deterministic resource registry, address/asset/amount caps, token scopes and ledger constraints apply regardless of content. Restrict egress to configured endpoints, origin-check loopback interfaces, reject redirect chains and private-address substitutions. Test invalid quotes and declared error conditions on team-owned services. Use authenticated, short-lived browser pairing for owner activity; a local operator session has narrower visibility than the signer process. Browser wallet must display/approve owner tx after checking body; do not sign an altered or stale preview.

Minimize persisted sensitive material: store only needed signed attempts in mode-0600 local database under mode-0700 directory on encrypted volume. Restrict WAL/backups likewise. Keys never enter DB. Retain signed bytes only while settlement/reconciliation requires them; retain hash, canonical points and audit references after expiry. Never record bearer tokens, cookies, full signed CBOR, raw env or wallet witness payload in evidence. Use a dedicated temporary devnet or authorized test account for negative cases. E07 independently inspects release artifact, dependency licenses, secret scans and ledger results.

See [protocol](04-FINANCIAL-PROTOCOL.md) for authority limits, [interface contract](05-INTERFACES.md) for idempotency and [verification matrix](10-TEST-AND-ACCEPTANCE.md) for trigger and evidence.
