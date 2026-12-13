# Web console integration

The console is a human owner/member interface. The server builds unsigned core owner actions, assembles matching CIP-30 witnesses, proxies selected authenticated reads and forwards supplied signed CBOR to a configured node. The node relay does not sign or prove owner authorization itself; ledger validation is authoritative. This relay is separate from the agent gateway and absent from MCP tools.

| Route | Catalog label | Declared focus (not a completion claim) |
|---|---|---|
| `/v2/overview` | Overview | Confirmed balances and utilization charts separated from pending work. |
| `/v2/treasury` | Treasury | Department allocations and categorized organization expenses. |
| `/v2/vaults` | Vaults | Vault manifests, multi-wallet selection, creation wizard, fund, withdraw, and close. |
| `/v2/agents` | Agents | Agent credential registry lifecycle, provisioning, suspension, and atomic rotation. |
| `/v2/policies` | Policies | Settings editor, grant updates preserving counters, revocation, and exact browser preview. |
| `/v2/commerce` | Commerce | Payment intent builder, x402 terms verification, and direct or merchant purchases. |
| `/v2/merchants` | Merchants | Approved merchant allowlist, denied addresses, and merchant-specific limits. |
| `/v2/payroll` | Payroll | Vesting lock schedules, cliff tracking, and beneficiary claim execution. |
| `/v2/campaigns` | Campaigns | Campaign reward pools, attested redemptions, and nullifier revocation. |
| `/v2/governance` | Governance | Multisig proposals, distinct quorum votes, and delayed recovery approvals. |
| `/v2/analytics` | Analytics | Canonical ledger journal aggregation and period utilization visualizations. |
| `/v2/activity` | Activity | Operation lifecycle, verified receipts, and Cardano network explorer links. |
| `/v2/developer` | Developer | SDK verbs, CLI usage, scoped stdio MCP, and remote OAuth PKCE metadata. |
| `/v2/reports` | Reports | Canonical journal CSV and JSON exports with full fee, collateral, and provenance fields. |
| `/v2/security` | Security | Independent gateway-off owner recovery builder link and emergency vault pause. |
| `/v2/settings` | Settings | Organization self-enrollment, member RBAC matrix, and billing tier selection. |

The catalog describes intended page focus. Actual browser mutation wiring includes vault creation/funding/withdrawal/close, policy configuration/revocation, receipt activity, recovery and settings enrollment. Secondary tabs remain view/bootstrap scoped where noted in [release limitations](../../../release/v2/known-limitations.md). Payroll/campaign labels do not establish working organization page APIs. A local browser test is not a live CIP-30 Preprod session.

Use [API reference](../api/reference.md) for exact same-origin proxy allowlists, session-cookie handling, owner proof routes and submission side effects. Sessions are HttpOnly/SameSite=Strict; callers still need correct upstream authority and actual wallet signatures. No owner secret is accepted by the console. Read confidence and pending/confirmed/delivery states separately.
