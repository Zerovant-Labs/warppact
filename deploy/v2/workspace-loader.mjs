import { register } from 'node:module';

const hooksSource = `
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const WORKSPACE_MAP = new Map([
  ['@warppact/contracts-v2', '/app/shared/v2/index.ts'],
  ['@warppact/v1', '/app/shared/v1/dist/index.js'],
  ['@warppact/engine', '/app/off-chain/engine/src/index.ts'],
  ['@warppact/engine/browser', '/app/off-chain/engine/dist/browser.bundle.js'],
  ['@warppact/gateway', '/app/off-chain/gateway/src/index.ts'],
  ['@warppact/commerce', '/app/off-chain/commerce/src/index.ts'],
  ['@warppact/sdk', '/app/off-chain/sdk/src/index.ts'],
  ['@warppact/sdk/v2', '/app/off-chain/sdk/src/v2/index.ts'],
  ['@warppact/web', '/app/off-chain/web/src/index.ts'],
]);

export async function resolve(specifier, context, nextResolve) {
  const mapped = WORKSPACE_MAP.get(specifier);
  if (mapped && existsSync(mapped)) {
    return { shortCircuit: true, url: pathToFileURL(mapped).href };
  }
  return nextResolve(specifier, context);
}
`;

register(`data:text/javascript;base64,${Buffer.from(hooksSource, 'utf8').toString('base64')}`);
