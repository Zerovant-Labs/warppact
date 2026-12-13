# Organizations and financial identities

An organization groups vaults, members, agents, merchants, proposals and financial projections under `(network genesis digest, organization UUID)`. It is a database tenant, not a Cardano signing identity. Enrollment creates the organization and active owner membership; it does not mint a vault.

## Human roles

| Role | Implemented responsibility |
|---|---|
| `owner` | All organization permissions |
| `treasury_admin` | Vault metadata and proposal creation, treasury/expense/report reads |
| `finance` | Proposal voting, financial reads and report export |
| `department_manager` | Read/manage expenses for assigned vaults |
| `developer` | Agent registration, provisioning, rotation and activation; developer tools |
| `operator` | Agent suspension/resume/revocation, jobs and health |
| `auditor` | Read-only financial, agent, job and export access |

The exact [role matrix](../../../off-chain/org/src/base/rbac.ts) controls each call. An invited, suspended or revoked member lacks active member authority. A department assignment limits applicable vault access. A finance role does not manufacture an owner signature.

## Agent identity

The financial identity connects a principal UUID, vault, on-chain grant, signing key hash, allowed wallet verbs, status and credential expiry. Registration and provisioning are separate. Credentials use the `wp2` bearer format and are derived/verified with a pepper; they are not on-chain signing keys. Human sessions use `wph2`, internal relays `wps2`.

Agent lifecycle: `registered → provisioned → active`, with suspension, revocation and retirement transitions. Rotation replaces a credential and can record a new key hash, but the corresponding on-chain mandate must still be authorized by owners. Status changes in the organization store do not retroactively revoke a transaction already on chain.

Source: [credentials](../../../off-chain/org/src/base/credentials.ts), [tenant SQLite driver](../../../off-chain/org/src/base/sqlite-driver.ts), [API reference](../api/reference.md). [Onboarding diagram](../architecture.md#organization-onboarding).
