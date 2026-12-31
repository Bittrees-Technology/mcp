import {runReference} from '../ecosystem/sync-run-evidence.mjs';
import {projectCapabilities,verificationEvidence} from "./capabilities.mjs";
import {readFileSync} from 'node:fs';
import {catalogRevision,eligible} from '../ecosystem/catalog.mjs';
import {functionCatalog} from '../ecosystem/tool-coverage.mjs';
import {page} from '../ecosystem/site.mjs';
const read=name=>JSON.parse(readFileSync(new URL(`../../data/${name}.json`,import.meta.url),'utf8'));
const catalogSync=read('catalog-sync-status'),toolSync=read('tool-sync-status');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function timestamp(value) {
 if((typeof value!=='string'&&typeof value!=='number')||value===0)return null;
 const ms=typeof value==='number'?value:Date.parse(value);
 return Number.isFinite(ms)&&Number.isFinite(new Date(ms).getTime())?ms:null;
}
const date=value=>{const ms=timestamp(value);return ms===null?'Not observed':new Date(ms).toISOString().replace('T',' ').replace('.000Z',' UTC');};
export function metadataFreshness(at,maxAgeMs,now=Date.now()) {
 const ms=timestamp(at);
 if(ms===null||!Number.isFinite(now)||!Number.isFinite(maxAgeMs)||maxAgeMs<0||ms>now)return 'unknown';
 return now-ms>maxAgeMs?'stale':'recent';
}
export function toolSyncStatus(report={},now=Date.now()) {
 const ms=timestamp(report.checkedAt),at=ms!==null&&ms<=now?new Date(ms).toISOString():null;
 const freshness=metadataFreshness(report.checkedAt,3*3600000,now);
 // checkedAt is an attempt timestamp. A failed/partial attempt cannot attest
 // a successful retained snapshot; older reports do not retain that history.
 const fullSuccess=report.state==='synced'&&Array.isArray(report.apps)&&report.apps.length>0&&report.apps.every(app=>app?.state==='synced'&&app.retainedPrevious!==true);
 const successAt=fullSuccess?at:null,run=runReference(report.producer);
 return {state:report.state,checkedAt:report.checkedAt,freshness,freshnessBasis:'last-attempt',
  lastAttempt:{at,freshness,trigger:run?.event??'not-recorded',...(run?{run}:{})},
  lastSuccessfulSnapshot:{at:successAt,freshness:metadataFreshness(successAt,3*3600000,now),evidence:successAt?'current-fully-synced-report':'not-recorded'},
  // Producer context reports an invocation, not its eventual workflow outcome.
  // Neither it nor a Vercel heartbeat verifies timely scheduled delivery.
  automaticSync:{state:'not-verified',lastScheduledSuccessAt:null,reason:run?'producer-trigger-recorded-cadence-not-verified':'trigger-history-not-recorded',...(run?{reportedScheduledCheckAt:run.event==='schedule'&&run.mode==='update-candidate'&&fullSuccess?at:null}:{})}};
}
export function rolesObserver(request=fetch,clock=Date.now){let cached,pending;
 return async()=>{if(cached&&clock()-cached.at<60000)return cached.value;if(pending)return pending;
 pending=(async()=>{let value;try{const r=await request('https://roles.bittrees.org/api/health',{signal:AbortSignal.timeout(4000),redirect:'error'});if(!r.ok)throw Error();const data=await r.json();value={state:'observed',checkedAt:new Date(clock()).toISOString(),mcpPolicyActivated:data.mcpAuthority?.activated===true,policyRevision:data.mcpAuthority?.policyRevision??null,staffPolicyActive:data.operations?.policy?.active===true,consumerEnforcement:'not-integrated'};}catch{value={state:'unavailable',checkedAt:new Date(clock()).toISOString(),consumerEnforcement:'not-integrated'};}cached={at:clock(),value};return value;})().finally(()=>{pending=null;});return pending;};
}
// Configuration describes the worker. Only reviewed execution evidence can change these labels.
export function rolesExecutionStatus(readiness = {}, verification) {
 const verified = verification?.signedRolesExecutionVerified === true
   && verification.state === 'verified-for-recorded-scope';
 return {
   keysConfigured:readiness?.keysConfigured === true,
   configuredBindings:readiness?.configuredBindings ?? 0,
   enrollment:'not-attested',
   consumerEnforcement:verified ? 'integrated' : 'not-integrated',
   liveExecution:verified ? verification.state : 'not-verified'
 };
}
export async function serviceStatus({catalog,operations,release,aiConfigured,sourceConfigured,taskSyncConfigured,cronConfigured,rolesReadiness,observeRoles,clock=Date.now}){
 let worker,storage='ready';try{worker=await operations.snapshot();}catch{storage='unavailable';worker={state:'unavailable'};}
 const directory=functionCatalog(catalog.projects.filter(eligible)), observation=await observeRoles();
 const evidence=verificationEvidence({release,roles:observation,clock});
 const roles={...observation,...rolesExecutionStatus(rolesReadiness,evidence.execution)};
 const freshness=(at,ms)=>metadataFreshness(at,ms,clock());
 return {service:'bittrees-mcp',release,checkedAt:new Date(clock()).toISOString(),storage,
   scheduler:{provider:cronConfigured?'vercel-cron':'not-configured',...worker},
   catalog:{currentRevision:catalogRevision(catalog),lastReconciledRevision:catalogSync.revision??null,state:catalogSync.state,lastSuccessAt:catalogSync.lastSuccessAt, freshness:freshness(catalogSync.lastSuccessAt,12*3600000),errors:catalogSync.errors??[],approvedSources:read('catalog-sources').sources.filter(s=>s.enabled).map(s=>s.id)},
   tools:{...toolSyncStatus(toolSync,clock()),indexedFunctions:directory.functions.length,apps:toolSync.apps},
   capabilities:{taskSync:taskSyncConfigured?'configured-source-mapping-and-roles-required':'not-configured',publicDiscovery:'available',publicContextAutomation:'implemented',aiAutomation:aiConfigured?'configured-not-end-to-end-verified':'not-configured',managedSourceTools:sourceConfigured?'configured-source-authorization-required':'not-configured',roles},
   backups:evidence.recovery, verification:evidence.execution,
   nextSteps:[{owner:'MCP operator and Roles',state:roles.configuredBindings?'verify-enrollment':'blocked',action:'Enroll an explicitly approved actor and exact scope before protected execution.'},{owner:'MCP operator and AI owner',state:aiConfigured?'verify-consent-and-execution':'blocked',action:'Configure dedicated AI credentials, verify storage migration and approve both sides of consent.'}],
   projects:projectCapabilities(catalog)};
}
export function statusPage(s){
 const roles = s.capabilities.roles;
 const integrated = roles.consumerEnforcement === 'integrated'
   && roles.state === 'observed' && roles.mcpPolicyActivated === true;
 const execution = rolesExecutionStatus(roles, integrated ? s.verification : undefined);
 return page('Service status',`<section class="intro"><h1>Service status</h1><p class="lead">Current worker evidence, connection readiness and catalog freshness.</p><p>Checked ${esc(date(s.checkedAt))}. <a href="/status.json">Status JSON</a> · <a href="/tools">Browse functions</a></p></section>
<section class="section"><h2>Operations</h2><dl class="status-facts"><div><dt>Storage</dt><dd>${esc(s.storage)}</dd></div><div><dt>Automation worker</dt><dd>${esc(s.scheduler.state)} · ${esc(s.scheduler.provider)}<br>Target interval: 5 minutes. Marked stale after 15 minutes.<br>Last successful tick: ${esc(date(s.scheduler.lastSuccessAt))}<br>Scheduled ticks: ${esc(s.scheduler.scheduledState)}. Last: ${esc(date(s.scheduler.lastScheduledSuccessAt))}</dd></div><div><dt>Job outcomes</dt><dd>${esc(s.scheduler.jobState??"not-observed")}<br>${esc(s.scheduler.deferredOccurrences??0)} deferred occurrences outstanding.<br>Last tick: ${esc(s.scheduler.jobOutcomes?.queued??0)} queued, ${esc(s.scheduler.jobOutcomes?.blocked??0)} blocked, ${esc(s.scheduler.jobOutcomes?.deferred??0)} deferred, ${esc(s.scheduler.jobOutcomes?.jobFailures??0)} execution failures. Worker health measures processing availability, not successful actions.</dd></div><div><dt>Recent tick intervals</dt><dd>${esc(s.scheduler.observedIntervalsSeconds?.map(v=>`${Math.round(v/60)} min`).join(', ')||'Waiting for consecutive observations')}</dd></div><div><dt>Backups</dt><dd>${esc(s.backups.state)}<br>Checked ${esc(date(s.backups.checkedAt))}. ${esc(s.backups.scope)}</dd></div></dl></section>
<section class="section"><h2>Connections and permissions</h2><dl class="status-facts"><div><dt>AI automation</dt><dd>${esc(s.capabilities.aiAutomation)}</dd></div><div><dt>Agent backlog sync</dt><dd>${esc(s.capabilities.taskSync)}. Exact CRM project mapping and an enrolled actor are required.</dd></div><div><dt>Managed source tools</dt><dd>${esc(s.capabilities.managedSourceTools)}</dd></div><div><dt>Roles execution integration</dt><dd>${esc(execution.consumerEnforcement)}. Roles health: ${esc(roles.state)}. MCP policy: ${roles.state!=='observed'?'unknown':roles.mcpPolicyActivated?'active':'inactive'}.<br>Configured worker bindings: ${esc(roles.configuredBindings??0)}. Signing keys: ${roles.keysConfigured?'configured':'not configured'}. Execution evidence: ${esc(execution.liveExecution)}.<br>Staff sign-in and execution delegation are separate. Discovery does not grant access.</dd></div></dl></section>
<section class="section"><h2>Next steps</h2><ul>${s.nextSteps.map(n=>`<li><strong>${esc(n.owner)}</strong>: ${esc(n.action)} (${esc(n.state)})</li>`).join('')}</ul></section><section class="section"><h2>Catalog updates</h2><p>Project metadata: ${esc(s.catalog.state)} / ${esc(s.catalog.freshness)}. Last reconciliation: ${esc(date(s.catalog.lastSuccessAt))}. Approved sources: ${esc(s.catalog.approvedSources.join(', '))}.</p><p>Tool metadata: ${esc(s.tools.state)}. Last attempt: ${esc(date(s.tools.lastAttempt?.at))} / ${esc(s.tools.lastAttempt?.freshness??'unknown')}. Last successful snapshot: ${esc(date(s.tools.lastSuccessfulSnapshot?.at))} / ${esc(s.tools.lastSuccessfulSnapshot?.freshness??'unknown')}. Metadata is stale after 3 hours.</p><p>Automatic manifest updates: ${esc(s.tools.automaticSync?.state??'not-verified')}. ${s.tools.lastAttempt?.run?`Trigger ${esc(s.tools.lastAttempt.trigger)}: <a href="${esc(s.tools.lastAttempt.run.url)}">Run ${esc(s.tools.lastAttempt.run.id)}</a> (producer-reported; workflow completion and publication are not attested).`:'Trigger history is not recorded in this snapshot.'} A successful manual update does not verify scheduled delivery. This is separate from the automation worker heartbeat.</p><p>${s.tools.indexedFunctions} indexed functions; source availability and permissions are checked separately.</p><details><summary>Publication revisions</summary><p>Served catalog: <code>${esc(s.catalog.currentRevision)}</code></p><p>Last reconciliation snapshot: <code>${esc(s.catalog.lastReconciledRevision)}</code></p><p>Reviewed catalog changes can occur between reconciliations.</p></details></section>
<section class="section"><h2>Project readiness</h2><p>Website observations reflect the last saved check. Empty tool manifests do not establish action readiness.</p><div class="table-scroll"><table class="status-table"><thead><tr><th>Project</th><th>Catalog</th><th>Tool update</th><th>Functions</th><th>Connection</th><th>Website observation</th></tr></thead><tbody>${s.projects.map(p=>`<tr><td>${esc(p.name)}</td><td>${esc(p.approval)}</td><td>${esc(p.toolSync)}</td><td>${p.indexedTools}</td><td>${esc(p.disposition)}<br>${esc(p.execution)}<br>${esc(p.nextStep)}<br><small>Owner: ${esc(p.owner)}. Metadata: ${esc(p.metadataUpdates)}. Tools checked: ${esc(date(p.toolCheckedAt))}.</small></td><td>${esc(p.website.state)}<br>${esc(date(p.website.checkedAt))}</td></tr>`).join('')}</tbody></table></div></section><p class="muted">Release <code>${esc(s.release)}</code>. New automations start paused. Private actions retain source authorization.</p>`,'/status');}
