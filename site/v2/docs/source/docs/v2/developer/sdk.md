# TypeScript SDK

The private workspace package exports V2 through `@warppact/sdk/v2`. It re-exports codecs, verbs, commerce, client, recovery, local MCP, remote MCP and CLI. Do not install an assumed public registry version. Node 22.22.0 can run the checked-in TypeScript sources; package imports require workspace builds.

```sh
npm ci --ignore-scripts
(cd on-chain && aiken build)
npm run build
npm run build:v2
```

## Agent client

```js
import {createClientV2, loadCliEnvConfig} from '@warppact/sdk/v2';
const client = createClientV2(loadCliEnvConfig(process.env));
const base = {network: process.env.DOC_NETWORK,
              org: process.env.DOC_ORG, account: process.env.DOC_ACCOUNT};
const permissions = await client.permissions(base);
const balance = await client.balance(base);
```

Supply `WP_GATEWAY_URL` or `WP_GATEWAY_PORT`, and `WP_AGENT_TOKEN_FILE` pointing to an existing mode-0600 credential. `WP_TOKEN_FILE` takes precedence if set. This example's `DOC_*` variables are caller inputs, not runtime configuration recognized by the service. A complete persisted-intent payment flow is in [agent tutorial](../tutorials/agents.md).

`createClientV2` accepts `baseUrl`, `token`, optional `allowLoopbackHttp`, read/write timeouts, read retry limits/delay, injected `fetchFn`, `commerceTimeoutMs` and `commerceAccessToken`. HTTPS is required outside allowed loopback. Default read timeout is 30 seconds, write timeout 120 seconds; reads can retry `STALE`/`UNKNOWN`. Do not automatically create new payment keys on a transport error.

## Interface groups and authority

| Group | Implemented SDK surface | Meaning |
|---|---|---|
| Top-level / payments | select, balance, permissions, preview, pay, status, receipt, waitForOperation, intentDigest | Scoped gateway payment operations |
| orgs / vaults | enroll, health, members, pages, register, rotateOwners, projections | Human metadata/session API; registration/rotation records do not sign |
| agents | list, register, provision, rotate, rotateVaultCredential, updateStatus, authorize | Identity and credential lifecycle; authorize derives scope |
| merchants | list, register, updateMetadata, commerce | Registry metadata and protocol client |
| policies | list, recordSnapshot, permissions, proposeConfigure, computeFee, computeDebit | Read/record/propose and pure calculations |
| treasury | list, listExpenses, createExpense, recordJournalLegs, proposeAllocate | Projection/expense/proposal calls; no arbitrary agent allocation |
| payroll | listLocks, upsertLock, computeVestedAt, computeClaimableAt | Metadata and pure vesting calculations |
| rewards | listPools, upsertPool, validateRedemption | Metadata and preview validation |
| governance | list/create proposals, castVote, executeProposal, cancelProposal, computeProposalDigest | Organization coordination, not automatic ledger submission |
| analytics / reports | overview, summary, journalJson, journalCsv, exportPage | Read/export projections |
| recovery | verifyDeploymentManifest, verifyAccountManifest, buildPlan, createDirectSession | Local owner-controlled planning/direct-node interfaces |

See [generated exact interfaces and export inventory](interfaces.md) for signatures, nested names and source locations.

## Current integration gaps

The client has a single base URL. Use separate instances for gateway and organization API origins with the correct credentials. It does not dynamically route all groups to separate services.

`EXTENDED_PAGES_V2` includes payroll, campaigns, governance, commerce, activity and developer; the current organization runtime registers only `HUMAN_PAGES`. SDK calls to those extended page URLs (including payroll/reward metadata helpers) receive `ABSENT` rather than create financial state. `analytics.summary` reads the registered `/analytics` organization page, while `overview` reads `/overview`. These exposed methods are not proof of an operational end-to-end product. Use source modules/adapters for payroll/reward financial operations and keep the gap visible.

Errors are `WarpPactV2Error` with `code`, `op`, `retryable` and optional `intentKey`. `waitForOperation` can time out returning the last state; check `status` and delivery. `reconciliation-required` requires status observation, not a second payment. [API reference](../api/reference.md) defines statuses and errors.
