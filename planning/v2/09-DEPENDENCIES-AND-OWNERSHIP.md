# 09 DEPENDENCIES AND OWNERSHIP

Canonical DAG. A = isolated increment after M00 with frozen fixtures only. B = complete integration after own A and listed accepted gates. Dash means B only. Merge A before B on fresh branch. Roots recursive including tests. Lead alone owns remaining glue, legacy entrypoints, manifests, locks, runners and ABI publication. Request lead patch with failing contract vector. M08 exposes ports, M09 connects execution. M01 assigns later debt via 02.

|Gate|Slot|Writer|A deliverable|B after|Exclusive roots|
|---|---|---|---|---|---|
|M00|lead|Lead|—|approved baseline|shared/v2 blueprint/v2 tools/v2 spec/v2|
|M01|8|W10|legacy evidence and advisory disposition|M00|verification/v2/legacy|
|M02|3|W03|provider contract fixtures and lifecycle wrapper|M01|off-chain/engine/src/v2/provider devnet/v2|
|M03|1|W01|identity and transition shell|M00|on-chain/validators/v2/core.ak on-chain/lib/v2/core|
|M04|2|W02|pure counter evaluator and vectors|M03|on-chain/lib/v2/policy|
|M05|5|W05|SQLite journal and router against frozen ports|M02,M04|off-chain/gateway/src/v2|
|M06|3|W03|—|M02,M04|off-chain/engine/src/v2/settlement|
|M07|4|W04|durable merchant and challenge parser|M05,M06|off-chain/commerce/src/v2|
|M08|6|W06|tenant schema and RBAC|M00|off-chain/org/db off-chain/org/src/base|
|M09|6|W06|—|M05,M06,M08|off-chain/org/src/treasury|
|M10|1|W07|vesting arithmetic and source comparison|M09|off-chain/payroll on-chain/validators/v2/payroll.ak|
|M11|8|W08|attestation codec and pool arithmetic|M09|off-chain/rewards on-chain/validators/v2/rewards.ak|
|M12|8|W08|—|M09|off-chain/governance on-chain/validators/v2/governance.ak|
|M13|7|W09|SDK codecs and accessible route shells|M07,M08,M09,M10,M11,M12,M01|off-chain/web/src/v2 off-chain/sdk/src/v2 site/v2 deploy/v2|
|M14|8|W10|—|M01,M02,M03,M04,M05,M06,M07,M08,M09,M10,M11,M12,M13|verification/v2/final release/v2|
