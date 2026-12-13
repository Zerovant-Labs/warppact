# 02 REQUIREMENTS

Canonical register. Join gate to 09 for predecessors and 12 for environment selection. Evidence path case/inputDigest. P0 and WP inherit planning/02 and 06 definitions without reopening historical verdicts.

|ID|Gate|Owner|Case|Levels|Required observation|
|---|---|---|---|---|---|
|FIX-01|M07|W04|C-FIX-01|123|Actual x402 settlement and resource delivery; track hosted facilitator interoperability and merchant-operated compatibility separately; map P0-07.|
|FIX-02|M13|W09|C-FIX-02|13|Live owner wallet connect/create/fund and correct account selection.|
|FIX-03|M13|W09|C-FIX-03|13|Live owner grant and permitted update with counter preservation.|
|FIX-04|M13|W09|C-FIX-04|13|Live revoke and expiry; confirmed on-chain authority, not just API token revocation.|
|FIX-05|M13|W09|C-FIX-05|13|Live withdrawal, close and independent gateway-off recovery; owner payout and cost accounting.|
|FIX-06|M07|W04|C-FIX-06|13|Owner-authorized receipt retrieval, separate from agent credentials, with correct delivery/confirmation status.|
|FIX-07|M14|W10|C-FIX-07|4|Independent live acceptance of mandatory previously incomplete flows; preserve original environment requirements.|
|FIX-08|M13|W09|C-FIX-08|1|Pending/confirmed/stale UI semantics; never label tentative state as last confirmed.|
|FIX-09|M05|W05|C-FIX-09|1|Gateway commerce dependency: declare direct imports correctly or prove dependency injection makes dependency unnecessary; isolated package build.|
|FIX-10|M06|W03|C-FIX-10|1|Resolve unnecessary hand-written Bech32/CBOR reference conversion; verify canonical typed conversion.|
|FIX-11|M02|W03|C-FIX-11|12|Yaci reliability: deterministic lifecycle, readiness, exclusive host, scoped infrastructure retries; no repeated full-suite runs.|
|FIX-12|M01|W10|C-FIX-12|01|Dependency advisory disposition and actual applicable remediation; don't upgrade packages indiscriminately or claim all advisories are exploitable.|
|FIX-13|M02|W03|C-FIX-13|13|Patched provider readiness verification (cache age and fail-closed execution distinguished).|
|FIX-14|M02|W03|C-FIX-14|13|Provider migration before legacy Blockfrost Preprod sunset; supported primary and independent observation path.|
|FIX-15|M01|W10|C-FIX-15|01|Review and incorporate useful deferred E01 evidence, or prove duplicated with precise pointers.|
|FIX-16|M01|W10|C-FIX-16|0|Reconcile stale progress, optional authorization, follow-ups and acceptance records.|
|FIX-17|M01|W10|C-FIX-17|0|Separate manifests and readable evidence map for E07-D vs E02-P accounts and new V2 accounts.|
|FIX-18|M01|W10|C-FIX-18|0|Confirm contributors, rights, repository license and upstream notices with lead approval.|
|FIX-19|M14|W10|C-FIX-19|4|Immutable release identities, artifact hashes, reproducible build/start and provenance.|
|FIX-20|M14|W10|C-FIX-20|4|Independent financial reconciliation, amount/fee/collateral/receipt verification.|
|GAP-01|M06|W03|C-GAP-01|123|live test USDM and registered asset|
|GAP-02|M06|W03|C-GAP-02|1|stable integer roundtrip|
|GAP-03|M04|W02|C-GAP-03|1|day week month custom resets|
|GAP-04|M04|W02|C-GAP-04|1|multiple named merchants|
|GAP-05|M04|W02|C-GAP-05|1|merchant specific limits|
|GAP-06|M06|W03|C-GAP-06|12|bps accrual sweep transparency|
|GAP-07|M03|W01|C-GAP-07|12|Settings allowlist wallet fee cap composed|
|GAP-08|M07|W04|C-GAP-08|123|HTTP 402 full retry|
|GAP-09|M13|W09|C-GAP-09|1|browser preview|
|GAP-10|M13|W09|C-GAP-10|1|self enrollment|
|GAP-11|M13|W09|C-GAP-11|1|multi vault wizard|
|GAP-12|M13|W09|C-GAP-12|1|utilization charts|
|GAP-13|M09|W06|C-GAP-13|1|independent history|
|GAP-14|M07|W04|C-GAP-14|13|owner receipts|
|GAP-15|M13|W09|C-GAP-15|1|network explorer links|
|GAP-16|M13|W09|C-GAP-16|1|judge quickstart|
|GAP-17|M13|W09|C-GAP-17|1|screenshots|
|GAP-18|M13|W09|C-GAP-18|1|accessible marketing|
|GAP-19|M13|W09|C-GAP-19|1|hosted replay demo|
|GAP-20|M13|W09|C-GAP-20|1|tier comparison|
|GAP-21|M13|W09|C-GAP-21|1|reproducible containers|
|GAP-22|M02|W03|C-GAP-22|13|supported providers|
|GAP-23|M01|W10|C-GAP-23|0|approved license|
|GAP-24|M14|W10|C-GAP-24|4|operator drill|
|V2-01|M00|Lead|C-V2-01|0|Baseline, scope, source decisions, ownership and interfaces frozen|
|V2-02|M01|W10|C-V2-02|01|Focused legacy fixes, admin/docs disposition, V2-linked debt assigned|
|V2-03|M02|W03|C-V2-03|13|Supported providers, local reproducible runtime, evidence policy|
|V2-04|M03|W01|C-V2-04|12|V2 identity/ABI/ownership and contract composition|
|V2-05|M04|W02|C-V2-05|12|Financial policies, periods, caps, merchant/agent counters|
|V2-06|M05|W05|C-V2-06|12|Multi-agent/vault routing, isolated execution and durable operations|
|V2-07|M06|W03|C-V2-07|123|Native asset settlement, reserve and fee accounting|
|V2-08|M07|W04|C-V2-08|1|x402 and direct commerce, durable delivery and receipt access|
|V2-09|M08|W06|C-V2-09|1|Organization API, RBAC, schema and projection foundation|
|V2-10|M09|W06|C-V2-10|12|Treasury, allocations, accounting and expenses|
|V2-11|M10|W07|C-V2-11|123|Vesting/payroll and claims|
|V2-12|M11|W08|C-V2-12|12|Campaigns, incentives and verified claims|
|V2-13|M12|W08|C-V2-13|12|Multisig/DAO, financial approvals and recovery|
|V2-14|M13|W09|C-V2-14|13|Complete user and developer surfaces, public demo and commercial packaging|
|V2-15|M14|W10|C-V2-15|4|All FIX/requirements/invariants closed with independent acceptance, release|
|BIZ-01|M08|W06|C-BIZ-01|1|tenant role denial and job replay|
|BIZ-02|M09|W06|C-BIZ-02|1|expenses exports CSV JSON and internal net zero|
|BIZ-03|M09|W06|C-BIZ-03|12|funded allocations and disputes|
|BIZ-04|M10|W07|C-BIZ-04|12|linear cliff installments partial complete multi beneficiary|
|BIZ-05|M10|W07|C-BIZ-05|1|milestone consent and reinvest|
|BIZ-06|M11|W08|C-BIZ-06|12|attest revoke exhaust and recover|
|BIZ-07|M12|W08|C-BIZ-07|12|threshold unique execution rotation delayed recovery|
|BIZ-08|M13|W09|C-BIZ-08|1|all pages keyboard and state coverage V1 retained|
|BIZ-09|M13|W09|C-BIZ-09|1|CLI SDK stdio remote parity|
|BIZ-10|M13|W09|C-BIZ-10|1|cost measurements and demand interview log|
|BIZ-11|M07|W04|C-BIZ-11|13|direct and merchant profiles separately|
|BIZ-12|M05|W05|C-BIZ-12|1|registry lifecycle restart and simultaneous independent vaults|
|P0-01|M03|W01|C-P0-01|0|origin library|
|P0-02|M13|W09|C-P0-02|13|owner lifecycle|
|P0-03|M04|W02|C-P0-03|1|restricted grant|
|P0-04|M13|W09|C-P0-04|13|policy lifecycle|
|P0-05|M06|W03|C-P0-05|1|engine|
|P0-06|M05|W05|C-P0-06|1|gateway|
|P0-07|M07|W04|C-P0-07|123|commerce|
|P0-08|M13|W09|C-P0-08|1|SDK MCP|
|P0-09|M13|W09|C-P0-09|13|web|
|P0-10|M09|W06|C-P0-10|1|accounting|
|P0-11|M14|W10|C-P0-11|4|verification|
|P0-12|M14|W10|C-P0-12|4|delivery|
|WP-01|M03|W01|C-WP-01|1|owner only|
|WP-02|M04|W02|C-WP-02|1|grant bound|
|WP-03|M04|W02|C-WP-03|1|total|
|WP-04|M04|W02|C-WP-04|1|single cap|
|WP-05|M04|W02|C-WP-05|1|asset destination|
|WP-06|M04|W02|C-WP-06|1|no self increase|
|WP-07|M04|W02|C-WP-07|1|expiry revoke|
|WP-08|M13|W09|C-WP-08|13|gateway off recovery|
|WP-09|M05|W05|C-WP-09|1|account isolation|
|WP-10|M06|W03|C-WP-10|12|conservation|
|WP-11|M06|W03|C-WP-11|12|bounded costs|
|WP-12|M05|W05|C-WP-12|1|duplicate ambiguity|
|WP-13|M05|W05|C-WP-13|12|devnet contention|
|WP-14|M04|W02|C-WP-14|1|validator denial independent|
|WP-15|M05|W05|C-WP-15|1|secret isolation|
|WP-16|M07|W04|C-WP-16|1|integration rollback preserves delivery|
|INV-01|M03|W01|C-INV-01|12|reject false marker|
|INV-02|M05|W05|C-INV-02|1|reject foreign tenant or vault|
|INV-03|M04|W02|C-INV-03|1|reject missing policy|
|INV-04|M04|W02|C-INV-04|1|reject stale nonce or counter rewrite|
|INV-05|M04|W02|C-INV-05|1|collective lifetime and period cap plus one denied|
|INV-06|M06|W03|C-INV-06|1|same ticker wrong bytes denied|
|INV-07|M06|W03|C-INV-07|12|reserve fee collateral excluded|
|INV-08|M04|W02|C-INV-08|1|cross period denied|
|INV-09|M04|W02|C-INV-09|1|expired session denied|
|INV-10|M05|W05|C-INV-10|1|restart unknown outcome fenced|
|INV-11|M10|W07|C-INV-11|12|early cancellation denied exact vested|
|INV-12|M11|W08|C-INV-12|12|wrong eligibility denied conserved pool|
|INV-13|M12|W08|C-INV-13|12|duplicate votes fail and recovery waits|
|INV-14|M09|W06|C-INV-14|1|no duplicate treasury transfer|
|INV-15|M07|W04|C-INV-15|1|rollback removes confirmation only|
|INV-16|M13|W09|C-INV-16|13|observer read only independent owner exit|
|INV-17|M14|W10|C-INV-17|4|V1 artifact digests unchanged|
