# web wallet (E06)

Owner console for WarpPact accounts. Owner E06, WP-PLAN-R2. Native semantic HTML and TypeScript, bundled with esbuild.

- `index.html`, `src/styles.css`: page shell and styles. Assets are served from `/assets/`.
- `src/main.ts`: browser production entry. Live owner and gateway adapters are wired at G7 (E06-T03). Until then every read fails closed with PROVIDER_UNAVAILABLE and no balance is shown.
- `src/app.ts`: shell, routing, CIP-30 wallet dialog and route views. Takes injected V1 ports.
- `src/routes.ts`: `/`, `/accounts/new`, `/accounts/:id`, `/accounts/:id/policy`, `/accounts/:id/activity`, `/connect-agent`.
- `src/owner.ts`, `src/policy.ts`, `src/activity.ts`: wallet discovery, account, policy, activity and receipt views.
- Owner actions (E06-T02): create, fund, withdraw, grant or change mandate, revoke, close and recover. Each one is a form, then a review of the owner service preview (exact amounts, fee, collateral, outputs), then CIP-30 `signTx(tx, true)`, local `assemble` and wallet `submitTx`. The account is re-read before build and before signing; any sequence change forces a fresh review. A submitted transaction is listed as submitted and never shown as effective until the account reads back confirmed. The account page also has a read-only permitted payment preview that checks an amount against the confirmed mandate (cap, remaining budget, principal, expiry) and signs nothing. `/connect-agent` lists the scoped agent tools and account IDs and never shows a credential.
- `src/ui.ts`: DOM helpers and exact ADA formatting/parsing (integer lovelace, at most six decimals).
- `src/index.ts`: package entry with injectable ports.
- `tests/fixture-entry.ts`: test-only browser entry backed by `@warppact/v1/testing`. It is never part of the production bundle.

Tests: `node --test verification/E06/E06-T01.test.mjs verification/E06/E06-T02.test.mjs` from the repo root. They build both bundles, serve them on `127.0.0.1:$WP_WEB_PORT` (default 8561; E06-T02 uses the next port) and drive Chromium at 1280px and 375px with a scripted CIP-30 wallet. Install the browser once with `npm exec -- playwright install chromium`.

Root manifests and dependency changes remain lead-owned.
