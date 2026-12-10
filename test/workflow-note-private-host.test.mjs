import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID, generateKeyPairSync, sign } from "node:crypto";
import { canonical, DECISION_ENDPOINT, decisionMessage } from "../src/service/roles-proof.mjs";
import { createPrivateWorkflowNoteHostReaders } from "../src/service/workflow-note-private-host.mjs";
import { createCommittedWorkflowNoteTransport } from "../src/service/workflow-note-committed-transport.mjs";

import { workflowNoteApprovalDigest, workflowNotePostapprovalParameters } from "../src/service/workflow-note-postapproval-consent.mjs";

const hash = (v) => createHash("sha256").update(canonical(v)).digest("hex");
const pem = ({publicKey}) => publicKey.export({type: "spki", format: "pem"});
const now = 1_798_000_004_000;
const hold = /Private Workflow note source read held/;
const roles = generateKeyPairSync("ed25519");
const crm = generateKeyPairSync("ed25519");
const encode = (message, key) => sign(null, Buffer.from(message), key.privateKey).toString("base64");
function fixture() {
  const operation = randomUUID();
  const assignment = { assignmentId: operation, taskId: randomUUID(), taskRevision: 4, projectId: randomUUID(), workflowId: "review", workflowRevision: 3, principal: "agent:" + randomUUID() };
  const shared = {
    originalRunId: randomUUID(), originalRunRevision: 2, originalOperationId: operation,
    tenant: "tenant-1", workspace: randomUUID(), connectionId: randomUUID(),
    credentialId: "a".repeat(64), runtimeLeaseId: randomUUID(),
    runtimeBindingDigest: "b".repeat(64), policyVersion: 31, policyDigest: "c".repeat(64),
  };
  const pin = { ...shared, assignment, bindingId: "binding-1", subject: "subject-1", actorTokenHash: "e".repeat(64), owner: "owner-1", completeTask: false, expiresAt: now + 8000, sourceWindowExpiresAt: now + 4900 };
  const approval = {
    ...shared, version: 1, assignment, owner: pin.owner, reviewExpiresAt: now + 4000,
    queuedAt: now - 850, readAt: now - 500, revoked: false, runState: "running",
    runRevision: 3, runAssignmentId: operation, runAssignmentDigest: hash(assignment),
    jobCount: 1, jobConnectionId: shared.connectionId, jobIndex: 0, jobState: "queued", approvalEventCount: 1,
  };
  const consent = {
    ...shared, version: 1, issuer: "https://crm.bittrees.org", audience: "https://mcp.bittrees.org",
    kind: "workflow-note-postapproval-consent", purpose: "crm-note-delayed-pickup",
    assignmentDigest: hash(assignment), runRevision: approval.runRevision, queuedAt: approval.queuedAt,
    approvalDigest: workflowNoteApprovalDigest(approval), sourceWindowExpiresAt: pin.sourceWindowExpiresAt,
    completeTask: false, destination: "crm-task-note-only", issuedAt: now - 100, expiresAt: now + 3000,
  };
  const f = { pin, approval, consent, calls: [], sideEffect: () => {}, time: now };
  const binding = {
    ...shared, owner: pin.owner, bindingId: pin.bindingId, subject: pin.subject, actorTokenHash: pin.actorTokenHash,
    principal: assignment.principal, assignmentDigest: hash(assignment), sourceWindowExpiresAt: pin.sourceWindowExpiresAt,
    completeTask: false, enabled: true, revoked: false, revision: 1, expiresAt: now + 6000,
    async workflowCommittedRead(input, {signal}) {
      assert.equal(signal.aborted, false);
      f.calls.push({ source: "workflow", input });
      f.sideEffect();
      return f.approval;
    },
    async crmPostapprovalRead(input, {signal}) {
      assert.equal(signal.aborted, false);
      f.calls.push({ source: "crm", input });
      f.sideEffect();
      return { proof: f.consent, signature: encode("Bittrees CRM Workflows assignment proof v1\n" + canonical(f.consent), crm) };
    },
  };
  const opts = { enabled: true, readBinding: () => binding, decisionKey: pem(roles), crmPublicKey: pem(crm), clock: () => f.time };
  const request = (side, extra = {}) => {
    const parameters = side === "workflow"
      ? {tool: "workflow_crm_task", arguments: { connectionId: shared.connectionId, workflowId: assignment.workflowId, assignmentDigest: hash(assignment) }}
      : workflowNotePostapprovalParameters(pin);
    const r = {
      version: 1, source: "mcp.bittrees.org", audience: DECISION_ENDPOINT, requestId: randomUUID(),
      issuedAt: now - 5, project: "workflow", resource: "workflow:" + assignment.workflowId,
      action: "workflow:claim", stage: "execute", principal: assignment.principal, delegationId: null,
      operationId: operation, tenant: shared.tenant, workspace: shared.workspace,
      credentialId: shared.credentialId, runtimeBindingDigest: shared.runtimeBindingDigest, leaseId: shared.runtimeLeaseId,
      parametersDigest: hash(parameters), ...extra,
    };
    const decision = {
      version: 1, issuer: "https://roles.bittrees.org", audience: "https://mcp.bittrees.org", request: r,
      allowed: true, checkedAt: now, expiresAt: now + (side === "workflow" ? 4200 : 3500),
      requiresSourceAuthorization: true, leaseId: shared.runtimeLeaseId,
      policyVersion: shared.policyVersion, policyDigest: shared.policyDigest,
    };
    return { request: r, decisionEnvelope: {decision, signature: encode(decisionMessage(decision), roles)} };
  };
  return Object.assign(f, { binding, opts, request, readers: createPrivateWorkflowNoteHostReaders(opts) });
}

test("unmounted, zero-default network and incomplete custody fail before any provider", async () => {
  const f = fixture();
  assert.equal(createPrivateWorkflowNoteHostReaders(), undefined);
  assert.equal(createPrivateWorkflowNoteHostReaders({...f.opts, enabled:false}), undefined);
  assert.equal(createPrivateWorkflowNoteHostReaders({...f.opts, crmPublicKey:null}), undefined);
  f.binding.crmPostapprovalRead = f.binding.workflowCommittedRead;
  await assert.rejects(f.readers.readApproval(f.pin, f.request("workflow")), hold);
  assert.deepEqual(f.calls, []);
});

test("separates exact Workflows and CRM purpose, body and custody; uneven TTL accepted", async () => {
  const f = fixture();
  const approval = await f.readers.readApproval(f.pin, f.request("workflow"));
  const packet = await f.readers.readConsent(f.pin, f.request("crm"), approval);
  assert.deepEqual(packet.proof, f.consent);
  assert.deepEqual(f.calls.map((c)=>c.source), ["workflow","crm"]);
  for (const {source,input} of f.calls) {
    assert.deepEqual(Object.keys(input).sort(), ["body","decisionEnvelope"]);
    assert.equal(input.body.originalRunId, f.pin.originalRunId);
    assert.deepEqual(input.body.assignment, f.pin.assignment);
    assert.equal(input.body.destination, "crm-task-note-only");
    assert.equal(input.body.purpose, source === "crm" ? "crm-note-delayed-pickup" : undefined);
    assert.equal(input.body.approval, undefined);
  }
  assert.notEqual(f.calls[0].input.decisionEnvelope.decision.request.requestId,
    f.calls[1].input.decisionEnvelope.decision.request.requestId);
});

test("wrong purposes, identities, malformed approval and unavailable binding deny before transport", async () => {
  const f = fixture();
  await assert.rejects(f.readers.readApproval(f.pin, f.request("crm")), hold);
  await assert.rejects(f.readers.readConsent(f.pin, f.request("workflow"), f.approval), hold);
  await assert.rejects(f.readers.readApproval(f.pin, f.request("workflow", {tenant:"another"})), hold);
  await assert.rejects(f.readers.readApproval(f.pin, f.request("workflow", {stage:"enqueue"})), hold);
  await assert.rejects(f.readers.readApproval(f.pin, f.request("workflow", {operationId:randomUUID()})), hold);
  await assert.rejects(f.readers.readConsent(f.pin, f.request("crm"), {...f.approval, jobCount:2}), hold);
  f.binding.sourceWindowExpiresAt++;
  await assert.rejects(f.readers.readApproval(f.pin, f.request("workflow")), hold);
  assert.deepEqual(f.calls, []);
});

test("revoked/replaced binding, changed approval and late proof never return ready evidence", async () => {
  for (const change of [
    (f) => { f.binding.revoked = true; },
    (f) => { f.binding.revision++; },
    (f) => { f.time += 4500; },
    (f) => { f.consent.completeTask = true; },
    (f) => { f.consent.expiresAt = now + 3600; },
  ]) {
    const f = fixture();
    f.sideEffect = () => change(f);
    await assert.rejects(f.readers.readConsent(f.pin, f.request("crm"), f.approval), hold);
    assert.equal(f.calls.length, 1);
  }
  const f = fixture();
  f.approval.actorTokenHash = "no-protected-extra-output";
  await assert.rejects(f.readers.readApproval(f.pin, f.request("workflow")), hold);
});

test("an ignored transport signal cannot keep the host waiting or release a late response", async () => {
  const f = fixture();
  f.binding.expiresAt = now + 25;
  let done;
  let droppedSignal;
  f.binding.workflowCommittedRead = (_input, {signal}) => {
    droppedSignal = signal;
    return new Promise((resolve) => { done = resolve; });
  };
  // AbortSignal.timeout intentionally does not pin process lifetime.
  const keepAlive = setTimeout(() => {}, 500);
  try {
    await assert.rejects(f.readers.readApproval(f.pin, f.request("workflow")), hold);
    assert.equal(droppedSignal.aborted, true);
    done(f.approval);
    assert.equal(f.calls.length, 0);
  } finally { clearTimeout(keepAlive); }
});

test("required binding fields cannot match by being missing or malformed on both sides", async () => {
  for (const [field, invalid] of [
    ["bindingId", ["", 1, "x".repeat(129)]],
    ["owner", ["", 1, "x".repeat(129)]],
    ["subject", ["", 1, "x".repeat(129)]],
    ["actorTokenHash", ["", 1, "A".repeat(64), "a".repeat(63)]],
  ]) {
    for (const value of [undefined, ...invalid]) {
      const f = fixture();
      if (value === undefined) {
        delete f.pin[field];
        delete f.binding[field];
      } else f.pin[field] = f.binding[field] = value;
      await assert.rejects(f.readers.readApproval(f.pin, f.request("workflow")), hold, field);
      await assert.rejects(f.readers.readConsent(f.pin, f.request("crm"), f.approval), hold, field);
      assert.deepEqual(f.calls, []);
    }
  }
});

test("an independently valid Workflows expiry never extends the separate local admission cutoff", async () => {
  const f = fixture();
  f.binding.expiresAt = now + 3300;
  const approval = await f.readers.readApproval(f.pin, f.request("workflow"));
  assert.equal(approval.reviewExpiresAt, now + 4000);
  assert.equal((await f.readers.readConsent(f.pin, f.request("crm"), approval)).proof.expiresAt, now + 3000);
  f.consent.expiresAt = now + 3400;
  await assert.rejects(f.readers.readConsent(f.pin, f.request("crm"), approval), hold);
  f.approval.reviewExpiresAt = now + 4201;
  await assert.rejects(f.readers.readApproval(f.pin, f.request("workflow")), hold);
});

test("binds the signed approval through the fixed committed HTTP port without touching CRM", async () => {
  const f = fixture();
  const proof = f.request("workflow");
  const calls = [];
  f.binding.workflowCommittedRead = createCommittedWorkflowNoteTransport({
    enabled: true, originalRunId: f.pin.originalRunId, connectionId: f.pin.connectionId,
    originalOperationId: f.pin.originalOperationId, bearer: "fixture-Workflow-only-token".repeat(2),
    async fetchImpl(url, options) {
      calls.push(url);
      assert.equal(options.signal.aborted, false);
      assert.deepEqual(JSON.parse(Buffer.from(options.headers["x-bittrees-roles-decision"], "base64url")),
        proof.decisionEnvelope);
      assert.deepEqual(JSON.parse(options.body), {
        version: 1, connectionId: f.pin.connectionId, assignment: f.pin.assignment,
        originalRunId: f.pin.originalRunId, originalRunRevision: f.pin.originalRunRevision,
        destination: "crm-task-note-only",
      });
      const reply = new Response(JSON.stringify(f.approval), {headers:{"content-type":"application/json"}});
      Object.defineProperty(reply, "url", {value:url});
      return reply;
    },
  });
  assert.deepEqual(await f.readers.readApproval(f.pin, proof), f.approval);
  assert.deepEqual(calls, [`https://workflow.bittrees.org/api/task-runs/${f.pin.originalRunId}/note-review/committed`]);
  assert.deepEqual(f.calls, []);
});
