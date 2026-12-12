// E03-T03 under D13: restricted direct ADA purchase and merchant resource release. Offline acceptance only.
// The Preprod payment and delivery evidence is recorded in planning/progress/E03.md, not produced here.
import test from 'node:test';
import '../../off-chain/commerce/tests/probe.test.mjs';

// The assignment's facilitator purchase was not achieved (hosted verify FAIL, self-host removed by D13).
test('P0-07 / G4 x402 purchase through a facilitator',{todo:'INCOMPLETE: script-funded payer not supported by the hosted facilitator'});
