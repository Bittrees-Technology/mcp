import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {producerContext,validateProducer,annotateReport,runReference} from '../src/ecosystem/sync-run-evidence.mjs';
import {toolSyncStatus,serviceStatus,statusPage} from '../src/service/status.mjs';
import {CATALOG} from '../src/ecosystem/catalog.mjs';
const now=Date.parse('2026-12-31T12:35:00Z'),at=new Date(now-60000).toISOString();
const env={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'Bittrees-Technology/mcp',GITHUB_REF:'refs/heads/main',GITHUB_WORKFLOW_REF:'Bittrees-Technology/mcp/.github/workflows/tool-sync.yml@refs/heads/main',GITHUB_EVENT_NAME:'schedule',GITHUB_RUN_ID:'52922105463',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'a'.repeat(40)};
const report={checkedAt:at,state:'synced',apps:[{state:'synced'}]},coverage={connections:[]};
test('scheduled source check carries bounded run proof without claiming workflow completion',()=>{
 const r=annotateReport(report,coverage,coverage,producerContext(env)),s=toolSyncStatus(r,now);
 assert.equal(s.lastAttempt.trigger,'schedule');assert.equal(s.lastAttempt.run.url,'https://github.com/Bittrees-Technology/mcp/actions/runs/52922105463');
 assert.equal(s.lastAttempt.run.checkOutcome,'synced');assert.equal(s.lastAttempt.run.connectionsChanged,false);
 assert.equal(s.lastAttempt.run.publication,'not-attested');assert.equal(s.automaticSync.state,'not-verified');assert.equal(s.automaticSync.lastScheduledSuccessAt,null);
 assert.equal(s.automaticSync.reportedScheduledCheckAt,at);
});
test('manual/notification events are not attributed to the schedule',()=>{
 for(const event of ['workflow_dispatch','repository_dispatch']){
 const r=annotateReport(report,coverage,coverage,producerContext({...env,GITHUB_EVENT_NAME:event})),s=toolSyncStatus(r,now);
 assert.equal(s.lastAttempt.trigger,event);assert.equal(s.automaticSync.reportedScheduledCheckAt,null);assert.equal(s.automaticSync.state,'not-verified');
 }
});
test('check-only and unchanged connections are distinct from a published no-op',()=>{
 const r=annotateReport(report,coverage,coverage,producerContext(env,true));const s=toolSyncStatus(r,now);
 assert.equal(s.lastAttempt.run.mode,'check-only');assert.equal(s.lastAttempt.run.connectionsChanged,false);assert.equal(s.automaticSync.reportedScheduledCheckAt,null);
 assert.equal(s.lastAttempt.run.publication,'not-attested');
 const changed=annotateReport(report,coverage,{connections:[{}]},producerContext(env));assert.equal(changed.producer.connectionsChanged,true);
});
test('partial/failing source check retains attempt attribution without refreshing success',()=>{
 const r=annotateReport({...report,state:'partial',apps:[{state:'unavailable-or-invalid',retainedPrevious:true}]},coverage,coverage,producerContext(env));
 const s=toolSyncStatus(r,now);assert.equal(s.lastAttempt.trigger,'schedule');assert.equal(s.lastAttempt.run.checkOutcome,'partial');
 assert.equal(s.lastSuccessfulSnapshot.at,null);assert.equal(s.automaticSync.reportedScheduledCheckAt,null);
});
test('missing, foreign, malformed or credential-bearing context fails closed',()=>{
 for(const change of [{GITHUB_ACTIONS:'false'},{GITHUB_REPOSITORY:'foreign/repo'},{GITHUB_REF:'refs/pull/1/merge'},{GITHUB_EVENT_NAME:'push'},{GITHUB_RUN_ID:'../1'},{GITHUB_RUN_ATTEMPT:'0'},{GITHUB_SHA:'bad'},{GITHUB_WORKFLOW_REF:'wrong'}])assert.equal(producerContext({...env,...change}),null);
 const p=producerContext(env);assert.equal(validateProducer({...p,token:'secret'}),null);assert.equal(runReference({...p,url:'https://wrong.test'}),null);
 assert.equal(toolSyncStatus(report,now).lastAttempt.trigger,'not-recorded');
});
test('a stale matching scheduled run remains stale and cannot establish cadence',()=>{
 const r=annotateReport({...report,checkedAt:new Date(now-10800001).toISOString()},coverage,coverage,producerContext(env));
 const s=toolSyncStatus(r,now);assert.equal(s.freshness,'stale');assert.equal(s.automaticSync.state,'not-verified');
});
test('HTML and JSON attribution agree without adding a source or store probe',async()=>{
 let reads=0;const s=await serviceStatus({catalog:CATALOG,operations:{snapshot:async()=>{reads++;return{state:'healthy',scheduledState:'healthy'};}},release:'test',observeRoles:async()=>({state:'not-checked'}),clock:()=>now});
 s.tools={...s.tools,...toolSyncStatus(annotateReport(report,coverage,coverage,producerContext(env)),now)};
 const html=statusPage(s);assert.equal(reads,1);assert(html.includes('52922105463'));assert(html.includes('producer-reported'));assert(!html.includes('Trigger history is not recorded'));assert(html.includes('does not verify scheduled delivery'));
});
test('real producer records context before failures and respects check-only writes with zero network',()=>{
 for(const scenario of ['scheduled','manual','check-only','source-failure','fatal-policy']){
 const code=`
 import {readFileSync} from 'node:fs';import{registerHooks}from'node:module';import assert from'node:assert/strict';
 const root=new URL('./',import.meta.url),script=new URL('scripts/sync-tool-catalog.mjs',root).href,tool=new URL('src/ecosystem/tool-sync.mjs',root).href;
 const read=n=>JSON.parse(readFileSync(new URL('data/'+n+'.json',root)));
 const coverage=read('tool-coverage'),source=read('tool-sources').sources.find(s=>s.id==='crm');
 const manifest={schema:'bittrees.app-tools.v1',version:1,projectId:'crm',canonicalDiscovery:'https://mcp.bittrees.org/mcp',connections:coverage.connections.filter(c=>c.projectId==='crm')};
 const scenario=${JSON.stringify(scenario)},writes={},names=[];
 if(scenario==='fatal-policy')source.repository='unreviewed/repo';
 globalThis.fixture={readFile:async u=>JSON.stringify(u.pathname.endsWith('tool-coverage.json')?coverage:{sources:[source]}),mkdir:async()=>{},writeFile:async(u,s)=>{writes[u.pathname]=JSON.parse(s);names.push(u.pathname);},atomicWriteJson:async(p,v)=>{writes[p]=v;names.push(p);}};
 registerHooks({load(url,c,next){if(url===script)return {format:'module',shortCircuit:true,source:readFileSync(new URL(url),'utf8').replace("import {readFile,writeFile,mkdir} from 'node:fs/promises';","const {readFile,writeFile,mkdir}=globalThis.fixture;")};if(url===tool)return {format:'module',shortCircuit:true,source:readFileSync(new URL(url),'utf8').replace("import { atomicWriteJson } from './sync.mjs';","const {atomicWriteJson}=globalThis.fixture;")};return next(url,c);}});
 Object.assign(process.env,${JSON.stringify(env)});process.env.GITHUB_EVENT_NAME=scenario==='manual'?'workflow_dispatch':'schedule';if(scenario==='check-only')process.argv.push('--check');
 let requests=0;globalThis.fetch=async url=>{requests++;assert(url.startsWith('https://api.github.com/repos/Bittrees-Technology/crm/'));if(scenario==='source-failure')throw Error('synthetic unavailable');return Response.json(url.includes('/commits/')?{sha:'a'.repeat(40)}:{encoding:'base64',size:100,content:Buffer.from(JSON.stringify(manifest)).toString('base64')});};
 const log=console.log;console.log=()=>{};let failed=false;try{await import(script);}catch{failed=true;}console.log=log;
 assert(names[0].endsWith('/context.json'));
 const context=Object.entries(writes).find(([p])=>p.endsWith('/context.json'))[1];assert.equal(context.producer.runId,'52922105463');assert.equal(context.publication,'not-attested');
 if(scenario==='fatal-policy'){assert(failed);assert.equal(names.length,1);assert.equal(requests,0);}
 else {assert(!failed);const r=Object.entries(writes).find(([p])=>p.endsWith('/report.json'))[1];assert.equal(r.producer.publication,'not-attested');assert.equal(r.state,scenario==='source-failure'?'partial':'synced');assert.equal(r.producer.event,scenario==='manual'?'workflow_dispatch':'schedule');assert.equal(names.some(p=>p.endsWith('/data/tool-sync-status.json')),scenario!=='check-only');}
 console.log('fixture passed');`;
 const r=spawnSync(process.execPath,['--input-type=module','-e',code],{cwd:new URL('../',import.meta.url),encoding:'utf8',timeout:10000,maxBuffer:64000,env:{PATH:process.env.PATH,HOME:process.env.HOME}});
 assert.equal(r.status,0,scenario+': '+r.stderr);assert.match(r.stdout,/fixture passed/);
 }
});
