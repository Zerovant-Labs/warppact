# Ownership and artifact controls

WP-PLAN-R2 plan 07 defines the partition. policy.mjs implements its priority, registry.json inventories every source path, and scaffoldPaths bounds the residual lead allocation to original scaffold paths. New unmapped paths fail. Nested package.json files remain lead-owned. Future additions within a defined owner directory use that partition and need the lead to refresh the literal registry before acceptance.

Run `node tools/ownership/check.mjs --staged --owner E03` on the approved E03 branch. PR mode is `node tools/ownership/check.mjs --base origin/develop --head HEAD --owner E03`; base/head diff treats renames as deletion plus addition. The owner must match the registered branch. F0 alone may use `--owner lead --foundation` on foundation/f0 to apply the serialized initial-writer entitlement to assigned paths. This does not assign new unowned paths.

`node --test tools/ownership/check.test.mjs` creates an isolated temporary Git repository, proves owned source accepted, nested dependency rejected and unknown path rejected, and exercises PR mode. It does not stage or change the competition index.

`node tools/ownership/inventory.mjs` refreshes the literal registry after a reviewed path addition. `node tools/ownership/check.mjs --inventory` detects missing assignments. `node tools/ownership/imports.mjs` checks static/dynamic TypeScript imports, dependency directions, fixture isolation and canonical declarations for the shipped workspaces. CI0 must run trusted base versions of ownership tools and registry for executor PRs, derive the owner from the registered branch, and require a separately reviewed lead change for modifications to these controls. A checker selected from an untrusted PR is not a security boundary.

Generate the SHA-256 manifest with `node tools/ownership/artifacts.mjs --write` only after the lead reviews schema/fixture/dependency changes. `--check` verifies exact source, fixture and both lock bytes; its output includes the manifest digest. This is an ABI/fixture manifest, not a deployed Plutus script identity.

CI0 is pending E07. The local strict foundation runner remains the bootstrap gate. No GitHub branch protections, required check or merge authorization is asserted by these files.

Feature writers should request the lead inventory update with their first new-path PR before the strict integration gate. Their task-local tests can run independently; registry ownership remains with the lead. Root clean removes the new workspace build outputs as well as the original component artifacts; it leaves root dependency installation available.

`writers.json` lists trusted writer identities. It names the canonical repository and each approved fork by numeric GitHub repository ID, with the fork owner's numeric user ID and the exact branches that fork may use, each mapped to its executor. CI0 must read it from the trusted base (never from the PR head). It must reject a pull request whose head repository, author or branch is not listed, and must require the listed executor to equal the owner that `policy.mjs` derives from the branch. Only the lead changes it, by a reviewed PR. The current entry, approved by the technical lead, authorizes `Dimank92/warppact` for `feat/e06-web-wallet` (E06) and `feat/e07-verification-release` (E07) only.
