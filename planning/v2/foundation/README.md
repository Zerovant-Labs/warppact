# M00B local handoff • HOLD

This directory contains design inputs only. Do not use the reference SHA as a launch base. Lead owns all unlisted paths. The register in 02 now specifies exact level sets. FIX-11 uses first S1 startup, with no separate node. L3 receipt and independent exit cases share the owner session. Level 4 consumes original environment records. Multiple rows can reference one proof.

## Versioned ports for shared/v2

All ports async, records from 04–07, errors per 07. Scope(network,org,account,principal) server-derived. Point(slot,block). Read(state,ref,point,confidence). Draft(preview,bodyHex,bodyHash). Witness(bodyHash,witnessSetHex). Operations pass immutable IDs, never raw signatures through agent tools.

|Producer|Port|Consumer|
|---|---|---|
|W01|decode(datumHex) → State, encode(State) → datumHex|W02 W03|
|W02|evaluate(State,action,lower,upper) → State or POLICY|W03 W05|
|W03|read(Scope) → Read, build(Read,Intent) → Draft, submit(Draft,Witness) → tx, observe(tx) → point or null|W05|
|W04|quote(Scope,resource,key) → Terms, settle(quoteId,Draft,Witness) → Operation, lookup(quoteId) → Receipt|W05|
|W05|execute(Scope,Intent,digest) → Operation, get(Scope,op) → Operation, receipt(Scope,op) → Receipt|W06 W09|
|W06|authorize(Scope,verb) → grant, project(Scope,event,version,Operation) → acknowledged version|W05 W09|
|W07 W08|derive(lock or pool,action,lower,upper) → successor or null on terminal burn|W03|
|W09|typed SDK methods per 07|CLI MCP web|

Terms(quoteId,resource,requirements,expiresAtMs) binds original exact requirements, not normalized display values. Inherited ADA candidate cardano:preprod, lovelace, default transfer method, timeout 120s, nonce consumed outref, padded base64 signed CBOR. Facilitator sole broadcaster on standard rail. Reject altered terms, redirects or false verification even on 200. Release only after stricter of merchant policy and local three blocks. External vectors require pinned package roundtrip before acceptance.

## Lead acceptance

1. Record submitted SHA and receipt privately, approved post-event SHA, isolated origin, capacity and written freeze. Compare reference inputs and reconcile differences.
2. Resolve remaining source hashes in 01 including database, observer and provider. Record artifact licenses and exact wire fixtures. Verify maximum state bounds under M03 before any funded use.
3. In approved isolated clone publish shared/v2 schemas, ports and fixture codecs, spec/v2 cases, tools/v2 runner and blueprint/v2 registry. Require canonical decode/encode equality, rejection of malformed fixtures and unknown fields, no skipped cases. Sign input digest and log accepted merge in integration-ledger.
4. Only then issue eight assignments per 10 against the accepted merge. Missing evidence keeps all slots held.
