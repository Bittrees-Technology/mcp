import test from 'node:test';
import assert from 'node:assert/strict';
import {PostgresStore,emptyState} from '../src/service/store.mjs';
import {Operations,STALE_MS} from '../src/service/operations.mjs';
import {OPERATIONS_SNAPSHOT_SQL} from '../src/service/operations-snapshot.mjs';
function fixture(row){
 const calls=[];
 const store=new PostgresStore({async connect(){return {release(){calls.push('release');},async query(sql){calls.push(sql);return {rows:sql===OPERATIONS_SNAPSHOT_SQL?(row===null?[]:[structuredClone(row)]):[]};}};}});
 return {store,calls,operations:new Operations({store},{clock:()=>1000000})};
}
test('dedicated projected read never invokes mutable transaction and keeps one state SELECT',async()=>{
 const f=fixture({projected:true,worker:null,deferred_occurrences:0});
 f.store.transaction=()=>assert.fail('mutable API used');
 assert.equal((await f.operations.snapshot()).state,'not-observed');
 assert.equal(f.calls.filter(x=>x===OPERATIONS_SNAPSHOT_SQL).length,1);assert.equal(f.calls.length,6);
 assert(!f.calls.some(x=>x.startsWith('UPDATE')));assert(f.calls.includes('COMMIT'));assert.equal(f.calls.at(-1),'release');
});
test('projected render preserves exact stale threshold and manual/scheduled separation',async()=>{
 for(const offset of [STALE_MS-1,STALE_MS,STALE_MS+1]){
  const f=fixture({projected:true,worker:{state:'succeeded',lastSuccessAt:1000000-offset,lastCronSuccessAt:1,source:'manual-worker',samples:[]},deferred_occurrences:2});
  const s=await f.operations.snapshot();assert.equal(s.state,offset>STALE_MS?'stale':'healthy');assert.equal(s.scheduledState,'stale');assert.equal(s.lastScheduledSuccessAt,1);assert.equal(s.deferredOccurrences,2);
 }
});
test('same-row fallback validates original state, renders original malformed errors and rolls back',async()=>{
 const s=emptyState();s.runs.bad=null;const f=fixture({projected:false,body:s});
 await assert.rejects(f.operations.snapshot(),TypeError);assert(f.calls.includes('ROLLBACK'));assert(!f.calls.includes('COMMIT'));
 const missing=fixture(null);await assert.rejects(missing.operations.snapshot(),/Store not initialized/);
 const invalid=fixture({projected:false,body:{version:3}});await assert.rejects(invalid.operations.snapshot(),/Store migration required/);
});
test('legacy fallback respects existing allowLegacy and retains non-Postgres store support',async()=>{
 const state={version:1,profiles:{},rules:{},automations:{},runs:{},audit:[]};
 const f=fixture({projected:false,body:state});await assert.rejects(f.operations.snapshot(),/Store migration required/);
 f.store.allowLegacy=true;assert.equal((await f.operations.snapshot()).state,'not-observed');
 const ordinary=new Operations({store:{transaction:async fn=>fn(emptyState())}},{clock:()=>1000000});assert.equal((await ordinary.snapshot()).state,'not-observed');
});
