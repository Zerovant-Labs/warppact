# Agents and spending policies

An autonomous agent requests allowed commercial payments. Its model, runtime principal, HTTP credential, delegate signing key and script-controlled account are different identities. The gateway exposes `select`, `balance`, `permissions`, `preview`, `pay`, `status` and `receipt`, with optional merchant quote/fetch tools in MCP. It has no arbitrary business administration or unrestricted signing endpoint.

## Policy intersection

Payment authorization intersects vault, grant and merchant rules for the exact asset. Grants include ID, delegate key, optional session key, start/end, active status and finite per-payment/lifetime rules. Limits can constrain quantity plus protocol fee, use counts, day/week/month/custom windows, UTC hour spans, approval threshold, network fee, attachment ADA and collateral. Merchant IDs bind exact addresses; denied addresses are checked independently.

Period indices use UTC boundaries: days from epoch, weeks aligned to Monday, calendar months and custom anchor/length windows. A payment validity interval must fit the permitted window and allowed hours; the evaluator bounds payment interval length to 120,000 ms. Never use the browser clock as proof of expiry.

A vault supports at most two grants, three merchants, two asset rules, four windows and four hour spans per rule, eight denied addresses and 60 counters. Configuration preserves counters and grant tombstones; top-ups cannot reset historical spending. Policy JSON shape validation alone does not establish that policy semantics or required signatures pass.

## Payment lifecycle

Persist the idempotency UUID, validated intent and preview digest before requesting payment. The gateway serializes conflicting vault work, checks provider readiness, constructs a bounded transaction and uses its protected delegate signer. Unknown submission outcomes remain fenced for reconciliation. A confirmed payment and delivered resource are separate states.

Owner Configure must confirm before a new grant is effective. Revocation in progress is pending, not a completed ledger restriction. A compromised delegate can spend its legitimately allowed budget; a compromised owner can change administration within protocol rules.

[Policy evaluator](../../../on-chain/lib/v2/policy/evaluator.ts), [gateway](../../../off-chain/gateway/src/v2/index.ts), [SDK tutorial](../tutorials/agents.md), [accounting](../protocol/accounting.md).
