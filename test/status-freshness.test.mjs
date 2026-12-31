import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {metadataFreshness,toolSyncStatus,serviceStatus,statusPage} from '../src/service/status.mjs';
import {createMcpHandler} from '../src/service/http.mjs';
import {CATALOG} from '../src/ecosystem/catalog.mjs';
import {emptyState} from '../src/service/store.mjs';
const now=Date.parse('2026-12-13T12:35:00Z'),at=new Date(now-60000).toISOString();
const success=()=>({state:'synced',checkedAt:at,apps:[{projectId:'chat',state:'synced',toolCount:0}]});
const status=()=>serviceStatus({catalog:CATALOG,operations:{snapshot:async()=>({state:'healthy',scheduledState:'healthy'})},release:'test',cronConfigured:true,observeRoles:async()=>({state:'not-checked'}),clock:()=>now});

test('tool freshness retains the strict three-hour boundary',()=>{
 assert.equal(metadataFreshness(now-10800000,10800000,now),'recent');
 assert.equal(metadataFreshness(now-10800001,10800000,now),'stale');
});
test('catalog freshness retains the strict twelve-hour boundary',()=>{
 assert.equal(metadataFreshness(now-43200000,43200000,now),'recent');
 assert.equal(metadataFreshness(now-43200001,43200000,now),'stale');
});
test('missing, malformed, out-of-range and future timestamps cannot be recent',()=>{
 for(const value of [undefined,null,'','invalid-date',Infinity,1e100,0,false,{},new Date(),now+1])
  assert.equal(metadataFreshness(value,10800000,now),'unknown',String(value));
 assert.equal(metadataFreshness(at,-1,now),'unknown');
 assert.equal(metadataFreshness(at,10800000,NaN),'unknown');
});
test('manual success may refresh the snapshot but cannot establish automatic recovery',()=>{
 const p=toolSyncStatus(success(),now);
 assert.equal(p.lastAttempt.freshness,'recent');assert.equal(p.lastSuccessfulSnapshot.at,at);
 assert.equal(p.lastSuccessfulSnapshot.evidence,'current-fully-synced-report');
 assert.equal(p.automaticSync.state,'not-verified');assert.equal(p.automaticSync.lastScheduledSuccessAt,null);
 assert.equal(p.lastAttempt.trigger,'not-recorded');assert.equal(p.freshnessBasis,'last-attempt');
});
test('unrecorded event fields cannot be promoted into scheduled execution evidence',()=>{
 const p=toolSyncStatus({...success(),event:'schedule',trigger:'schedule',lastScheduledSuccessAt:at},now);
 assert.equal(p.automaticSync.state,'not-verified');assert.equal(p.automaticSync.lastScheduledSuccessAt,null);
});
test('a recent partial or failed attempt cannot refresh retained success evidence',()=>{
 for(const state of ['partial','failed']){
  const p=toolSyncStatus({...success(),state,apps:[{state:'unavailable-or-invalid',retainedPrevious:true}]},now);
  assert.equal(p.freshness,'recent');assert.equal(p.freshnessBasis,'last-attempt');
  assert.equal(p.lastSuccessfulSnapshot.at,null);assert.equal(p.lastSuccessfulSnapshot.freshness,'unknown');
  assert.equal(p.automaticSync.state,'not-verified');
 }
});
test('contradictory, empty or absent app evidence does not attest a successful snapshot',()=>{
 for(const apps of [[],undefined,[{state:'synced',retainedPrevious:true}],[{state:'unavailable-or-invalid'}],[null]]){
  assert.equal(toolSyncStatus({...success(),apps},now).lastSuccessfulSnapshot.at,null);
 }
});
test('malformed or future attempts cannot attest snapshot success',()=>{
 for(const checkedAt of ['invalid-date',new Date(now+86400000).toISOString()]){
  const p=toolSyncStatus({...success(),checkedAt},now);
  assert.equal(p.freshness,'unknown');assert.equal(p.lastAttempt.at,null);
  assert.equal(p.lastSuccessfulSnapshot.at,null);
 }
});
test('service status uses the new projection and leaves the worker heartbeat separate',async()=>{
 const actual=JSON.parse(readFileSync(new URL('../data/tool-sync-status.json',import.meta.url)));
 const t=Date.parse(actual.checkedAt)+10800001;let reads=0;
 const s=await serviceStatus({catalog:CATALOG,operations:{snapshot:async()=>{reads++;return {state:'healthy',scheduledState:'healthy'};}},release:'test',cronConfigured:true,observeRoles:async()=>({state:'not-checked'}),clock:()=>t});
 assert.equal(reads,1);assert.equal(s.tools.freshness,'stale');assert.equal(s.tools.freshnessBasis,'last-attempt');
 assert.equal(s.tools.automaticSync.state,'not-verified');assert.equal(s.scheduler.scheduledState,'healthy');
});
test('malformed dates across the actual status page render safely',async()=>{
 const s=await status();s.checkedAt='invalid-date';s.catalog.lastSuccessAt='invalid-date';
 s.tools={...s.tools,...toolSyncStatus({...success(),checkedAt:'invalid-date'},now)};
 s.scheduler.lastSuccessAt='invalid-date';s.scheduler.lastScheduledSuccessAt=1e100;
 s.backups.checkedAt='invalid-date';
 for(const p of s.projects){p.toolCheckedAt='invalid-date';p.website.checkedAt='invalid-date';}
 const html=statusPage(s);assert(html.includes('Not observed'));assert(html.includes('Last successful snapshot: Not observed / unknown'));
 assert(html.includes('Automatic manifest updates: not-verified'));
 assert(html.includes('A successful manual update does not verify scheduled delivery.'));
});
test('isolated public HTML and JSON agree for legacy, scheduled and manual snapshots',()=>{
 // The sync workflow generates its report before npm test. Use explicit data
 // in a fresh process, so neither that report nor ambient CI context owns this fixture.
 for(const event of ['not-recorded','schedule','workflow_dispatch']){
  const fixture={state:'synced',checkedAt:at,apps:[{projectId:'chat',state:'synced',toolCount:0}]};
  if(event!=='not-recorded')fixture.producer={schema:1,event,runId:'101',attempt:1,eventCommit:'a'.repeat(40),workflowRef:'Bittrees-Technology/mcp/.github/workflows/tool-sync.yml@refs/heads/main',mode:'update-candidate',publication:'not-attested',checkOutcome:'synced',connectionsChanged:false};
  const script=`
   import assert from 'node:assert/strict';import fs from 'node:fs';import{syncBuiltinESMExports}from'node:module';
   const fixture=${JSON.stringify(fixture)},event=${JSON.stringify(event)};
   const target=new URL('./data/tool-sync-status.json',import.meta.url).href,original=fs.readFileSync;
   fs.readFileSync=(p,...args)=>p instanceof URL&&p.href===target?JSON.stringify(fixture):original(p,...args);
   syncBuiltinESMExports();
   const{createMcpHandler}=await import('./src/service/http.mjs');const{CATALOG}=await import('./src/ecosystem/catalog.mjs');const{emptyState}=await import('./src/service/store.mjs');
   const state=emptyState();let reads=0;
   const handler=createMcpHandler({catalog:CATALOG,engine:{store:{transaction:async fn=>{reads++;return fn(state);}}},observeRoles:async()=>({state:'not-checked'})});
   for(const url of ['/status.json','/status']){
    let code,body;const before=reads;
    await handler({url,method:'GET',headers:{}},{writeHead(s){code=s;},end(v){body=v;}});
    assert.equal(code,200);assert.equal(reads-before,1);
    if(url.endsWith('.json')){
     const s=JSON.parse(body);assert.equal(s.tools.freshnessBasis,'last-attempt');assert.equal(s.tools.automaticSync.state,'not-verified');assert.equal(s.tools.lastAttempt.trigger,event);
     if(event==='not-recorded')assert.equal(s.tools.lastAttempt.run,undefined);
     else {assert.equal(s.tools.lastAttempt.run.event,event);assert.equal(s.tools.lastAttempt.run.url,'https://github.com/Bittrees-Technology/mcp/actions/runs/101');assert.equal(s.tools.lastAttempt.run.publication,'not-attested');}
    }else{
     assert(body.includes('Last attempt:'));assert(body.includes('Last successful snapshot:'));assert(body.includes('Automatic manifest updates: not-verified'));assert(body.includes('Metadata is stale after 3 hours.'));
     if(event==='not-recorded')assert(body.includes('Trigger history is not recorded'));
     else {assert(body.includes('Run 101'));assert(body.includes('producer-reported'));}
    }
   }
  `;
  const r=spawnSync(process.execPath,['--input-type=module','-e',script],{cwd:new URL('../',import.meta.url),encoding:'utf8',timeout:10000,maxBuffer:64000,env:{PATH:process.env.PATH,HOME:process.env.HOME}});
  assert.equal(r.status,0,event+': '+(r.stderr||String(r.error??'')));
 }
});
test('unavailable storage preserves the public error response and unknown execution status',async()=>{
 const handler=createMcpHandler({catalog:CATALOG,engine:{store:{transaction:async()=>{throw Error('synthetic outage');}}},observeRoles:async()=>({state:'not-checked'})});
 let code,body;await handler({url:'/status.json',method:'GET',headers:{}},{writeHead(s){code=s;},end(v){body=v;}});
 assert.equal(code,503);const s=JSON.parse(body);assert.equal(s.storage,'unavailable');
 assert.equal(s.scheduler.state,'unavailable');assert.equal(s.tools.automaticSync.state,'not-verified');
 assert.equal(s.capabilities.roles.liveExecution,'not-verified');
});
