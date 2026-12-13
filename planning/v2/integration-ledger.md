# integration ledger

Lead only. Task | base | dependency digests | branch | review | merge SHA | evidence | status.

[Lead approval recorded](decisions/M00-approval.md) • M00 acceptance pending.

## Local M00 update

Lead authorized a local timing override at planning snapshot ee71b81 for foundation and eight provisional refs only. Local TypeScript, fixtures and register checks passed. No submitted identity, post-event integration clearance, external compatibility proof, lead signature or worker release implied. Registry is uncompiled. Resolve remaining dependency and wire pins before acceptance. [Transfer and review](FRIEND.md).

## M00B lead acceptance (2026-12-13T07:33Z)

- Task: `M00B` | Base: `feedcaf25232e6d0b8cbe89048947c40f79c8aa5` (ancestor `main` `78c204ce7cb679c16e2fcbf78b260cc6dc554024` via PR #87, `develop` `2d7cf99f87367ba044761a038c53afd94f2a313b`)
- Verification: `node tools/v2/check.mjs M00B` passed, `npm ci --ignore-scripts` clean (`336` packages), `tsc --noEmit --strict --target es2022 --module nodenext shared/v2/index.ts` exited `0`, `spec/v2/MANIFEST.sha256` and `planning/v2/SHA256SUMS` matched before acceptance seal.
- Lead disposition: Wave 1 isolated fixture tasks (`W01/M03A`, `W02/M04A`, `W03/M02A`, `W04/M07A`, `W05/M05A`, `W06/M08A`, `W09/M13A`, `W10/M01A`) released (`2026-12-13T07:31Z`). L2 devnet execution held until gate verification (`M03`/`M04`/`M05`/`M06`/`M07`).

M00B ACCEPTED FOR FIRST WAVE
