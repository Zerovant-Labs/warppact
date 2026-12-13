import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {readFileSync, existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import * as c from '../../shared/v2/index.ts'

process.chdir(fileURLToPath(new URL('../../', import.meta.url)))
const read = p => readFileSync(p, 'utf8')
const json = p => JSON.parse(read(p))
const git = (...args) => execFileSync('git',args,{encoding:'utf8'}).trimEnd()
const task = process.argv[2]
const map = json('planning/v2/foundation/ownership.json')
const entry = map[task?.slice(0,3)]
assert(entry && [entry.branchA,entry.branchB].includes('v2/'+task),'Unknown assignment')
const roots = Object.values(map).flatMap(x=>x.roots)
for (const [i,a] of roots.entries()) for (const b of roots.slice(i+1))
  assert(a!==b && !a.startsWith(b+'/') && !b.startsWith(a+'/'), 'Overlapping ownership')
const rows = read('planning/v2/02-REQUIREMENTS.md').split('\n').filter(l=>l.includes('|C-')).map(l=>l.split('|'))
assert.equal(rows.length,116)
assert.equal(new Set(rows.map(r=>r[1])).size,116)
for (const [,id,gate,worker,code] of rows) {
  assert.equal(map[gate].worker,worker)
  assert.equal(code,'C-'+id)
  if (worker!=='Lead') assert(read('planning/v2/execution/'+worker+'.md').includes(code))
}
const vector = json('planning/v2/foundation/vectors.json')
const registry = json('blueprint/v2/registry.json')
assert.deepEqual(registry.constructors,vector.abi)
assert.deepEqual(Object.keys(c.actions),vector.abi.map(a=>a.action))
vector.abi.forEach((a,i)=>assert.equal(a.index,String(i)))
for (const v of vector.amounts.accept) assert.equal(c.amount(v),v)
for (const v of vector.amounts.reject) assert.throws(()=>c.amount(v))
for (const row of vector.payments) {
  const q=BigInt(row.q), fee=q*BigInt(row.bps)/10000n
  assert.equal(String(fee),row.fee)
  assert.equal(String(q+fee),row.debit)
  assert.equal(q+fee<=BigInt(row.available),row.expected==='allow')
}
for (const row of vector.day)
  assert.equal(BigInt(row.lower)/86400000n===(BigInt(row.upper)-1n)/86400000n,row.expected==='allow')
const i=json('spec/v2/intent.json'), wire=read('spec/v2/intent.canonical')
assert.equal(c.encode(c.intent,i),wire)
assert.deepEqual(c.decode(c.intent,wire),i)
assert.throws(()=>c.decode(c.intent,'{"q":"1",'+wire.slice(1)))
for (const patch of [{q:'0'},{q:1},{rail:'x402'},{extra:true},{asset:{policy:'',name:'00'}}])
  assert.throws(()=>c.intent({...i,...patch}))
const env={ref:'ab'.repeat(32)+'#0',nonce:'0',version:'0',reserveIncrease:'0',action:{name:'Fund',asset:i.asset,q:i.q}}
assert.deepEqual(c.decode(c.envelope,c.encode(c.envelope,env)),env)
assert.throws(()=>c.action({name:'Close',q:'1'}))
assert.throws(()=>c.action({name:'Sign'}))
const lock=json('package-lock.json').packages
assert.deepEqual(lock[''].workspaces,json('package.json').workspaces)
assert.equal(lock['node_modules/@warppact/contracts-v2'].resolved,'shared/v2')
console.log('M00 local schema, fixture, register and ownership checks passed. No ledger verdict.')
if(task!=='M00B'){
  assert.equal(git('branch','--show-current'),'v2/'+task)
  const base=process.env.BASE
  assert(/^[0-9a-f]{40}$/.test(base??''),'Set BASE to accepted predecessor SHA')
  git('merge-base','--is-ancestor',base,'HEAD')
  assert(git('show',base+':planning/v2/integration-ledger.md').split('\n').includes('M00B ACCEPTED FOR FIRST WAVE'),'First wave held')
  const paths=['diff','--no-renames','--name-only','-z',base]
  const changes=[git(...paths),git('ls-files','--others','--exclude-standard','-z')].flatMap(s=>s.split('\0')).filter(Boolean)
  assert(changes.length,'Empty assignment')
  for(const p of changes) assert(entry.roots.some(r=>p===r || p.startsWith(r+'/')),'Unowned: '+p)
  const folder=entry.roots.find(r=>!r.endsWith('.ak'))
  const suite=folder+'/checks/'+task+'.test.mjs'
  assert(existsSync(suite),'Supply focused tests at '+suite)
  const result=execFileSync(process.execPath,['--test','--test-reporter=tap',suite],{encoding:'utf8'})
  process.stdout.write(result)
  assert(/^# pass [1-9]\d*$/m.test(result) && /^# skipped 0$/m.test(result) && /^# todo 0$/m.test(result))
  console.log('Targeted checks only. Gate acceptance requires independent evidence review.')
}
