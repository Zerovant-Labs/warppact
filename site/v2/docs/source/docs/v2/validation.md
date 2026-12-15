# Documentation validation report

Inspected application baseline: main `2e2ebe4`, fetched on 2026-12-13. Documentation verification completed on 2026-12-14 IST. This report describes documentation/build checks, not an independent financial release acceptance or live transaction run.

| Check | Result and scope |
|---|---|
| Source review | V2 contracts/registry, shared decoders, registered service routers, treasury extensions, SDK exports/CLI/MCP/OAuth, Compose and release records inspected |
| Aiken build | PASS with pinned v1.1.24, zero errors/warnings; sandbox macOS network-configuration crash resolved by rerunning outside sandbox |
| Workspace build | PASS `npm run build`; includes private SDK exports |
| V2 entrypoints | PASS `npm run build:v2`; five entrypoints checked in memory |
| SDK package/CLI/MCP integration | PASS 4/4 existing package tests, including a real stdio MCP client and local HTTP fixtures |
| Documentation examples | PASS synthetic Intent/Lock/Pool decoding, exact fee arithmetic, vesting and injected SDK preview/pay/status/receipt requests |
| OpenAPI | PASS six OpenAPI 3.1 documents; schema/reference validation and reviewed route source anchors |
| Markdown / HTML links | PASS internal target/fragment checks; external source links pin the inspected application baseline |
| Generated consistency | Source-derived references regenerate deterministically; portal manifest hashes detect stale inputs |
| Mermaid | Nine diagrams parsed and rendered: topology plus eight requested workflows |
| Browser | Chromium: all portal pages load; search/result navigation, no-result/Escape behavior, clipboard copy, diagram images and keyboard skip focus pass |
| Responsive/CSP | Widths 320, 768, 1024, 1440 pass without document overflow; strict site CSP and no browser console/request errors |
| Historical evidence | V0.1 archive and original evidence retained; `release/v2/`, `planning/`, validator and financial runtime source unchanged |

Use the commands in [documentation maintenance](../README.md) to reproduce checks. Local fixture requests and build checks create no ledger transactions. OpenAPI's arbitrary semantic callbacks/provider types retain source references; structural validation is not full runtime-conformance proof. Historical Preprod/devnet/Compose evidence remains attributed to its original revision and environment. The [gap report](gaps.md) lists remaining implementation/verification limits.
