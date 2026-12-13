// Pay one merchant from a V2 vault and print the receipt.
//
//   WP_GATEWAY_PORT=8083 WP_AGENT_TOKEN_FILE=... node off-chain/sdk/examples/v2-pay.mjs \
//     <network> <org> <account> <merchant> <lovelace> [intentKey digest]
//
// The key and digest go to stderr before anything is paid. If the outcome is
// unknown, run again with both: the gateway returns the same operation and
// does not pay twice.
import {realpathSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createClientV2, loadCliEnvConfig} from '@warppact/sdk/v2';

export async function payMerchant({client, vault, merchant, amount, intentKey, digest, log = () => {}}) {
  const intent = {
    key: intentKey ?? crypto.randomUUID(),
    merchant,
    asset: {policy: '', name: ''},
    q: amount,
    rail: 'direct',
    quoteId: null,
    resource: null,
  };
  const approved = digest ?? (await client.preview(vault, intent)).digest;
  log(`intentKey ${intent.key} digest ${approved}`);

  const started = await client.pay(vault, intent, approved);
  const operation = await client.waitForOperation(vault, started.id, {timeoutMs: 180_000});
  const receipt = operation.receiptId ? await client.receipt(vault, operation.receiptId) : null;
  return {intentKey: intent.key, digest: approved, operation, receipt};
}

async function main() {
  const [network, org, account, merchant, amount, intentKey, digest] = process.argv.slice(2);
  if (!amount || Boolean(intentKey) !== Boolean(digest)) {
    throw new Error('usage: v2-pay.mjs <network> <org> <account> <merchant> <lovelace> [intentKey digest]');
  }
  const result = await payMerchant({
    client: createClientV2(loadCliEnvConfig(process.env)),
    vault: {network, org, account},
    merchant,
    amount,
    intentKey,
    digest,
    log: line => process.stderr.write(`${line}\n`),
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch(error => {
    process.stderr.write(`${error.code ?? error.message}\n`);
    process.exitCode = 1;
  });
}
