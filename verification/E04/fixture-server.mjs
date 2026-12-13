// TEST SCOPE ONLY. The real gateway over the scripted test adapter, for E05/E06 to exercise
// scoped reads, permissions, requests and status before live integration. Every balance,
// transaction and receipt it returns is fabricated.
//
//   npm run build --workspace @warppact/v1 && npm run build --workspace @warppact/gateway
//   node verification/E04/fixture-server.mjs <new-empty-private-directory> [console-origin]
//
// Writes agent.token (mode 0600) there and prints the URL, account and a pairing code.
// Direct intents must pay 3000000 lovelace to the fixture merchant to reach "confirmed".
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {openStore,createAuth,loadSecret,createGateway,createGatewayServer,createOwnerActivity} from '@warppact/gateway';
import {accountId,fixtureClock,ownerKeyHash,seedRef} from '@warppact/v1/testing';
import {createMerchant,createWallet,createWorld,included} from './fixtures.mjs';

export async function startFixtureServer(directory,{origin='http://127.0.0.1:8541',port=0}={}) {
  const store=openStore(join(directory,'gateway.sqlite'),{exclusive:true});
  const pepper=loadSecret(join(directory,'auth.key'),{create:true});
  const world=createWorld();
  world.view['*']=included();
  const clock=()=>fixtureClock;
  const gateway=createGateway({store,wallet:createWallet(world),commerce:createMerchant(world),network:'preprod',clock});
  const auth=createAuth(store,pepper,clock);
  auth.registerPrincipal('fixture-agent',accountId,['read','preview','pay']);
  const tokenFile=join(directory,'agent.token');
  writeFileSync(tokenFile,auth.issueToken('fixture-agent').token,{mode:0o600,flag:'wx'});
  const activity=createOwnerActivity({store,pepper,network:'preprod',clock,activity:gateway.activity});
  activity.registerAccount({accountId,ownerKeyHash,seedRef,scriptHash:'55'.repeat(28),blueprintHash:'bb'.repeat(32),
    creationTxId:'dd'.repeat(32),genesisHash:'ee'.repeat(32)});
  const server=createGatewayServer({gateway,auth,owner:{activity,origin}});
  const bound=await server.listen(port);
  const stop=gateway.start(500);
  return {
    url:`http://127.0.0.1:${bound}`,accountId,tokenFile,pairingCode:activity.createPairingCode(accountId),origin,
    async close(){await stop();await server.close();store.close();},
  };
}

if(import.meta.filename===process.argv[1]){
  const [directory,origin]=process.argv.slice(2);
  if(!directory){console.error('Give a new empty private directory');process.exit(2);}
  const fixture=await startFixtureServer(directory,{origin,port:Number(process.env.WP_GATEWAY_PORT??0)});
  console.log(JSON.stringify({environment:'FIXTURE',url:fixture.url,accountId,tokenFile:fixture.tokenFile,pairingCode:fixture.pairingCode,consoleOrigin:fixture.origin}));
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>void fixture.close().then(()=>process.exit(0)));
}
