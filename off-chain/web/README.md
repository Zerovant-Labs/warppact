> Current V2 documentation: [platform guides](../../docs/v2/index.md), [API](../../docs/v2/api/reference.md) and [verification limits](../../docs/v2/gaps.md). The V0.1 material below is retained for historical context.

# web wallet (E06)

Owner console for WarpPact accounts. Owner E06, WP-PLAN-R2. Native semantic HTML and TypeScript, bundled with esbuild.

- `index.html`, `src/styles.css`: page shell and styles. Assets are served from `/assets/`.
- `src/main.ts`: browser production entry. Accounts and owner actions come from the E02 owner service, activity from the E04 gateway. If a service is down or its provider is not ready, its views fail closed and no balance is shown. Receipts need an agent credential, which the console never has, so receipt detail says it is unavailable.
- `src/app.ts`: shell, routing, multiwallet switcher/roster (`Add wallet` / `Wallets (N)`), vault overview strip, CIP-30 wallet dialog and route views. Takes injected V1 ports.
- `src/routes.ts`: `/`, `/accounts/new`, `/accounts/:id`, `/accounts/:id/policy`, `/accounts/:id/activity`, `/connect-agent`.
- `src/owner.ts`, `src/policy.ts`, `src/activity.ts`: wallet discovery, multiwallet card ownership badges and 1-click switching, account/policy utilization meters (`<progress>` without inline styles), activity and receipt views.
- Owner actions (E06-T02): create, fund, withdraw, grant or change mandate, revoke, close and recover. Each one is a form, then a review of the owner service preview (exact amounts, fee, collateral, outputs), then CIP-30 `signTx(tx, true)`, local `assemble` and wallet `submitTx`. The account is re-read before build and before signing; any sequence change forces a fresh review. A submitted transaction is listed as submitted and never shown as effective until the account reads back confirmed. The account page also has a read-only permitted payment preview that checks an amount against the confirmed mandate (cap, remaining budget, principal, expiry) and signs nothing. `/connect-agent` lists the scoped agent tools, account IDs and read-only CLI snippets without displaying credentials.
- `src/ui.ts`: DOM helpers, CSP-safe `<progress>` meters and exact ADA formatting/parsing (integer lovelace, at most six decimals).
- `src/index.ts`: Node entry of the package. `startFrontendStack` is what `just frontend` calls; see below. It is not part of the browser bundle.
- `tests/fixture-entry.ts`: test-only browser entry backed by `@warppact/v1/testing`. It is never part of the production bundle.

## Console server

`startFrontendStack` bundles `src/main.ts` in memory and serves the console on `127.0.0.1:$WP_WEB_PORT` only. The owner service (`just recover-owner`) and the gateway are separate processes. Start at least one of them first: with neither answering, the console refuses to start (`PROVIDER_UNAVAILABLE`). It works with either one missing.

|Browser path|Goes to|
|---|---|
|`GET /owner/v1/accounts`, `GET /owner/v1/accounts/{id}`, `POST /owner/v1/{session,build,descriptors,descriptor-candidate}`|owner service on `$WP_OWNER_PORT`, same path|
|`POST /gateway/owner/v1/session`, `GET /gateway/owner/v1/accounts`, `GET /gateway/owner/v1/activity/{id}`|gateway on `$WP_GATEWAY_PORT`, without `/gateway`|

Anything else under `/owner`, `/gateway` or `/v1` is 404, so the agent API is not reachable from the browser. Both services name their cookie `wp_owner`. The browser gets `wp_console_owner` (path `/owner`) and `wp_console_activity` (path `/gateway`) instead, and each service receives only its own. A request with a foreign `Origin` or `Host` is refused. Before the first forward the server reads the service's `/health` and requires its name and the configured network, so a code never goes to another process. The gateway must be configured with the console origin `http://127.0.0.1:$WP_WEB_PORT`.

Pairing: the owner page asks for the 64-character `operatorCode` from the owner service's pairing file. That service pairs once per start and its session lasts 10 minutes; to pair again, restart it. The activity page asks for the 12-character code printed by the gateway `pair` command, one account per session, 15 minutes.

## Tests

`node --test verification/E06/E06-T01.test.mjs verification/E06/E06-T02.test.mjs verification/E06/E06-T02-gateway.test.mjs` from the repo root. The last one runs the production console with the real owner service and gateway on an in-process fake chain. It needs the pinned Aiken and a POSIX host (the gateway refuses to open its database on Windows).

E06-T01 and E06-T02 build both bundles, serve them on `127.0.0.1:$WP_WEB_PORT` (default 8561; E06-T02 uses the next port) and drive Chromium at 1280px and 375px with a scripted CIP-30 wallet. Install the browser once with `npm exec -- playwright install chromium`.

Root manifests and dependency changes remain lead-owned.
