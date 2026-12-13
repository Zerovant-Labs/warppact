import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { estimateOnChainCosts, estimateTenantMargin, formatAda } from '../cost-estimator.js';
import { REPLAY_STEPS, formatLovelaceAda } from '../demo-replay.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const readText = (rel) => readFileSync(resolve(ROOT, rel), 'utf8');

const SITE_PAGES = [
  'index.html',
  'plans.html',
  'quickstart.html',
  'showcase.html',
  'demo.html',
  'costs-and-demand.html',
];

function linearChannel(c255) {
  const s = c255 / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  assert(m, `Expected 6-digit hex color, got ${hex}`);
  const val = m[1];
  const r = parseInt(val.slice(0, 2), 16);
  const g = parseInt(val.slice(2, 4), 16);
  const b = parseInt(val.slice(4, 6), 16);
  return 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b);
}

function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function extractCssVars(cssBlock) {
  const vars = {};
  for (const match of cssBlock.matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-f]{6})\s*;/gi)) {
    vars[match[1]] = match[2];
  }
  return vars;
}

test('C-GAP-18 / C-BIZ-08: all site/v2 pages have valid landmarks, headings, labels, CSP, and zero broken links', () => {
  const idsByPage = new Map();
  for (const page of SITE_PAGES) {
    const html = readText(`site/v2/${page}`);
    const ids = new Set();
    for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
      ids.add(m[1]);
    }
    idsByPage.set(page, ids);
  }

  for (const page of SITE_PAGES) {
    const html = readText(`site/v2/${page}`);
    assert.match(html, /^<!doctype html>/i, `${page} missing doctype`);
    assert.match(html, /<html lang="en">/, `${page} missing lang="en"`);
    assert.match(html, /<meta name="viewport" content="width=device-width,initial-scale=1">/);
    assert.match(html, /<meta name="description" content="[^"]{20,}">/, `${page} missing meta description`);
    assert.match(html, /<meta http-equiv="Content-Security-Policy" content="[^"]*connect-src 'none'[^"]*form-action 'none'[^"]*">/, `${page} missing strict CSP`);
    assert.match(html, /<a class="skip-link" href="#main">/, `${page} missing skip link`);
    assert.match(html, /<header class="site-nav-bar">/, `${page} missing header landmark`);
    assert.match(html, /<nav class="top-nav" aria-label="Primary site navigation">/, `${page} missing nav landmark`);
    assert.match(html, /<main id="main" tabindex="-1"/, `${page} missing main landmark`);
    assert.match(html, /<footer class="site-footer">/, `${page} missing footer landmark`);
    assert.equal(html.includes('style='), false, `${page} must not use inline style=`);
    assert.equal(/\son[a-z]+\s*=/i.test(html), false, `${page} must not use inline event handlers`);

    const h1Count = (html.match(/<h1[\s>]/g) ?? []).length;
    assert.equal(h1Count, 1, `${page} must have exactly one <h1>`);

    const headingLevels = [...html.matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));
    assert.equal(headingLevels[0], 1, `${page} first heading must be h1`);
    for (let i = 1; i < headingLevels.length; i += 1) {
      assert(headingLevels[i] <= headingLevels[i - 1] + 1, `${page} heading jump h${headingLevels[i - 1]} -> h${headingLevels[i]}`);
    }

    for (const navTarget of SITE_PAGES) {
      assert.equal(html.includes(`href="${navTarget}"`), true, `${page} missing nav link to ${navTarget}`);
    }

    for (const m of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const ref = m[1];
      if (ref.startsWith('#')) {
        const frag = ref.slice(1);
        assert.equal(idsByPage.get(page).has(frag), true, `${page} broken in-page anchor #${frag}`);
        continue;
      }
      if (/^(?:https?:|mailto:|data:)/i.test(ref)) continue;
      const [filePart, frag] = ref.split('#');
      assert.equal(existsSync(resolve(ROOT, 'site/v2', filePart)), true, `${page} broken local asset/link ${ref}`);
      if (frag && idsByPage.has(filePart)) {
        assert.equal(idsByPage.get(filePart).has(frag), true, `${page} broken cross-page anchor ${ref}`);
      }
    }

    for (const imgTag of html.matchAll(/<img\b[^>]*>/g)) {
      assert.match(imgTag[0], /\balt="[^"]{10,}"/, `${page} <img> missing descriptive alt attribute`);
    }

    const labelFor = new Set([...html.matchAll(/<label\s+for="([^"]+)"/g)].map((m) => m[1]));
    for (const ctrl of html.matchAll(/<(?:input|select)\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
      assert.equal(labelFor.has(ctrl[1]), true, `${page} control #${ctrl[1]} missing matching <label for>`);
    }
  }
});

test('C-GAP-18 / C-BIZ-08: styles.css meets WCAG AA contrast in light and dark themes plus responsive & focus rules', () => {
  const css = readText('site/v2/styles.css');
  const darkSplit = css.split('@media (prefers-color-scheme: dark)');
  assert.equal(darkSplit.length, 2, 'Expected light and dark theme variable blocks');

  const lightVars = extractCssVars(darkSplit[0]);
  const darkVars = extractCssVars(darkSplit[1]);

  for (const [mode, v] of [
    ['light', lightVars],
    ['dark', darkVars],
  ]) {
    assert(contrastRatio(v['--text'], v['--bg']) >= 4.5, `${mode} text/bg contrast < 4.5`);
    assert(contrastRatio(v['--text'], v['--surface']) >= 4.5, `${mode} text/surface contrast < 4.5`);
    assert(contrastRatio(v['--text'], v['--surface-2']) >= 4.5, `${mode} text/surface-2 contrast < 4.5`);
    assert(contrastRatio(v['--muted'], v['--surface']) >= 4.5, `${mode} muted/surface contrast < 4.5`);
    assert(contrastRatio(v['--muted'], v['--surface-2']) >= 4.5, `${mode} muted/surface-2 contrast < 4.5`);
    assert(contrastRatio(v['--accent'], v['--surface']) >= 4.5, `${mode} accent/surface contrast < 4.5`);
    assert(contrastRatio(v['--accent-text'], v['--accent']) >= 4.5, `${mode} accent-text/accent contrast < 4.5`);
    assert(contrastRatio(v['--accent-text'], v['--accent-hover']) >= 4.5, `${mode} accent-text/accent-hover contrast < 4.5`);
    assert(contrastRatio(v['--warn-text'], v['--warn-bg']) >= 4.5, `${mode} warn contrast < 4.5`);
    assert(contrastRatio(v['--ok-text'], v['--ok-bg']) >= 4.5, `${mode} ok contrast < 4.5`);
    assert(contrastRatio(v['--error-text'], v['--error-bg']) >= 4.5, `${mode} error contrast < 4.5`);
    assert(contrastRatio(v['--input-border'], v['--surface']) >= 3.0, `${mode} input-border/surface UI contrast < 3.0`);
  }

  assert.match(css, /:focus-visible\s*\{\s*outline:\s*3px solid/);
  assert.match(css, /min-height:\s*44px/);
  assert.match(css, /@media \(max-width:\s*48rem\)/);
  assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)/);
});

test('C-GAP-20 / C-BIZ-10: index.html prominently surfaces plans & pricing alongside dedicated plans.html', () => {
  const indexHtml = readText('site/v2/index.html');
  const plansHtml = readText('site/v2/plans.html');

  assert.match(indexHtml, /href="#plans"/);
  assert.match(indexHtml, /id="plans"/);
  assert.match(indexHtml, /href="plans\.html"/);

  for (const tierToken of [
    'Self-Hosted Free',
    '$0/mo',
    'Team',
    '$29/mo',
    'Organization',
    '$79/mo',
    'Multi-Dept',
    '$299/mo',
    'Dedicated',
    'Custom',
    'No Current Traction Claimed',
  ]) {
    assert.equal(indexHtml.includes(tierToken), true, `index.html missing plans token: ${tierToken}`);
  }

  for (const detail of [
    '0 to 100 bps',
    'floor(q * bps / 10000)',
    'Per tenant cost =',
    'without implied USD conversion',
    'five operator interviews',
    'two paid pilot commitments',
    'No current traction',
  ]) {
    assert.equal(plansHtml.includes(detail), true, `plans.html missing billing detail: ${detail}`);
  }
});

test('C-GAP-19 / C-WP-08: replay demo matches replay-trace.json, enforces watermark, and exposes zero signing capability', () => {
  const demoHtml = readText('site/v2/demo.html');
  const demoJs = readText('site/v2/demo-replay.js');
  const trace = JSON.parse(readText('site/v2/assets/replay-trace.json'));

  assert.match(demoHtml, /READ-ONLY REPLAY DEMO - PREPROD SYNTHETIC FIXTURE TRACE/);
  assert.match(demoHtml, /connect-src 'none'/);
  assert.equal(trace.signingEndpointsPresent, false);
  assert.equal(trace.mode, 'static-replay');
  assert.equal(trace.v2Marker, '575032');
  assert.equal(trace.steps.length, 6);
  assert.deepEqual(REPLAY_STEPS, trace.steps);

  assert.equal(REPLAY_STEPS[4].status, 'rejected');
  assert.equal(REPLAY_STEPS[4].errorCode, 'POLICY');
  assert.match(REPLAY_STEPS[5].summary, /gatewayRequired=false/);
  assert.equal(formatLovelaceAda('2005000'), '2.005000 ADA (2005000 lovelace)');

  for (const rel of [...SITE_PAGES.map((p) => `site/v2/${p}`), 'site/v2/demo-replay.js', 'site/v2/cost-estimator.js', 'site/v2/assets/replay-trace.json']) {
    const body = readText(rel);
    assert.equal(/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/i.test(body), false, `${rel} must not invoke network APIs`);
    assert.equal(/\b(?:xprv|cardano\.enable|signTx|signData)\b/i.test(body), false, `${rel} contains forbidden signing API reference`);
  }
  for (const rel of ['site/v2/demo.html', 'site/v2/demo-replay.js', 'site/v2/cost-estimator.js', 'site/v2/assets/replay-trace.json']) {
    const body = readText(rel);
    assert.equal(/\b(?:mnemonic|skey|privateKey|secretKey)\b/i.test(body), false, `${rel} contains forbidden secret field reference`);
  }
  assert.equal(demoJs.includes('REPLAY_STEPS'), true);
});

test('C-BIZ-10: cost-demand estimator computes exact BigInt vector fees and off-chain USD margins separately', () => {
  const vectors = JSON.parse(readText('planning/v2/foundation/vectors.json'));
  for (const row of vectors.payments) {
    const est = estimateOnChainCosts({ qLovelace: row.q, feeBps: row.bps, monthlyTxCount: '1' });
    assert.equal(est.feePerTxLovelace, row.fee);
    assert.equal(est.debitPerTxLovelace, row.debit);
  }

  // Clamps bps above 100 and handles invalid inputs safely without throwing or NaN.
  const clamped = estimateOnChainCosts({ qLovelace: '1000000', feeBps: '999', monthlyTxCount: 'bad' });
  assert.equal(clamped.feeBps, '100');
  assert.equal(clamped.feePerTxLovelace, '10000');
  assert.equal(clamped.monthlyTxCount, '100');
  assert.equal(formatAda('2005000'), '2.005000 ADA');

  const freeTier = estimateTenantMargin({ tier: 'free-self-host', monthlyRevenueUsd: 0 });
  assert.equal(freeTier.positiveMargin, null);

  const positiveTeam = estimateTenantMargin({ tier: 'team-29' });
  assert.equal(positiveTeam.monthlyRevenueUsd, 29);
  assert.equal(positiveTeam.totalCostUsd, 22);
  assert.equal(positiveTeam.marginUsd, 7);
  assert.equal(positiveTeam.positiveMargin, true);

  const negativeTeam = estimateTenantMargin({ tier: 'team-29', computeUsd: 40 });
  assert.equal(negativeTeam.positiveMargin, false);

  const template = JSON.parse(readText('site/v2/assets/cost-demand-template.json'));
  assert.equal(template.status, 'TEMPLATE_NO_TRACTION_CLAIMED');
  assert.equal(template.interviewLog.length, 5);
  assert.equal(template.validationCriteria.requiredPaidPilotCommitments, 2);

  const costsHtml = readText('site/v2/costs-and-demand.html');
  assert.match(costsHtml, /cost-estimator\.js/);
  for (const op of ['OP-01', 'OP-02', 'OP-03', 'OP-04', 'OP-05']) {
    assert.equal(costsHtml.includes(op), true);
  }
});

test('C-GAP-16 / C-GAP-17: quickstart, showcase SVGs, 16 console routes, and V1/V2 isolation docs are complete', () => {
  const quickHtml = readText('site/v2/quickstart.html');
  const showHtml = readText('site/v2/showcase.html');
  const recon = JSON.parse(readText('verification/v2/legacy/reconciliation.json'));

  assert.match(quickHtml, /npm ci/);
  assert.match(quickHtml, /npm run build:v2/);
  assert.match(quickHtml, /docker compose -f deploy\/v2\/compose\.yaml up -d --wait/);
  assert.match(quickHtml, /warppact-v2 recovery-plan/);
  for (const verb of ['select', 'balance', 'permissions', 'preview', 'pay', 'status', 'receipt']) {
    assert.equal(quickHtml.includes(`warppact-v2 ${verb}`), true, `quickstart missing CLI verb ${verb}`);
  }
  assert.equal(quickHtml.includes(recon.manifestSeparation.e07dMarker), true);
  assert.equal(quickHtml.includes(recon.manifestSeparation.v2Marker), true);

  for (const svg of ['architecture-flow.svg', 'overview-preview.svg', 'policy-editor.svg', 'recovery-flow.svg']) {
    assert.equal(showHtml.includes(`assets/${svg}`), true);
    const body = readText(`site/v2/assets/${svg}`);
    assert.match(body, /<svg[^>]+role="img"/);
    assert.match(body, /<title>[^<]+<\/title>/);
    assert.match(body, /<desc>[^<]+<\/desc>/);
  }

  for (const route of [
    '/v2/overview',
    '/v2/treasury',
    '/v2/vaults',
    '/v2/agents',
    '/v2/policies',
    '/v2/commerce',
    '/v2/merchants',
    '/v2/payroll',
    '/v2/campaigns',
    '/v2/governance',
    '/v2/analytics',
    '/v2/activity',
    '/v2/developer',
    '/v2/reports',
    '/v2/security',
    '/v2/settings',
  ]) {
    assert.equal(showHtml.includes(route), true, `showcase.html missing route ${route}`);
  }
});

test('C-GAP-21 / C-INV-16: deploy/v2 compose stack enforces non-root, read-only, loopback ports, secret mounts, and valid YAML', () => {
  const compose = readText('deploy/v2/compose.yaml');
  const envExample = readText('deploy/v2/.env.example');
  const readme = readText('deploy/v2/README.md');
  const nginxConf = readText('deploy/v2/nginx-site.conf');

  const services = ['postgres', 'observer', 'api', 'gateway', 'merchant', 'web', 'site'];
  for (const svc of services) {
    assert.match(compose, new RegExp(`^  ${svc}:`, 'm'), `Missing service ${svc}`);
  }
  assert.equal((compose.match(/@sha256:[a-f0-9]{64}/g) ?? []).length, 7);
  assert.equal((compose.match(/healthcheck:/g) ?? []).length, 7);
  assert.equal((compose.match(/read_only:\s*true/g) ?? []).length, 7);
  assert.equal((compose.match(/no-new-privileges:true/g) ?? []).length, 7);
  assert.equal((compose.match(/cap_drop:\s*\r?\n\s*- ALL/g) ?? []).length, 7);
  assert.equal((compose.match(/^\s+user:\s*"(?:70:70|1000:1000|101:101)"/gm) ?? []).length, 7);

  // All host ports must bind exclusively to 127.0.0.1.
  const portLines = [...compose.matchAll(/^\s*-\s*"([^"]+:808[0-4])"/gm)].map((m) => m[1]);
  assert.equal(portLines.length, 5);
  for (const p of portLines) {
    assert.equal(p.startsWith('127.0.0.1:'), true, `Port binding must be loopback-only: ${p}`);
  }

  assert.match(compose, /WARPPACT_OBSERVER_MODE:\s*read-only/);
  assert.match(compose, /db_internal:\s*\r?\n\s*internal:\s*true/);
  assert.match(compose, /\.\.\/\.\.\/site\/v2:\/usr\/share\/nginx\/html:ro/);
  assert.match(compose, /\.\/nginx-site\.conf:\/etc\/nginx\/nginx\.conf:ro/);
  assert.match(nginxConf, /listen 8080;/);
  assert.match(nginxConf, /connect-src 'none'/);
  assert.match(envExample, /^NETWORK=preprod$/m);
  assert.match(envExample, /^WARPPACT_SECRETS_DIR=\.\/secrets$/m);
  assert.match(readme, /warppact-v2 recovery-plan/);
  assert.match(readme, /Digest-pin/i);

  // Verify docker compose config validates clean syntax when docker CLI is installed.
  execFileSync('docker', ['compose', '-f', 'deploy/v2/compose.yaml', 'config', '--quiet'], {
    cwd: ROOT,
    timeout: 15000,
    encoding: 'utf8',
  });
});
