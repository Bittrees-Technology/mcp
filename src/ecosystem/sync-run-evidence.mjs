const repo='Bittrees-Technology/mcp';
const workflow=repo+'/.github/workflows/tool-sync.yml@refs/heads/main';
const events=new Set(['schedule','workflow_dispatch','repository_dispatch']);
export function producerContext(env={},checkOnly=false){
 if(env.GITHUB_ACTIONS!=='true'||env.GITHUB_REPOSITORY!==repo||env.GITHUB_REF!=='refs/heads/main'||env.GITHUB_WORKFLOW_REF!==workflow)return null;
 const p={schema:1,event:env.GITHUB_EVENT_NAME,runId:env.GITHUB_RUN_ID,attempt:Number(env.GITHUB_RUN_ATTEMPT),eventCommit:env.GITHUB_SHA,workflowRef:workflow,mode:checkOnly?'check-only':'update-candidate',publication:'not-attested'};
 return validateProducer(p);
}
export function validateProducer(p){
 if(!p||p.schema!==1||!events.has(p.event)||typeof p.runId!=='string'||typeof p.eventCommit!=='string'||!/^[1-9][0-9]{0,19}$/.test(p.runId??'')||!Number.isSafeInteger(p.attempt)||p.attempt<1||p.attempt>999999||!/^[a-f0-9]{40}$/.test(p.eventCommit??'')||p.workflowRef!==workflow||!['check-only','update-candidate'].includes(p.mode)||p.publication!=='not-attested')return null;
 const allowed=['schema','event','runId','attempt','eventCommit','workflowRef','mode','publication','checkOutcome','connectionsChanged'];
 if(Object.keys(p).some(k=>!allowed.includes(k))||p.checkOutcome!==undefined&&!['synced','partial'].includes(p.checkOutcome)||p.connectionsChanged!==undefined&&typeof p.connectionsChanged!=='boolean')return null;
 return {...p};
}
export function annotateReport(report,previous,next,context){
 const producer=validateProducer(context);
 return producer?{...report,producer:{...producer,checkOutcome:report.state,connectionsChanged:JSON.stringify(previous.connections)!==JSON.stringify(next.connections)}}:report;
}
export function runReference(p){
 const v=validateProducer(p);return v?{id:v.runId,attempt:v.attempt,event:v.event,eventCommit:v.eventCommit,url:'https://github.com/'+repo+'/actions/runs/'+v.runId,verification:'producer-reported',publication:'not-attested',mode:v.mode,checkOutcome:v.checkOutcome??'not-recorded',connectionsChanged:v.connectionsChanged??null}:null;
}
