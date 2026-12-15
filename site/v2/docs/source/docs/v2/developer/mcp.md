# Local MCP, remote MCP and OAuth

## Local stdio

Run one server bound to one `{network,org,account}`. All wallet tool inputs include that immutable `base`; a different vault/network is refused. A local MCP credential carries wallet verbs, not owner administration.

```json
{"mcpServers":{"warppact-v2":{"command":"node","args":["/absolute/path/warppact/off-chain/sdk/src/v2/mcp.ts","--network","162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86","--org","11111111-1111-4111-8111-111111111111","--account","aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],"env":{"WP_GATEWAY_PORT":"8083","WP_AGENT_TOKEN_FILE":"/private/path/agent-token"}}}}
```

The UUID/account in this configuration are synthetic format examples. Replace them with an enrolled principal's vault scope. Existing token file permissions must be private. stdout is MCP JSON-RPC; diagnostics belong on stderr.

Tools: `wallet_select`, `wallet_balance`, `wallet_permissions`, `wallet_preview`, `wallet_pay`, `wallet_status`, `wallet_receipt`, plus `merchant_quote` and `merchant_fetch`. Merchant tools use preview/receipt scopes. There is no sign, key export, raw submit, payroll administration or governance administration tool. [Generated interfaces](interfaces.md) include the exact schemas/source exports.

## Remote handler

`createRemoteMcpHandler` is an exported request handler, not a running service in the seven-service Compose stack. The embedding application must supply the scoped client, immutable base, public origin, token verifier, allowed origins and clock. It supports POST `/v2/mcp` JSON-RPC initialize, ping, tools/list and tools/call; this is not a claim of an independently deployed hosted MCP service or a complete streaming/SSE implementation.

Metadata routes exist at `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`. The metadata advertises `/v2/oauth/authorize` and `/v2/oauth/token`, but this handler does not register those endpoints. No runnable authorization-server persistence/consent/code-issuance service is shipped by that handler. [OpenAPI](../api/openapi.json) includes only its actual routes with adapter status.

## OAuth integration requirements

The source includes `validateOAuthAuthorizeRequest`, `validateOAuthTokenExchange`, PKCE pair/challenge helpers and `validateScopedBearerToken`. They validate authorization-code requests, S256 PKCE, exact resource/audience, client/redirect binding, expiry, short TTL and allowed wallet scopes. Scoped tokens have `iat`, `exp`, `aud`, `scopes` and scope identity; maximum TTL is 900 seconds.

An embedding authorization server must authenticate the human, obtain consent for narrow verbs and immutable vault scope, persist single-use code grants, bind registered redirect URIs and issue/verifiably revoke tokens. The helpers do not implement that whole lifecycle. Never pass an access token to a merchant or confuse an OAuth grant with a delegate key.

Non-loopback origins require HTTPS. Disallowed Origin headers and missing/wrong-scope tokens fail closed. Tests cover helper and handler behavior locally, not a hosted OAuth rollout. Source: [remote handler](../../../off-chain/sdk/src/v2/remote-mcp.ts), [stdio server](../../../off-chain/sdk/src/v2/mcp.ts), [verbs](../../../off-chain/sdk/src/v2/verbs.ts).
