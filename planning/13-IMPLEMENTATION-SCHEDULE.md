# Event clock and critical path

Coding period 10 Dec 12:00 UTC to 13 Dec 18:00 UTC, 78 hours. Planning is pre-event; all gates below were still ahead on the planning clock. Final review records the clock reading and remaining time in [15](15-PLAN-VALIDATION.md). Start dates never move when an upstream task slips.

|Event hour|Milestone|UTC month-day time|IST month-day time|Exit / owner|
|---|---|---|---|---|
|H0|G0 opens|12-10 12:00|12-10 17:30|Lead checks eligibility and creates original scaffold/public repository; G0 evidence by H1.|
|H1|G0 target|12-10 13:00|12-10 18:30|Lead verifies only generated origin and starts serialized F0.|
|H5|F0|12-10 17:00|12-10 22:30|Merged typed contracts, fixture tests, pinned root lock, verified strict local baseline, seven writers released.|
|H6|CI0 / decision checkpoint|12-10 18:00|12-10 23:30|Strict CI pipeline; initial library pairing and script payer strategy, probe slot and funding checks.|
|H8|Compatibility cutoff (profile)|12-10 20:00|12-11 01:30|E01-T01 compiles identity predicate; E03-T01 records supported/unsupported profile and hook evidence.|
|H12|Overnight handoff|12-11 00:00|12-11 05:30|First night shift / private kickoff acknowledgement check (form already closed at 23:59 UTC).|
|H24|G1|12-11 12:00|12-11 17:30|Merged E01-T03 ABI and golden bytes; E07-D and engine real integration proceed.|
|H24|G3|12-11 12:00|12-11 17:30|E04-T01 authenticated gateway, durable store and injected merchant fixture pass contract tests. E05 and E06 can integrate supported gateway routes.|
|H26|Deployment|12-11 14:00|12-11 19:30|E07-D publishes verified Preprod manifest.|
|H29|Payer seam|12-11 17:00|12-11 22:30|E02-P available for real script-funded /verify before full G2.|
|H32|Probe decision|12-11 20:00|12-12 01:30|E03-P records real verdict/fallback. Bound self-host evaluation to available validated adapter.|
|H36|G2|12-12 00:00|12-12 05:30|E02-T03 real owner, delegate, independent recovery. Commerce and gateway chain integration proceed.|
|H40|Real wallet in gateway|12-12 04:00|12-12 09:30|E04-T02 real chain, persistence, fixture commerce boundary.|
|H42|G4|12-12 06:00|12-12 11:30|E03-T03 real x402 Preprod settle + delivery. Gateway may integrate actual merchant.|
|H47|G5|12-12 11:00|12-12 16:30|E04-T03 live route unblocks SDK and UI together.|
|H52|G6|12-12 16:00|12-12 21:30|E05-T03 real stdio MCP purchase.|
|H54|G7|12-12 18:00|12-12 23:30|E06-T03 live console, confirmed revoke and recovery; product integration target.|
|H60|Mandatory-feature audit|12-13 00:00|12-13 05:30|E07-T03 all P0 findings/acceptance or explicit incompleteness. End feature implementation.|
|H66|G8 / freeze|12-13 06:00|12-13 11:30|E07-R independently verified candidate. Freeze final 12 hours.|
|H74|Lead final replay|12-13 14:00|12-13 19:30|Check final merged main candidate, review CI, costs, documentation and form.|
|H76|G9 / submission-ready|12-13 16:00|12-13 21:30|Verified exact SHA in public main; submit immediately when ready, allow two-hour contingency.|
|H78|Submission deadline|12-13 18:00|12-13 23:30|Submission acknowledged strictly before cutoff. Do not schedule the form action for cutoff.|

Kickoff closes Dec 10 23:59 UTC = Dec 11 05:29 IST (H11:59); submit well before the overnight checkpoint. For every gate record actual merged commit, version, digest, evidence and next consumer in [integration ledger procedure](09-INTEGRATION-AND-GIT.md); schedules are targets only. Use the [task graph](07-DEPENDENCIES-AND-OWNERSHIP.md) for exact predecessors and per-increment windows.

The longest planned release chain runs G0 → F0 → E01 library/validator/G1 → E07 deployment → E02 payer seam/G2 → E03 script-funded G4 plus E04-T02 (after G3/G2) → actual gateway/G5 → parallel SDK/G6 and console/G7 → independent pre-RC acceptance → G8 → fresh main SHA/G9. Profile and library probes start in the first F0 increment. Reserve H32–H36 for compatibility triage, H36–H42 for inclusion, operator approval and bounded settlement, H54–H60 for integrated retests, H60–H66 for RC replay. H66–H78 allows release-critical repairs and rerun of affected gates only. If branch reviews or Preprod confirmation overrun a window, escalate immediately, keep evidence of what passed and hold dependent gates. No optional work is scheduled.

Assume two active workspaces on H1, three on H2 and two on H3, one human merge authority with scheduled sleep/coverage and an external provider quota shared across hosts. Verify these assumptions before launch. Batch reviews around gate windows and allow one end-to-end purchase per account at a time. Reuse one source record and canonical fixtures, read only task-local dependencies on resume, checkpoint each meaningful change. Reserve model/provider capacity for E01, E02, E03 and independent E07 verification. If concurrency or human coverage is lower, use [host fallback](08-HOST-EXECUTION-MATRIX.md), defer UI polish and record deadline risk; security, real commerce evidence and strict tests retain their pass criteria.
