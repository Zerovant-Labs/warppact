import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {VERB_SPECS, MERCHANT_TOOL_SPECS, createClientV2} from '@warppact/sdk/v2';
import {createClient} from '@warppact/sdk';

const run = promisify(execFile);
const script = path => fileURLToPath(new URL(path, import.meta.url));
const NETWORK = 'ab'.repeat(32);
const ORG = '22222222-2222-4222-8222-222222222222';
const ACCOUNT = 'cd'.repeat(28);
const MERCHANT = 'ef'.repeat(32);
const TOKEN = 'wp2.11111111-1111-4111-8111-111111111111.agentToken0123456789abcdef';
const DIGEST = '12'.repeat(32);
const OP = '33333333-3333-4333-8333-333333333333';
const RECEIPT = '44444444-4444-4444-8444-444444444444';
const TX = '56'.repeat(32);

/** Canned gateway: enough of the wire contract to drive one direct payment. */
async function withGateway(work) {
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push({method: req.method, path: req.url, auth: req.headers.authorization, body});
    const reply = value => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(value));
    };
    const url = req.url.split('?')[0];
    const intent = body ? JSON.parse(body).intent ?? JSON.parse(body) : null;
    const operation = {id: OP, status: 'confirmed', tx: TX, delivery: 'none', receiptId: RECEIPT};
    if (url.endsWith('/previews') || url.endsWith('/preview')) {
      reply({
        ref: `${TX}#0`, version: '0', q: intent.q, fee: '5000', reserve: '2000000', networkFee: '300000',
        attachment: '0', collateral: '5000000', upper: '1800000000000', digest: DIGEST,
      });
    } else if (url.endsWith('/operations') && req.method === 'POST') {
      reply({...operation, status: 'submitted', receiptId: null});
    } else if (url.includes('/operations/')) {
      reply(operation);
    } else if (url.includes('/receipts/')) {
      reply({
        id: RECEIPT, op: OP, tx: TX, point: {slot: '1', block: '78'.repeat(32)}, asset: {policy: '', name: ''},
        q: '2000000', fee: '5000', networkFee: '300000', collateralLoss: '0', merchant: MERCHANT,
        resourceHash: null, delivery: 'none',
      });
    } else {
      res.statusCode = 404;
      reply({code: 'ABSENT', op: null, retryable: false});
    }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const dir = mkdtempSync(join(tmpdir(), 'wp-sdk-v2-'));
  const tokenFile = join(dir, 'agent-token');
  writeFileSync(tokenFile, TOKEN, {mode: 0o600});
  const env = {...process.env, WP_GATEWAY_PORT: String(server.address().port), WP_AGENT_TOKEN_FILE: tokenFile};
  try {
    await work({calls, env});
  } finally {
    server.close();
    rmSync(dir, {recursive: true, force: true});
  }
}

test('both SDK versions resolve by package name', () => {
  assert.equal(typeof createClient, 'function');
  assert.equal(typeof createClientV2, 'function');
});

test('the example pays once, and a rerun with the saved key and digest sends the same request', async () => {
  await withGateway(async ({calls, env}) => {
    const example = script('../../../examples/v2-pay.mjs');
    const args = [example, NETWORK, ORG, ACCOUNT, MERCHANT, '2000000'];
    const first = JSON.parse((await run(process.execPath, args, {env})).stdout);
    assert.equal(first.operation.status, 'confirmed');
    assert.equal(first.receipt.tx, TX);
    assert.equal(first.digest, DIGEST);

    const again = JSON.parse(
      (await run(process.execPath, [...args, first.intentKey, first.digest], {env})).stdout,
    );
    assert.equal(again.intentKey, first.intentKey);

    const payments = calls.filter(c => c.method === 'POST' && c.path.endsWith('/operations'));
    assert.equal(payments.length, 2);
    assert.equal(payments[0].body, payments[1].body);
    assert.ok(calls.every(c => c.auth === `Bearer ${TOKEN}`));
  });
});

test('the CLI runs from source, reads its token from the file and never prints it', async () => {
  await withGateway(async ({env}) => {
    const cli = script('../cli.ts');
    const help = await run(process.execPath, [cli, 'help'], {env});
    assert.match(help.stdout, /warppact-v2 pay/);
    const status = await run(
      process.execPath,
      [cli, 'status', '--network', NETWORK, '--org', ORG, '--account', ACCOUNT, '--op', OP],
      {env},
    );
    assert.equal(JSON.parse(status.stdout).status, 'confirmed');
    assert.ok(!`${status.stdout}${status.stderr}`.includes(TOKEN));
    await assert.rejects(
      run(process.execPath, [cli, 'balance', '--network', NETWORK, '--org', ORG, '--account', ACCOUNT, '--token', TOKEN], {env}),
    );
  });
});

test('a real MCP client connects over stdio and sees the documented tools only', async () => {
  await withGateway(async ({env}) => {
    const client = new Client({name: 'sdk-v2-check', version: '0.0.0'});
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [script('../mcp.ts'), '--network', NETWORK, '--org', ORG, '--account', ACCOUNT],
        env: {WP_AGENT_TOKEN_FILE: env.WP_AGENT_TOKEN_FILE, WP_GATEWAY_PORT: env.WP_GATEWAY_PORT},
      }),
    );
    try {
      const {tools} = await client.listTools();
      assert.deepEqual(
        tools.map(t => t.name).sort(),
        [...VERB_SPECS, ...MERCHANT_TOOL_SPECS].map(s => s.mcpTool).sort(),
      );
      const status = await client.callTool({name: 'wallet_status', arguments: {base: {network: NETWORK, org: ORG, account: ACCOUNT}, opId: OP}});
      assert.ok(!status.isError, JSON.stringify(status));
      assert.match(JSON.stringify(status), /confirmed/);
    } finally {
      await client.close();
    }
  });
});
