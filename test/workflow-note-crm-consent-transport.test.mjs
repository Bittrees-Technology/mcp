import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { canonical, DECISION_ENDPOINT } from "../src/service/roles-proof.mjs";
import { workflowNotePostapprovalBody, workflowNotePostapprovalParameters } from "../src/service/workflow-note-postapproval-consent.mjs";
import { createCommittedCrmNoteConsentTransport } from "../src/service/workflow-note-crm-consent-transport.mjs";

const url = "https://crm.bittrees.org/api/private/workflow-note-consent/committed";
const bearer = "ad".repeat(32);
const hold = /Private committed CRM note consent transport held/;
const packet = {proof:{kind:"fixture"}, signature:"fixture"};
function fixture(requestPrivateCrm) {
  const operation = randomUUID();
  const pin = {
    assignment:{assignmentId:operation,taskId:randomUUID(),taskRevision:7,projectId:randomUUID(),
      workflowId:"approved-work",workflowRevision:2,principal:`agent:${randomUUID()}`},
    connectionId:randomUUID(),originalOperationId:operation,originalRunId:randomUUID(),
    originalRunRevision:3,completeTask:false,
  };
  const input = {
    body:workflowNotePostapprovalBody(pin),
    decisionEnvelope:{decision:{request:{
      source:"mcp.bittrees.org",audience:DECISION_ENDPOINT,project:"workflow",action:"workflow:claim",stage:"execute",
      resource:"workflow:approved-work",principal:pin.assignment.principal,operationId:operation,
      parametersDigest:createHash("sha256").update(canonical(workflowNotePostapprovalParameters(pin))).digest("hex"),
    }},signature:"fixture"},
  };
  return { pin,input,options:{enabled:true,pin,datasetBearer:bearer,requestPrivateCrm},signal:new AbortController().signal };
}
function reply(body = JSON.stringify(packet), init = {}, destination = url) {
  const r = new Response(body,{...init,headers:{"content-type":"application/json","cache-control":"private, no-store",...init.headers}});
  Object.defineProperty(r,"url",{value:destination});
  return r;
}

test("fixed CRM route sends only the pinned delayed-pickup body, decision, and dataset bearer", async () => {
  const f = fixture(async (destination, options) => {
    assert.equal(destination,url);
    assert.deepEqual(Object.keys(options.headers).sort(),["accept","authorization","content-type","x-bittrees-roles-decision"]);
    assert.equal(options.headers.authorization,"Bearer "+bearer);
    assert.equal(options.redirect,"error");
    assert.equal(options.credentials,"omit");
    assert.equal(options.cache,"no-store");
    assert.equal(options.method,"POST");
    assert.deepEqual(JSON.parse(options.body),f.input.body);
    assert.deepEqual(JSON.parse(Buffer.from(options.headers["x-bittrees-roles-decision"],"base64url")),
      f.input.decisionEnvelope);
    return reply();
  });
  const reader = createCommittedCrmNoteConsentTransport(f.options);
  f.pin.assignment.taskRevision++;
  assert.deepEqual(await reader(f.input,{signal:f.signal}),packet);
});

test("incomplete custody or altered task/purpose/decision never dispatches", async () => {
  let calls = 0;
  const f = fixture(async () => { calls++; return reply(); });
  for (const patch of [{enabled:false},{datasetBearer:"workflow-token"},{datasetBearer:bearer+"\n"},
    {requestPrivateCrm:undefined},{pin:{...f.pin,completeTask:true}}])
    assert.equal(createCommittedCrmNoteConsentTransport({...f.options,...patch}),undefined);
  const read = createCommittedCrmNoteConsentTransport(f.options);
  for (const change of [
    (i) => { i.url = "https://example.invalid"; },
    (i) => { i.body.originalRunRevision++; },
    (i) => { i.body.connectionId = randomUUID(); },
    (i) => { i.body.assignment.taskRevision++; },
    (i) => { i.body.purpose = "crm-note-paused"; },
    (i) => { i.body.destination = "crm-task-status"; },
    (i) => { i.decisionEnvelope.decision.request.parametersDigest = "0".repeat(64); },
    (i) => { i.decisionEnvelope.decision.request.operationId = randomUUID(); },
    (i) => { i.decisionEnvelope.signature = "x".repeat(17000); },
  ]) {
    const input=structuredClone(f.input);
    change(input);
    await assert.rejects(read(input,{signal:f.signal}),hold);
  }
  await assert.rejects(read(f.input,{signal:AbortSignal.abort()}),hold);
  assert.equal(calls,0);
});

test("outage, redirect, cacheable metadata, and oversized/malformed replies fail closed without retry or secret", async () => {
  for (const failure of [
    () => reply(JSON.stringify(packet),{},"https://workflow.bittrees.org/other"),
    () => { const r=reply(); Object.defineProperty(r,"redirected",{value:true}); return r; },
    () => reply(bearer,{status:503}),
    () => reply(JSON.stringify(packet),{headers:{"cache-control":"max-age=300"}}),
    () => reply(JSON.stringify(packet),{headers:{"content-type":"text/html"}}),
    () => reply(JSON.stringify(packet),{headers:{"content-length":"24001"}}),
    () => reply("secret "+bearer),
    () => reply(JSON.stringify({...packet, extra:true})),
    () => reply(new Uint8Array([0xc3,0x28])),
    () => { throw Error(bearer); },
  ]) {
    let calls=0;
    const f=fixture(() => { calls++; return failure(); });
    await assert.rejects(createCommittedCrmNoteConsentTransport(f.options)(f.input,{signal:f.signal}),
      (error) => hold.test(error.message) && !error.message.includes(bearer));
    assert.equal(calls,1);
  }
  let canceled=false;
  const f=fixture(() => reply(new ReadableStream({
    start(c) { c.enqueue(new Uint8Array(12001)); c.enqueue(new Uint8Array(12000)); },
    cancel() { canceled=true; },
  })));
  await assert.rejects(createCommittedCrmNoteConsentTransport(f.options)(f.input,{signal:f.signal}),hold);
  assert.equal(canceled,true);
});

test("parent abort cancels a held CRM response without another attempt", async () => {
  let entered, canceled=false, calls=0;
  const ready=new Promise((resolve) => { entered=resolve; });
  const f=fixture(() => {
    calls++;
    return reply(new ReadableStream({pull() { entered(); },cancel() { canceled=true; }}));
  });
  const parent=new AbortController();
  const pending=createCommittedCrmNoteConsentTransport(f.options)(f.input,{signal:parent.signal});
  await ready;
  parent.abort();
  await assert.rejects(pending,hold);
  assert.equal(calls,1);
  assert.equal(canceled,true);
});
