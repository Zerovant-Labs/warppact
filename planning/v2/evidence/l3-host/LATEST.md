# Latest operator status

## Phase 2 update

The operator synced to `80f62733a2dcba31f1b7f4bcced90b5c1dd0e2ca` after the
Lead merged PR #88 and the contract shrink. Pinned dependencies, `aiken build`
and `npm run build:v2` passed. The compiled guard hash matches
`4b5269970ac874320bbb889182bb37992995b13b9fb8ece5a66e8003` exactly.
Core and governance registry sizes are now 15,383 and 15,864 bytes; actual
parameterized publication still requires a passing transaction preview.

The Blockfrost.io plus Koios live probe passed: `ok`, `genesisMatch`, tip and
UTxO agreement, and `writeAllowed` were all true. The credential stays in its
local 0600 file and was not printed or committed.

The preliminary normal-key funding transaction
`ca33cd8d567af889ad60263e0fbeaeec2d0bdcaee28af8fb6818d86dd26b6424`
was submitted after human approval and reconciled at depth 26 on both sources,
without resubmission. The guard publication
`68b8563514a769441d896c3423eeb7e42f7cebebde2254e9e80d38deb99117c3`
was separately approved and confirmed at depth three on both sources. Its
reference output is index 0, holding 32,156,910 lovelace at the sponsor address.
The publication fee was 485,293 lovelace. The next registration preview stopped
before construction when provider tips diverged by 31 slots; the write guard
was retained.

Actual Koios confirmation requests revealed an unsupported `_outputs` flag,
missing top-level validity, and nested output addresses. The operator-local
compatibility wrapper uses supported request fields, copies actual output
addresses, and derives validity only from Koios's included CBOR after matching
transaction hash and inclusion block. Four focused tests passed. Application
files are unchanged. Raw diagnostics and independent confirmations are under
`runs/live-preprod/`. Lead was notified on PR #89. See
[live run instructions](LIVE-DRILL.md) and `runs/phase2-80f6273/M02-live.json`.

The gateway work still awaits the new usable integration described in the
latest partner handoff. Its old health response must not be treated as
financial readiness. The historical findings below retain their older source
attribution.

## Historical first handoff

Follow-up source: `b7cf6cda50f889d87c8a5a1e02c47e509ca95193`.
M13B is now accepted in the Lead ledger at merge
`34f1d2447877eef06ac3284e950006aea962ba8b`.
This resolves the initial L3-01 hold. The earlier root `status.json`, screenshots
and command logs retain their original `79df633` source attribution.

The new native build passed. All five host-compatible M13B tests passed,
including Aiken owner transaction construction and Chromium. The Compose
alignment test was explicitly excluded. Local test doubles are not Preprod
settlement proof.

Direct native process diagnostics produced these actual results:

| Service | Result |
| --- | --- |
| Observer | HTTP 200; read-only Koios configuration. Readiness returned ready true, but dual-observer write readiness was not established. |
| API | HTTP 200 using a separate persistent SQLite file. No PostgreSQL connection was made. |
| Gateway | Exited 1 with INVALID; no health listener. |
| Merchant | HTTP 200 with x402-self-hosted profile. No settlement or resource purchase was requested. |
| Web | HTTP 200. Health claimed ready true while its own upstream report marked gateway reachable false. This value cannot be used as full-stack readiness evidence. |
| Static site | HTTP 200 from Python's native loopback HTTP server. No nginx security or deployment parity is claimed. |
| PostgreSQL | Not installed or started; actual API PostgreSQL wiring remains unresolved. |

All diagnostic processes were stopped. The diagnostic made zero financial
requests and did not use owner or delegate keys. The gateway failure prevents
full-stack acceptance even when other health URLs return 200.

See [native process output](runs/b7cf6cd/native-services.json),
[accepted source and checks](runs/b7cf6cd/acceptance-and-checks.json),
[M13B test output](runs/b7cf6cd/m13b-host-tests.txt), and
[build output](runs/b7cf6cd/build-v2.txt).

The core registry remains 27,360 bytes and governance 21,800 bytes in this
accepted source. The awaited shrink/publication patches and a working second
provider are still required before live smart-account transactions. The live
M02/M06/M07/M10/M13 drills, USDM availability, interviews and submission remain
NOT_RUN or unverified as described in the initial handoff. No financial gate
was closed by the host process diagnostics.

The real key-wallet provisioning is complete: transaction
`e4a92d7b7b81d8b7c18db8d06aea62390f9d9c0837338b97add164c1823cf0cc`
was observed at depth four, with all 11 UTxOs and conservation verified.
These outputs are ready for the later, separately gated smart-account drill.

Lead actions now: fix the gateway CLI, land deployable validator artifacts,
resolve the intended database runtime, verify a working second provider, and
review the misleading empty-state and health-ready labels. The operator can
resume from the existing keys, funding proofs and accepted source without
creating another funding transaction.
