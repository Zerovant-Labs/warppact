# Analytics and reporting

Analytics joins tenant/vault metadata, payment projections, expenses and canonical journal legs. Operational records are derived read models. They are not the ledger balance and must retain chain point, observation confidence and canonical status.

The organization API serves `overview`, `treasury`, `analytics`, `reports` and `/reports/journal`. Journal output supports JSON and CSV with cursor pagination and optional vault filtering. SDK `analytics.overview`, `analytics.summary`, `reports.journalJson` and `reports.journalCsv` call these surfaces. There is no separate arbitrary SQL or accounting administration endpoint for agents.

Treasury reporting separates free principal, locked allocations, funded value, settled spending and fees by exact asset. [Reconciliation](../../../off-chain/org/src/treasury/reconciliation.ts) and [reports](../../../off-chain/org/src/treasury/reports.ts) retain paired internal allocation legs. Eliminate internal transfers in consolidated totals. Do not treat metadata-only payroll/campaign entries as funded assets.

Journal uniqueness uses transaction/output/asset/leg attribution; repeated projection versions are acknowledged rather than re-applied. Outbox relay state survives restart. Rollback handling marks orphaned records and rebuilds canonical snapshots. A confirmed payment may later be disputed at the delivery layer after a rollback; do not erase the evidence.

CSV escaping and exact decimal strings preserve integer values. Export permissions are narrower than general organization read access. See [source projection](../../../off-chain/org/src/base/projection.ts), [operations](../operations/recovery.md), [financial accounting](../protocol/accounting.md).
