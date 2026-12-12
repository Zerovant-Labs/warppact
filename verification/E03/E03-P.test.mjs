// E03-P offline verdict record. No network: it checks the recorded public values and the verdict rules, and re-runs nothing.
// The probe was run once by the operator on 2026-12-12; request and response bodies are not reproduced here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {classifyVerification,classifySettlement} from '../../off-chain/commerce/dist/index.js';

globalThis.fetch=async()=>{throw new Error('E03-P record must not use the network');};
const RECORD=Object.freeze({
  facilitatorProfile:'hosted',verifyVerdict:'FAIL',httpStatus:200,
  invalidReason:'invalid_exact_cardano_payload_phase1_invalid',settleResult:'NOT_INVOKED',disposition:'retired',
  txId:'c45adba3e965ae5e4db6923118744d175b6d770c41b9e99efdd00c8c8998c747',
  requestSha256:'7cac80d8b8f6bed94a8f343e8af40c66b5bce3725b8db9515cab4b973306990e',
  responseSha256:'38026cf65e3675ce9c3d0c3270cf28f794e0a26bf3ed3f9b0724c61cc812260c',
  resourceHash:'aaf14f35a482f9d70f1db588a3a34cdd87ef9d58c706f32da014950b38b2ea3b',
});

test('E03-P: the recorded answer is a definitive FAIL, never a pass or a settlement',()=>{
  const body=new TextEncoder().encode(JSON.stringify({isValid:false,invalidReason:RECORD.invalidReason}));
  assert.deepEqual(classifyVerification(RECORD.httpStatus,body),{verdict:RECORD.verifyVerdict,invalidReason:RECORD.invalidReason});
  assert.notEqual(classifySettlement(RECORD.httpStatus,body,RECORD.txId).state,'success');
});

test('E03-P: the progress record carries the public evidence and leaves x402 incomplete',()=>{
  const progress=readFileSync(new URL('../../planning/progress/E03.md',import.meta.url),'utf8');
  for(const value of Object.values(RECORD))assert.ok(progress.includes(String(value)),String(value));
  assert.match(progress,/P0-07 and G4 x402 INCOMPLETE|P0-07 and G4 x402 stay INCOMPLETE/);
});
