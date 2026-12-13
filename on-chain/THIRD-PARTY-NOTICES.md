# On-chain third-party notices

The WarpPact account validator (`validators/account.ak`, `lib/warppact/`) composes code from the following upstream Aiken packages. They are resolved by `aiken.toml` / `aiken.lock` at the pinned tags and fetched into the ignored `build/packages/` directory; they are not copied into this repository.

| Package | Pinned version | Upstream source | License |
|---|---|---|---|
| input-output-hk/contracts-library-aiken (ContractsLibrary) | v0.2.0, commit 14845802e638f57c1a241a667fcc3fda1ba042fe | https://github.com/input-output-hk/contracts-library-aiken | Apache-2.0 |
| aiken-lang/stdlib | v4.0.0 | https://github.com/aiken-lang/stdlib | Apache-2.0 |

ContractsLibrary call sites in the deployed account script:

- `contracts_library/event_triggered/vault_nft.validate` — Create mint authorization and singleton quantity, `lib/warppact/identity.ak` (`validate_create`).
- `contracts_library/event_triggered/vault_nft.nft_of` — singleton marker resolution on every account output/input, `lib/warppact/identity.ak` (`account_state`).
- `contracts_library/smart_wallet/mint.validate_burn` — Destroy negative singleton, `lib/warppact/identity.ak` (`validate_destroy`).
- `contracts_library/event_triggered/types.VaultNftParams` — authority set to the owner verification key credential.

ContractsLibrary is pre-release (beta) and, per its own documentation, not audited. Its upstream tests cover the library predicates in isolation; they do not cover this composition. WarpPact's own seed, marker name, address, datum, Close/Destroy pairing and accounting checks are team-authored and tested in `lib/warppact/*.test.ak` and `validators/account.ak`.

Apache License 2.0: https://www.apache.org/licenses/LICENSE-2.0. The full license text ships with each upstream package (`LICENSE`).
