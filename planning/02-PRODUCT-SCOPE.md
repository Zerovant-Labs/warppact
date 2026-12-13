# WarpPact V0.1 scope and demonstration

A human keeps the owner key in a CIP-30 wallet. An agent runtime uses a restricted account to buy a priced resource without a human signature on each purchase. The ledger controls principal. The owner can end that authority and recover the account with a local tool even during a gateway outage.

|ID|Acceptance observed by the lead|Accountable executor / gate|
|---|---|---|
|P0-01|Scaffold root commit and licensed ContractsLibrary primitive exercised in account lifecycle|E01 / G1|
|P0-02|Two funded identities can be distinguished, only owner can withdraw or close|E02 / G2|
|P0-03|Grant fixes total, cap, merchant address, asset and expiry. Ledger rejects out-of-policy expenditure|E01 / G1|
|P0-04|Update preserves settled counter, confirmed revoke disables payment, expiry works offline|E01 / G1|
|P0-05|Build, inspect, authorize, submit and query exact-value operations against real scripts|E02 / G2|
|P0-06|Scoped identities, bounded signer, durable idempotency and restart reconciliation|E04 / G5|
|P0-07|Merchant serves one requested resource after real script-funded Preprod x402 settlement|E03 / G4|
|P0-08|External stdio MCP client exercises actual SDK and gateway for a real purchase|E05 / G6|
|P0-09|Owner connects, funds, grants, monitors, revokes and recovers through web wallet|E06 / G7|
|P0-10|Confirmed balances, outstanding reservations and service receipts agree with chain history|E04 / G5|
|P0-11|Independent validator/devnet, UI and public Preprod evidence reproduces mandatory flows|E07 / G8|
|P0-12|Clean checkout, README deployment IDs, licenses, configuration and final SHA|E07 + lead / G9|

Run the demo on Preprod. Create a funded account, then grant 25 ADA lifetime authority over 100 ADA principal, cap 5 ADA. An independent client buys the approved deterministic resource at 3 ADA. After confirmation show 97 ADA principal and 22 ADA authority, plus a separately reported reserve and payer fee. Request 6 ADA and inspect the rejection, matching a team-authored validator rejection test. Confirm revocation, close with owner wallet and locate the recovery output. Preserve account ID, chain point, tx IDs, receipt/delivery ID and observed errors. Load the site without provider configuration and observe an actionable unavailable state. [Acceptance evidence](10-TEST-AND-ACCEPTANCE.md)

Independent accounts are required. A polished fleet dashboard, second merchant, subdelegation and additional assets are deferred. Use one commercial asset, ADA, until a recorded lead decision and revised accounting/tests. Restrict the human interface to a compact wallet and local developer connection. See the [roadmap](16-FUTURE-ROADMAP.md) and [optional package policy](optional/README.md).
