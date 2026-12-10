import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createCommittedWorkflowNoteTransport } from "../src/service/workflow-note-committed-transport.mjs";

const hold = /Private committed Workflow transport held/;
const bearer = "fixture-Workflow-only-token".repeat(2);
function fixture(fetchImpl = () => { throw Error("unexpected fetch"); }) {
  const originalRunId = randomUUID(), connectionId = randomUUID(), originalOperationId = randomUUID();
  const options = { enabled: true, originalRunId, connectionId, originalOperationId, bearer, fetchImpl };
  const url = `https://workflow.bittrees.org/api/task-runs/${originalRunId}/note-review/committed`;
  const input = {
    body: {
      version: 1, connectionId, originalRunId, originalRunRevision: 3, destination: "crm-task-note-only",
      assignment: {
        assignmentId: originalOperationId, taskId: randomUUID(), taskRevision: 7, projectId: randomUUID(),
        workflowId: "approved-work", workflowRevision: 2, principal: `agent:${randomUUID()}`,
      },
    },
    decisionEnvelope: { decision: { request: { operationId: originalOperationId } }, signature: "test-only" },
  };
  return { options, url, input, signal: new AbortController().signal };
}
function response(url, body, init = {}) {
  const r = new Response(body, { ...init, headers: { "content-type": "application/json", ...init.headers } });
  Object.defineProperty(r, "url", { value: url });
  return r;
}

test("fixed Workflows read uses only original-run request and dedicated bearer", async () => {
  const calls = [];
  const f = fixture(async (url, opts) => {
    calls.push({url, opts});
    return response(url, '{"runState":"running"}');
  });
  const reader = createCommittedWorkflowNoteTransport(f.options);
  assert.deepEqual(await reader(f.input, {signal:f.signal}), {runState:"running"});
  assert.equal(calls.length, 1);
  const [{url, opts}] = calls;
  assert.equal(url, f.url);
  assert.deepEqual({method:opts.method, redirect:opts.redirect, credentials:opts.credentials, cache:opts.cache},
    {method:"POST", redirect:"error", credentials:"omit", cache:"no-store"});
  assert.deepEqual(Object.keys(opts.headers).sort(), ["accept","authorization","content-type","x-bittrees-roles-decision"]);
  assert.equal(opts.headers.authorization, "Bearer " + bearer);
  assert.deepEqual(JSON.parse(Buffer.from(opts.headers["x-bittrees-roles-decision"], "base64url")),
    f.input.decisionEnvelope);
  assert.deepEqual(JSON.parse(opts.body), f.input.body);
});

test("incomplete custody, request override, changed run/connection/operation and expired caller deny before dispatch", async () => {
  let calls = 0;
  const f = fixture(() => { calls++; });
  for (const patch of [{enabled:false}, {bearer:"short"}, {bearer:"a".repeat(40)+"\n"}, {originalRunId:"../invalid"}, {connectionId:undefined}])
    assert.equal(createCommittedWorkflowNoteTransport({...f.options, ...patch}), undefined);
  const read = createCommittedWorkflowNoteTransport(f.options);
  await assert.rejects(read(f.input), hold);
  await assert.rejects(read(f.input, {signal:AbortSignal.abort()}), hold);
  for (const mutate of [
    (i) => { i.url = "https://example.invalid"; },
    (i) => { i.body.originalRunId = randomUUID(); },
    (i) => { i.body.connectionId = randomUUID(); },
    (i) => { i.body.assignment.assignmentId = randomUUID(); },
    (i) => { i.decisionEnvelope.decision.request.operationId = randomUUID(); },
    (i) => { i.body.destination = "crm:tasks.finish"; },
    (i) => { i.body.purpose = "crm-note-delayed-pickup"; },
    (i) => { i.body.assignment.extra = true; },
    (i) => { i.decisionEnvelope.signature = "x".repeat(17000); },
    (i) => { i.body.assignment.principal = "x".repeat(8100); },
  ]) {
    const input = structuredClone(f.input);
    mutate(input);
    await assert.rejects(read(input, {signal:f.signal}), hold);
  }
  assert.equal(calls, 0);
});

test("single attempt, redirect/HTTP/parse/length failures give sanitized hold and cancel stream", async () => {
  const failures = [
    (url) => response(url + "?wrong", "{}"),
    (url) => { const r = response(url, "{}"); Object.defineProperty(r, "redirected", { value:true }); return r; },
    (url) => response(url, "upstream HTTP error " + bearer, {status:503}),
    (url) => response(url, "{}", {headers:{"content-type":"text/html"}}),
    (url) => response(url, "{}", {headers:{"content-length":"24001"}}),
    (url) => response(url, "[]"),
    (url) => response(url, "invalid " + bearer),
    (url) => response(url, new Uint8Array([0xc3, 0x28])),
    () => { throw Error(bearer); },
  ];
  for (const bad of failures) {
    let calls = 0;
    const f = fixture((url) => { calls++; return bad(url); });
    await assert.rejects(createCommittedWorkflowNoteTransport(f.options)(f.input, {signal:f.signal}),
      (error) => hold.test(error.message) && !error.message.includes(bearer));
    assert.equal(calls, 1);
  }
  let canceled = false;
  const f = fixture((url) => response(url, new ReadableStream({
    start(c) { c.enqueue(new Uint8Array(12_001)); c.enqueue(new Uint8Array(12_000)); },
    cancel() { canceled = true; },
  })));
  await assert.rejects(createCommittedWorkflowNoteTransport(f.options)(f.input, {signal:f.signal}), hold);
  assert.equal(canceled, true);
});

test("parent abort terminates a stalled response and never retries", async () => {
  let entered, canceled = false, calls = 0;
  const ready = new Promise((resolve) => { entered = resolve; });
  const f = fixture((url) => {
    calls++;
    return response(url, new ReadableStream({ pull() { entered(); }, cancel() { canceled = true; } }));
  });
  const parent = new AbortController();
  const result = createCommittedWorkflowNoteTransport(f.options)(f.input, {signal:parent.signal});
  await ready;
  parent.abort();
  await assert.rejects(result, hold);
  assert.equal(calls, 1);
  assert.equal(canceled, true);
});
