# V1 consumer contract

WP-PLAN-R2 plans 04/05 are normative. `@warppact/v1` exports closed schemas, canonical integer/JSON validation, typed ports, public errors, ABI order and live configuration checks. It imports no feature implementation. All quantities on the wire are unsigned decimal strings bounded to 2^63−1; arithmetic uses bigint. Public identifiers in fixtures are synthetic and never deployment evidence.

`@warppact/v1/testing` is an explicit test entry point. Its constructors require mode `fixture`. Dummy CBOR `80` is an inert fixture value, never a transaction or witness. Default production exports do not expose fixtures. Live entry points require a matching manifest/genesis, provider health, external credentials and a funded input. Producers must implement their own port and pass consumer tests before their live gate.

Run `node --test shared/v1/tests/contract.test.mjs` from the repository root after npm ci. It compiles the canonical module and each of E02/E03/E04/E05/E06 independently, executes injected consumer calls and bundles the E06 fixture view. Open shared/v1/tests/view.html after the test for an explicitly labelled synthetic browser view. This is a foundation fixture, not the web wallet feature.

Regenerate intentional fixture revisions with `npm run build --workspace @warppact/v1` followed by `node shared/v1/fixtures/generate.mjs`. The generator checks every CBOR vector by decoding with pinned Mesh and independently compares the enterprise address. Tests compare against committed golden vectors and never regenerate them. Definite-length CBOR is used consistently; no claim of an applied script hash is made before G1.

Create summaries implement the public parameters required by plan 05 as `parameters: {ownerKeyHash, seedRef}` alongside the candidate accountId and null stateRef. Non-Create summaries omit parameters and require a stateRef. This is the concrete closed representation of that specified Create contract.

Replace fixture paths at G2 (engine), E04-T02 (gateway chain), G4 (merchant), G5 (joined commerce), G6 (SDK/MCP), G7 (console). No fixture result passes those live gates.
