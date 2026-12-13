import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startWebConsoleV2, PREPROD_GENESIS_HASH } from '../../../../../off-chain/web/src/v2/server.ts';
import { V2_PAGES } from '../../../../../off-chain/web/src/v2/routes.ts';

// Isolated read-only UI preparation, with no wallets, API tokens, or financial fixtures.
const packet = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(packet, '../../../..');
const siteRoot = resolve(root, 'site/v2');
const screenshots = resolve(packet, 'screenshots');
await mkdir(screenshots, { recursive: true });
const staticServer = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    const target = resolve(siteRoot, `.${decodeURIComponent(path === '/' ? '/index.html' : path)}`);
    if (!target.startsWith(`${siteRoot}${sep}`) || !['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(403).end(); return;
    }
    const body = await readFile(target);
    const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml' };
    res.writeHead(200, { 'content-type': types[extname(target)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((ok, fail) => { staticServer.once('error', fail); staticServer.listen(0, '127.0.0.1', ok); });
let consoleServer;
let browser;
const report = { capturedAt: new Date().toISOString(), stage: 'PREPARATION_ONLY', network: 'preprod', liveFinancialEvidence: false, fixtures: false, pages: [] };
try {
  consoleServer = await startWebConsoleV2({ network: 'preprod', genesis: PREPROD_GENESIS_HASH, host: '127.0.0.1', port: 0 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return ['127.0.0.1', 'localhost'].includes(url.hostname) ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  let errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const siteOrigin = `http://127.0.0.1:${staticServer.address().port}`;
  const sitePaths = ['/index.html', '/index.html#plans', '/plans.html', '/costs-and-demand.html', '/demo.html', '/quickstart.html', '/showcase.html'];
  const consolePaths = [...new Set([...V2_PAGES, 'rewards', 'recovery'])].map(name => `/v2/${name}`);
  let lastStatus = null;
  for (const [kind, origin, paths] of [['site', siteOrigin, sitePaths], ['console', consoleServer.origin, consolePaths]]) {
    for (const path of paths) {
      errors = [];
      const response = await page.goto(`${origin}${path}`, { waitUntil: 'networkidle' });
      const sameDocument = response === null;
      const status = response?.status() ?? lastStatus;
      lastStatus = status;
      const name = `preparation-${kind}-${path.replace(/^\//, '').replace(/[^a-z0-9]+/gi, '-')}.png`;
      await page.screenshot({ path: resolve(screenshots, name), fullPage: true });
      report.pages.push({ kind, path, status, navigation: sameDocument ? 'same-document' : 'document', title: await page.title(), heading: await page.locator('h1').first().textContent().catch(() => null), errors: [...errors], screenshot: `screenshots/${name}` });
    }
  }
  await context.close();
} finally {
  await browser?.close();
  await consoleServer?.close();
  staticServer.closeAllConnections();
  await new Promise(ok => staticServer.close(ok));
}
await writeFile(resolve(packet, 'ui-preparation.json'), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({ stage: report.stage, pages: report.pages.length, non200: report.pages.filter(p => p.status !== 200).map(p => p.path), withErrors: report.pages.filter(p => p.errors.length).map(p => p.path) })}\n`);
