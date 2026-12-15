# Security and recovery model

WarpPact V2 is unaudited prototype software. Mainnet is unsupported. [Known limitations](../../release/v2/known-limitations.md) and [security reporting](../../SECURITY.md) remain authoritative disclosures; local tests are not an external security audit.

## Trust boundaries

| Boundary | Enforcement and assumptions |
|---|---|
| Ledger | Authenticated state marker, value conservation, policy/counters, owner/delegate signatures and time constraints |
| Owner wallet | Holds owner signing authority; never sends owner private keys to gateway or web server |
| Delegate keystore | Gateway-controlled, encrypted local signing material; only bounded transaction construction is exposed |
| Organization API | Tenant/member/credential authorization and projections; database roles do not sign transactions |
| Gateway store | Idempotency, durable signed-attempt fences, FIFO/concurrency routing and reservations |
| Provider / observer | Network identity, canonical readback, confirmation depth and disagreement/staleness checks |
| Merchant / facilitator | Quote/payload verification and delivery; remote content and success claims are untrusted until checked |

V2's encrypted keystore/pool is different from the historical V0.1 signer IPC deployment. Do not assume a V0.1 process-isolation guarantee applies to V2. Owner compromise defeats ordinary delegated restrictions. A compromised agent may exhaust permitted authority. An attestor compromise can issue entitlements within its funded reward pool; it cannot authorize owner treasury administration.

## Defensive properties

Owner-only recovery, bounded lifetime/per-payment debit, exact asset/recipient enforcement, non-expanding delegate authority, confirmed expiry/revocation, independent accounts, conservation, fee/collateral ceilings, duplicate-request fencing and rollback-aware delivery are checked across validator and off-chain suites. [Requirements matrix](../../release/v2/requirements-matrix.md) identifies actual verification scope. Invariants documented in planning are intended requirements until matched to evidence.

Store bearer tokens, HMAC keys, provider credentials, encrypted delegate keystores and sealing keys outside git. Use restricted files/directories and secret mounts. A credential is never an on-chain authority. Do not send agent credentials to merchant owner-receipt endpoints, log signed payloads/secrets, or permit merchant text to issue agent instructions.

Single-source, stale, mismatched or unknown chain state must block financial execution. Local health can be green while provider readiness is false. A submitted revocation is pending until sufficiently confirmed. Keep ambiguous signed operations fenced across restarts; a stale database restore can otherwise permit duplicate commercial attempts.

## Recovery prerequisites

Gateway-off owner withdrawal/close requires the owner quorum, authenticated current state, correct script/parameters, an independent synced provider, fee/collateral inputs and usable minimum-output value. Delayed recovery additionally requires previously configured recovery owners and elapsed ledger time. Missing owner keys with no viable recovery quorum means funds may be inaccessible; no seed recovery or universal rescue service exists.

Use the [operational recovery guide](operations/recovery.md). Gateway-off Withdraw/Close are verified on Preprod; every recovery variant is not separately live verified. Public TLS termination, automated backup drills and external monitoring are not completed production controls in this prototype.

The web node-submit relay accepts already signed CBOR and forwards it to the configured node under web Host/Origin checks; it does not itself prove owner authorization. It has no signing key and is not exposed by the agent gateway or MCP. Limit this prototype web service to its documented local deployment boundary.
