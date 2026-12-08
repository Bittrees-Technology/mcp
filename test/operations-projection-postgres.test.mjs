import test from 'node:test';
import assert from 'node:assert/strict';
import {userInfo} from 'node:os';
import {PostgresStore,emptyState} from '../src/service/store.mjs';
import {Operations,STALE_MS} from '../src/service/operations.mjs';
import {OPERATIONS_SNAPSHOT_SQL} from '../src/service/operations-snapshot.mjs';

test('isolated PostgreSQL status projection parity, bytes, fallback and concurrent snapshots',
 {skip:!process.env.MCP_STATUS_TEST_SOCKET,timeout:15000},async t=>{
 assert.equal(process.env.MCP_STATUS_TEST_SOCKET,'/tmp');assert.equal(process.env.MCP_STATUS_TEST_PORT,'58941');
 assert.equal(process.env.MCP_STATUS_TEST_DATABASE,'mcp_status_projection_fixture_20261208');
 const driver=await import('pg'),{Pool}=driver.default??driver;
 const pool=new Pool({host:'/tmp',port:58941,database:'mcp_status_projection_fixture_20261208',user:userInfo().username,max:4,connectionTimeoutMillis:1500,statement_timeout:5000});
 t.after(()=>pool.end());
 assert.equal((await pool.query("SELECT current_setting('listen_addresses') AS address")).rows[0].address,'');
 // Deliberately allow malformed synthetic bodies to exercise conservative
 // read fallback. This is not a production schema/authorization rehearsal.
 await pool.query('CREATE SCHEMA IF NOT EXISTS mcp');
 await pool.query('CREATE TABLE IF NOT EXISTS mcp.bittrees_mcp_state(id integer PRIMARY KEY CHECK(id=1),body jsonb NOT NULL)');
 const reset=async state=>{if(state===null)await pool.query('DELETE FROM mcp.bittrees_mcp_state');else await pool.query('INSERT INTO mcp.bittrees_mcp_state(id,body) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET body=EXCLUDED.body',[state]);};
 const source=async()=>JSON.stringify((await pool.query('SELECT body FROM mcp.bittrees_mcp_state WHERE id=1')).rows);
 const metrics=[];
 function instrument({legacy=false,full=false,onProjection}={}){
  let queries=0,selects=0,bodyBytes=0,rowBytes=0,connections=0,writes=0,projected;
  const wrapped={async connect(){connections++;const c=await pool.connect();return {release:()=>c.release(),async query(sql,args){
   queries++;if(sql.startsWith('UPDATE'))writes++;
   const r=await c.query(sql,args);
   if(sql===OPERATIONS_SNAPSHOT_SQL||sql.startsWith('SELECT body ')){
    selects++;for(const row of r.rows){if(row.body!=null)bodyBytes+=Buffer.byteLength(JSON.stringify(row.body));rowBytes+=Buffer.byteLength(JSON.stringify(row));if('projected'in row)projected=row.projected;}
   }
   if(sql===OPERATIONS_SNAPSHOT_SQL)await onProjection?.();return r;
  }};}};
  const store=new PostgresStore(wrapped,{allowLegacy:legacy});if(full)store.readOperationsSnapshot=undefined;
  return {operations:new Operations({store},{clock:()=>1000000}),stats:()=>({queries,selects,bodyBytes,rowBytes,connections,writes,projected})};
 }
 async function compare(name,state,legacy=false){
  await reset(state);const beforeState=await source(),baseline=instrument({legacy,full:true}),next=instrument({legacy});
  let expected,actual,oldError,newError;
  try{expected=await baseline.operations.snapshot();}catch(e){oldError={name:e.name,message:e.message};}
  try{actual=await next.operations.snapshot();}catch(e){newError={name:e.name,message:e.message};}
  assert.deepEqual(newError,oldError,name+' failure');assert.deepEqual(actual,expected,name+' snapshot');
  assert.equal(await source(),beforeState,name+' mutated source');
  for(const f of [baseline,next]){const n=f.stats();assert.equal(n.connections,1);assert.equal(n.selects,1);assert.equal(n.queries,5);assert.equal(n.writes,0);}
  const row={name,before:baseline.stats(),after:next.stats(),failed:Boolean(newError)};metrics.push(row);return row;
 }
 const base=emptyState();
 base.audit=[{privateFixturePadding:'EXCLUDED_PRIVATE_FIXTURE_'+'x'.repeat(524288)}];
 base.automations.retained={status:'cancelled',privateTitle:'EXCLUDED_PRIVATE_FIXTURE_'};
 base.runs.history={status:'succeeded',privateNote:'EXCLUDED_PRIVATE_FIXTURE_'};base.runs.deferred={status:'deferred'};
 base.aiDispatchOutbox.accepted={state:'accepted',privateReceipt:'EXCLUDED_PRIVATE_FIXTURE_'};
 base.operations={privateMetadata:'EXCLUDED_PRIVATE_FIXTURE_',worker:{state:'succeeded',lastSuccessAt:999999,lastCronSuccessAt:999999,source:'vercel-cron',startedAt:999999,finishedAt:999999,leaseUntil:0,samples:[{startedAt:1,privateExtra:'EXCLUDED_PRIVATE_FIXTURE_'},{startedAt:300001}],lastResult:{processed:0},lastError:null,privateExtra:'EXCLUDED_PRIVATE_FIXTURE_'}};
 await t.test('retained history returns a small projection without extra SQL or source mutation',async()=>{
  const row=await compare('retained-history',base);assert.equal(row.after.projected,true);assert.equal(row.after.bodyBytes,0);assert(row.before.bodyBytes>524288);assert(row.after.rowBytes<1000);
  const raw=(await pool.query(OPERATIONS_SNAPSHOT_SQL)).rows[0];assert(!JSON.stringify(raw).includes('EXCLUDED_PRIVATE_FIXTURE_'));
 });
 await t.test('exact staleness boundaries, manual freshness, lease states and output nulls',async()=>{
  for(const age of [STALE_MS-1,STALE_MS,STALE_MS+1]){
   const s=structuredClone(base);s.operations.worker.lastSuccessAt=1000000-age;s.operations.worker.lastCronSuccessAt=1;s.operations.worker.source='manual-worker';await compare('age-'+age,s);
  }
  for(const kind of ['not-observed','null-worker','empty-worker','running','stalled','failed','null-samples','missing-sample-time','odd-public-values']){
   const s=structuredClone(base),w=s.operations.worker;
   if(kind==='not-observed')delete s.operations;if(kind==='null-worker')s.operations.worker=null;if(kind==='empty-worker')s.operations.worker={};
   if(kind==='running'||kind==='stalled'){w.state='running';w.leaseUntil=kind==='running'?2000000:1;}
   if(kind==='failed')w.state='failed';if(kind==='null-samples')w.samples=null;if(kind==='missing-sample-time')w.samples=[{}, {startedAt:null}];
   if(kind==='odd-public-values'){w.lastSuccessAt='bad';w.lastResult=false;w.lastError=0;}
   await compare(kind,s);
  }
 });
 await t.test('uncertain, malformed, legacy and missing states retain original failure behavior',async()=>{
  for(const [name,alter] of [
   ['null-run',s=>{s.runs.bad=null;}],['primitive-run',s=>{s.runs.bad='text';}],['array-runs',s=>{s.runs=[{status:'deferred'}];}],
   ['missing-runs',s=>{delete s.runs;}],['null-runs',s=>{s.runs=null;}],['bad-samples',s=>{s.operations.worker.samples='wrong';}],
   ['null-sample',s=>{s.operations.worker.samples=[{},null];}],['bad-worker',s=>{s.operations.worker='odd';}],
   ['invalid-version',s=>{s.version=3;}],['invalid-dispatch',s=>{s.aiDispatchVersion=0;}],['null-connections',s=>{s.aiConnections=null;}],
  ]){const s=structuredClone(base);alter(s);const row=await compare(name,s);assert.equal(row.after.projected,false);assert(row.after.bodyBytes>0);}
  const legacy={version:1,profiles:{},rules:{},automations:{},runs:{},audit:[]};await compare('legacy-denied',legacy);await compare('legacy-allowed',legacy,true);
  await compare('missing-row',null);
 });
 await t.test('a locked concurrent update is read as one committed worker/count snapshot',async()=>{
  await reset(base);const writer=await pool.connect();
  try{
   await writer.query('BEGIN');
   const changed=structuredClone(base);changed.operations.worker.source='manual-worker';changed.operations.worker.lastCronSuccessAt=1;changed.runs.more={status:'deferred'};
   await writer.query('UPDATE mcp.bittrees_mcp_state SET body=$1 WHERE id=1',[changed]);
   const read=instrument();let done=false;const pending=read.operations.snapshot().then(x=>{done=true;return x;});
   await new Promise(r=>setTimeout(r,25));assert.equal(done,false);
   await writer.query('COMMIT');const result=await pending;
   assert.equal(result.source,'manual-worker');assert.equal(result.lastScheduledSuccessAt,1);assert.equal(result.deferredOccurrences,2);assert.equal(read.stats().selects,1);
  }finally{await writer.query('ROLLBACK');writer.release();}
 });
 await t.test('reader snapshot stays consistent when a writer queues behind its lock',async()=>{
  await reset(base);let entered,release;const observed=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
  const reader=instrument({onProjection:async()=>{entered();await gate;}});const pending=reader.operations.snapshot();await observed;
  const writer=await pool.connect();const changed=structuredClone(base);changed.operations.worker.source='manual-worker';changed.runs.more={status:'deferred'};
  let committed=false;const update=writer.query('UPDATE mcp.bittrees_mcp_state SET body=$1 WHERE id=1',[changed]).then(()=>{committed=true;});
  try{
   await new Promise(r=>setTimeout(r,25));assert.equal(committed,false);release();const original=await pending;await update;
   assert.equal(original.source,'vercel-cron');assert.equal(original.deferredOccurrences,1);
   const fresh=await instrument().operations.snapshot();assert.equal(fresh.source,'manual-worker');assert.equal(fresh.deferredOccurrences,2);
  }finally{release();await Promise.allSettled([pending,update]);writer.release();}
 });
 t.diagnostic(JSON.stringify({fixtureOnly:true,comparisons:metrics.length,measurements:metrics}));
});
