# Documentation maintenance

The [V2 guide](v2/index.md) is the current product/developer entry point. [Legacy V0.1](legacy/index.md) retains historical documentation and links to untouched evidence. Source commit inspected for this overhaul: `2e2ebe4` on `main`, 2026-12-13.

The hierarchy is source code for implemented behavior, `release/v2/` for verification, and `planning/v2/` for intended requirements. Documentation builds never promote release gates or send transactions.

## Rebuild and verify

Run from the repository root. Root dependencies provide TypeScript and Playwright; the isolated docs lock pins Markdown, Mermaid and OpenAPI tooling without changing the application lock.

```sh
npm ci --ignore-scripts
npm ci --prefix docs --ignore-scripts
npm run generate --prefix docs
node docs/tools/configuration.mjs
node docs/v2/examples.mjs
npm run build --prefix docs
npm run check --prefix docs
npm run test:browser --prefix docs
```

The build renders Mermaid to static SVG using the installed Playwright Chromium. If absent, install the root package's pinned browser with `npm exec -- playwright install chromium`. The generated portal is checked in at `site/v2/docs/` and served by the existing site container. It works with the site's existing `connect-src 'none'` policy: search data is a local script, pages are static, and no runtime CDN is required. You may preview with `python3 -m http.server 8765 --bind 127.0.0.1 --directory site/v2`, then open `/docs/`.

`tools/routes.mjs` is the reviewed registration inventory; `tools/reference.mjs` checks source anchors and extracts schemas/types before generating six OpenAPI documents, the API inventory, decoder reference, interface exports and CLI dispatch reference. The OpenAPI validator checks structure and references. It does not prove every arbitrary callback, signature verifier or ledger requirement is equivalent to JSON Schema. Such constraints retain source extensions and are disclosed in the gap report.

`tools/check.mjs` validates internal Markdown/HTML links and fragments, registered route source witnesses, schema references, examples and generated-output consistency. `tools/browser.mjs` checks actual search results, keyboard/focus, code copy controls, navigation and responsive layout. Generated interface and schema pages are long by design so source signatures remain reviewable.

## Editing policy

Edit Markdown under `docs/v2/`, the route inventory only after checking the runtime routers, and portal templates/styles/scripts under `docs/tools/`. Run generation/build/check together. Do not hand-edit generated HTML or OpenAPI JSON. Preserve historical evidence and avoid stale live claims. New public methods need both an implemented runtime route (or an explicit adapter-only label) and a verification scope. See [coverage matrix](v2/coverage.md) and [gap report](v2/gaps.md).

The portal follows the existing website's neutral dark surface and restrained accent. It uses a persistent desktop contents rail, mobile native navigation disclosure, explicit version/evidence labels, local full-text search, stable section links, copyable code and static diagrams with source text. No financial controls or credential inputs are part of the portal.

Markdown rendering and Mermaid API use follow [Marked documentation](https://marked.js.org/using_advanced) and [Mermaid usage](https://mermaid.js.org/config/usage.html); OpenAPI follows the [3.1 specification](https://spec.openapis.org/oas/v3.1.0.html). The docs package lock pins the actual tool versions.
