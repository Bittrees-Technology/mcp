import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CATALOG,validateCatalog} from '../src/ecosystem/catalog.mjs';
import {reconcileCatalog} from '../src/ecosystem/sync.mjs';
import {validateToolManifest,reconcileToolManifests} from '../src/ecosystem/tool-sync.mjs';
import {scopedMcpResult} from '../src/ecosystem/mcp.mjs';
import {renderConnectionPage} from '../src/ecosystem/ui.mjs';
import {createMcpHandler} from '../src/service/http.mjs';
import {emptyState} from '../src/service/store.mjs';
const read=name=>JSON.parse(readFileSync(new URL(`../data/${name}.json`,import.meta.url),'utf8'));
const policy=read('tool-sources'),catalogPolicy=read('catalog-sources'),previous=read('tool-coverage');
test('Chat keeps its ID/alias and zero routes with canonical reviewed repository and public URL',()=>{
 const chat=CATALOG.projects.find(p=>p.id==='chat'),source=policy.sources.find(s=>s.id==='chat');validateCatalog(CATALOG);
 assert.equal(chat.name,'Chat');assert.equal(chat.repositoryUrl,'https://github.com/Bittrees-Technology/chat');assert.equal(chat.publicUrl,'https://chat.bittrees.org');assert(chat.aliases.includes('chirpy'));
 assert.equal(source.repository,'Bittrees-Technology/chat');assert.deepEqual(source.routes,[]);
 assert.equal(read('agent-task-source-sites').sites.find(p=>p.projectId==='chat').siteUrl,'https://chirpy.bittrees.org');
 const manifest={schema:'bittrees.app-tools.v1',version:1,projectId:'chat',canonicalDiscovery:'https://mcp.bittrees.org/mcp',connections:[]};assert.equal(validateToolManifest(manifest,source),manifest);
 const next=reconcileToolManifests(previous,[source],{chat:{manifest,revision:'33ef6c0807423fcf214c01f6e3dd670dbf373829'}});
 assert.equal(next.report.apps[0].state,'synced');assert.equal(next.report.apps[0].toolCount,0);assert.deepEqual(next.coverage.connections.filter(c=>c.projectId!=='chat'),previous.connections.filter(c=>c.projectId!=='chat'));
});
test('approved catalog reconciliation retains curated Chat identity and ignores an unsolicited old name',()=>{
 assert(!catalogPolicy.sources.some(s=>s.id==='chat'));
 const updates={chat:{project:{...CATALOG.projects.find(p=>p.id==='chat'),name:'Chirpy'},revision:'f'.repeat(40)}};
 for(const source of catalogPolicy.sources.filter(s=>s.enabled)){const project=CATALOG.projects.find(p=>p.id===source.id);updates[source.id]={project:structuredClone(project),revision:project.source.revision};}
 const next=reconcileCatalog(CATALOG,catalogPolicy.sources,updates);assert.equal(next.report.state,'reconciled');assert.deepEqual(next.catalog.projects.find(p=>p.id==='chat'),CATALOG.projects.find(p=>p.id==='chat'));
});
test('legacy-name search remains inside selected scope and chooser exposes aliases only as search metadata',()=>{
 const search=scope=>JSON.parse(scopedMcpResult({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'list_bittrees_projects',arguments:{query:'chirpy'}}},{url:scope},CATALOG).result.content[0].text);
 assert.equal(search('/mcp?mode=ecosystem').projects[0].name,'Chat');assert.equal(search('/mcp?mode=selected&projects=chat').projects[0].id,'chat');assert.equal(search('/mcp?mode=ecosystem&exclude=chat').projects.length,0);
 const html=renderConnectionPage(new URLSearchParams(),CATALOG);assert(html.includes('data-search="chirpy"'));assert(!html.includes('Chirpy'));
});
test('public status/catalog/project HTML and JSON render Chat without stale display labels',async()=>{
 const state=emptyState();const handler=createMcpHandler({catalog:CATALOG,engine:{store:{transaction:async fn=>fn(state)}},observeRoles:async()=>({state:'unavailable'})});
 for(const url of ['/status','/status.json','/projects','/catalog.json','/tool-catalog.json','/tools']){
  let status,body;await handler({url,method:'GET',headers:{}},{writeHead(s){status=s;},end(v){body=v;}});assert.equal(status,200);assert(!body.includes('Chirpy'));
  if(url.endsWith('.json')){const parsed=JSON.parse(body),chat=parsed.projects.find(p=>p.id==='chat');assert.equal(chat.name,'Chat');if(url==='/catalog.json')assert.equal(chat.publicUrl,'https://chat.bittrees.org');if(url==='/tool-catalog.json'){assert.equal(parsed.functions.length,109);assert(!parsed.functions.some(f=>f.projectId==='chat'));}}
  else assert(body.includes('Chat'));
 }
});
