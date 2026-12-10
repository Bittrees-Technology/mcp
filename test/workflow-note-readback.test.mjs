import test from "node:test";
import assert from "node:assert/strict";
import {
  createHash,
  generateKeyPairSync,
  randomUUID,
  sign,
  verify,
} from "node:crypto";
import { createWorkflowNoteReadback } from "../src/service/workflow-note-readback.mjs";
import { createPrivateWorkflowNoteHostReaders } from "../src/service/workflow-note-private-host.mjs";
import { createCommittedWorkflowNoteTransport } from "../src/service/workflow-note-committed-transport.mjs";
import { createCommittedCrmNoteConsentTransport } from "../src/service/workflow-note-crm-consent-transport.mjs";

import { workflowNotePostapprovalParameters } from "../src/service/workflow-note-postapproval-consent.mjs";
import { canonical } from "../src/service/roles-proof.mjs";
import { noteReadbackFixture } from "./fixtures/workflow-note-readback.mjs";
test("default-off and pre-reviewed metadata alone do not read sources or publish IDs", async () => {
  assert.deepEqual(
    await createWorkflowNoteReadback().inspect(undefined, randomUUID()),
    { state: "held" },
  );
  const f = noteReadbackFixture();
  f.hint = null;
  for (let i = 0; i < 5; i++)
    assert.deepEqual(await f.invoke("offer"), { state: "held" });
  assert.deepEqual(f.counts, { roles: 0, source: 0, consent: 0, native: 0 });
  assert.equal(f.journal.size, 0);
});
test("exact original provenance, current signed Roles and note-only consent produce one private handoff", async () => {
  const f = noteReadbackFixture();
  const eligible = await f.invoke("inspect");
  assert.equal(eligible.state, "eligible");
  assert(!Object.hasOwn(eligible, "review"));
  assert(!JSON.stringify(eligible).includes(f.a.assignmentId));
  const offered = await f.invoke("offer");
  assert.equal(offered.state, "pending");
  assert.equal(offered.handoff.assignmentId, f.a.assignmentId);
  assert(!Object.hasOwn(offered, "review"));
  const repeated = await f.invoke("offer");
  assert.deepEqual(repeated, offered);
  const ready = await f.invoke("publish", offered.handoff.ticket);
  assert.equal(ready.state, "ready");
  assert.deepEqual(ready.review, f.native.review);
  const recovered = await f.invoke("publish", offered.handoff.ticket);
  assert.deepEqual(recovered, ready);
  assert.equal(
    f.journal.get(f.a.assignmentId).handoffId,
    offered.handoff.ticket,
  );
  const restarted = createWorkflowNoteReadback(f.options);
  assert.deepEqual(await f.invokeWith(restarted, "offer"), offered);
  assert.equal(f.journal.get(f.a.assignmentId).state, "published");
});
test("gateway and native criteria fail independently before an assignment can become runnable", async () => {
  for (const change of [
    (f) => (f.native.ready = false),
    (f) =>
      (f.native.criteria = [
        { ...f.p.criteria[0], inputDigest: "9".repeat(64) },
      ]),
    (f) => (f.native.review.assignments = [{ ...f.a, taskRevision: 3 }]),
    (f) => (f.native.review.epoch = randomUUID()),
    (f) => (f.native.review.completeTask = true),
    (f) => (f.native.review.expiresAt = f.now() - 1),
  ]) {
    const f = noteReadbackFixture();
    change(f);
    assert.deepEqual(await f.invoke("offer"), { state: "held" });
    assert.equal(f.counts.roles, 0);
    assert.equal(f.counts.source, 0);
    assert.equal(f.journal.size, 0);
  }
  const denied = noteReadbackFixture();
  denied.allow = false;
  assert.deepEqual(await denied.invoke("offer"), { state: "held" });
  assert.equal(denied.counts.source, 0);
  const revoked = noteReadbackFixture();
  revoked.consumer.bindings = [];
  assert.deepEqual(await revoked.invoke("offer"), { state: "held" });
  assert.equal(revoked.counts.roles, 0);
  for (const change of [
    (f) => (f.p.originalOperationId = randomUUID()),
    (f) => (f.p.completeTask = true),
    (f) => (f.p.expiresAt = f.p.approvedAt + 900001),
    (f) => (f.actor.projectIds = ["workflow"]),
    (f) => (f.actor.permissions = []),
  ]) {
    const f = noteReadbackFixture();
    change(f);
    assert.deepEqual(await f.invoke("offer"), { state: "held" });
    assert.equal(f.counts.source, 0);
  }
});
test("changed run/task/runtime/queue/audit and signed CRM status permission are rejected", async () => {
  const mutations = [
    (s) => (s.originalRunId = randomUUID()),
    (s) => (s.originalOperationId = randomUUID()),
    (s) => (s.assignment = { ...s.assignment, taskRevision: 3 }),
    (s) => (s.credentialId = "9".repeat(64)),
    (s) => (s.runtimeBindingDigest = "9".repeat(64)),
    (s) => (s.runtimeLeaseId = randomUUID()),
    (s) => (s.policyDigest = "9".repeat(64)),
    (s) => (s.runState = "paused"),
    (s) => (s.runState = "completed"),
    (s) => (s.jobState = "completed"),
    (s) => (s.runRevision = 1),
    (s) => (s.jobCount = 2),
    (s) => (s.jobConnectionId = randomUUID()),
    (s) => (s.approvalEventCount = 0),
    (s) => (s.reviewExpiresAt = 1),
    (s) => (s.queuedAt = 1),
    (s) => (s.readAt = 1),
    (s) => (s.revoked = true),
  ];
  for (const change of mutations) {
    const f = noteReadbackFixture();
    change(f.source);
    assert.deepEqual(await f.invoke("offer"), { state: "held" });
    assert.equal(f.journal.size, 0);
  }
  for (const change of [
    (c) => ({ ...c, destination: "crm-task-status" }),
    (c) => ({ ...c, completeTask: true }),
    (c) => ({ ...c, kind: "assignment" }),
    (c) => ({ ...c, originalRunId: randomUUID() }),
    (c) => ({ ...c, assignmentDigest: "9".repeat(64) }),
    (c) => ({ ...c, workspace: randomUUID() }),
    (c) => ({ ...c, expiresAt: c.issuedAt - 1 }),
    (c) => ({ ...c, expiresAt: c.issuedAt + 5001 }),
    (c) => ({ ...c, issuer: "https://other.invalid" }),
  ]) {
    const f = noteReadbackFixture();
    f.changeProof = change;
    assert.deepEqual(await f.invoke("offer"), { state: "held" });
    assert.equal(f.journal.size, 0);
  }
});
test("late pending or changed authority never repeatedly re-offers a runnable ID", async () => {
  const f = noteReadbackFixture(),
    offered = await f.invoke("offer");
  assert.equal(offered.state, "pending");
  const counts = structuredClone(f.counts);
  f.advance(5001);
  assert.deepEqual(await f.invoke("publish", offered.handoff.ticket), {
    state: "held",
  });
  assert.equal(f.journal.get(f.a.assignmentId).state, "expired");
  for (let i = 0; i < 5; i++)
    assert.deepEqual(await f.invoke("offer"), { state: "held" });
  assert.deepEqual(f.counts, counts);
  const delayed = noteReadbackFixture();
  delayed.afterCas = () => delayed.advance(6000);
  assert.deepEqual(await delayed.invoke("offer"), { state: "held" });
  const changed = noteReadbackFixture();
  changed.afterConsent = () => {
    changed.native.review.modelDigest = "9".repeat(64);
  };
  assert.deepEqual(await changed.invoke("offer"), { state: "held" });
  const race = noteReadbackFixture();
  race.afterSource = () => {
    race.p.runtimeBindingDigest = "9".repeat(64);
  };
  assert.deepEqual(await race.invoke("offer"), { state: "held" });
  const expiredRole = noteReadbackFixture();
  expiredRole.afterSource = () => expiredRole.advance(5001);
  assert.deepEqual(await expiredRole.invoke("offer"), { state: "held" });
});

test("concurrent publication shares one handoff ID and authority/signature changes hold", async () => {
  const f = noteReadbackFixture(),
    offered = await f.invoke("offer");
  const outcomes = await Promise.all([
    f.invoke("publish", offered.handoff.ticket),
    f.invoke("publish", offered.handoff.ticket),
  ]);
  assert.equal(outcomes.filter((r) => r.state === "ready").length, 2);
  assert.deepEqual(outcomes[0], outcomes[1]);
  assert.equal(f.journal.size, 1);
  assert.equal(f.counts.source, 3);
  for (const change of [
    (d) => ({ ...d, policyDigest: "9".repeat(64) }),
    (d) => ({ ...d, policyVersion: 2 }),
    (d) => ({ ...d, leaseId: randomUUID() }),
    (d) => ({ ...d, expiresAt: d.checkedAt }),
  ]) {
    const x = noteReadbackFixture();
    x.changeDecision = change;
    assert.deepEqual(await x.invoke("offer"), { state: "held" });
    assert.equal(x.counts.source, 0);
  }
  const invalid = noteReadbackFixture();
  invalid.corruptSignature = true;
  assert.deepEqual(await invalid.invoke("offer"), { state: "held" });
  assert.equal(invalid.counts.consent, 1);
  const revoke = noteReadbackFixture();
  revoke.afterSource = () => {
    revoke.consumer.bindings[0].permissions = [];
  };
  assert.deepEqual(await revoke.invoke("offer"), { state: "held" });
});

test("authority or pin changed during journal persistence never releases a runnable review", async () => {
  const offer = noteReadbackFixture();
  offer.afterCas = () => {
    offer.consumer.bindings[0].permissions = [];
  };
  assert.deepEqual(await offer.invoke("offer"), { state: "held" });
  const publish = noteReadbackFixture(),
    pending = await publish.invoke("offer");
  assert.equal(pending.state, "pending");
  publish.afterCas = () => {
    publish.p.policyDigest = "9".repeat(64);
  };
  assert.deepEqual(await publish.invoke("publish", pending.handoff.ticket), {
    state: "held",
  });
  assert.equal(publish.journal.get(publish.a.assignmentId).state, "published");
});

test("postapproval purpose, current approval digest, original source window and exact runtime cannot be substituted", async () => {
  for (const change of [
    (c) => ({
      ...c,
      kind: "workflow-note-consent",
      audience: "https://workflow.bittrees.org",
    }),
    (c) => ({ ...c, purpose: "workflow_claim" }),
    (c) => ({ ...c, audience: "https://workflow.bittrees.org" }),
    (c) => ({ ...c, approvalDigest: "9".repeat(64) }),
    (c) => ({ ...c, originalRunRevision: 2 }),
    (c) => ({ ...c, runRevision: c.runRevision + 1 }),
    (c) => ({ ...c, queuedAt: c.queuedAt - 1 }),
    (c) => ({ ...c, policyVersion: 2 }),
    (c) => ({ ...c, policyDigest: "9".repeat(64) }),
    (c) => ({ ...c, credentialId: "9".repeat(64) }),
    (c) => ({ ...c, runtimeBindingDigest: "9".repeat(64) }),
    (c) => ({ ...c, runtimeLeaseId: randomUUID() }),
    (c) => ({ ...c, sourceWindowExpiresAt: c.sourceWindowExpiresAt + 1 }),
  ]) {
    const f = noteReadbackFixture();
    f.changeProof = change;
    assert.deepEqual(await f.invoke("offer"), { state: "held" });
    assert.equal(f.journal.size, 0);
  }
  const original = noteReadbackFixture(),
    offered = await original.invoke("offer");
  assert.equal(offered.state, "pending");
  original.p.sourceWindowExpiresAt += 60000;
  assert.deepEqual(await original.invoke("publish", offered.handoff.ticket), {
    state: "held",
  });
  const refused = noteReadbackFixture();
  refused.changeDecision = (d) => ({
    ...d,
    allowed:
      d.request.parametersDigest !==
      createHash("sha256")
        .update(canonical(workflowNotePostapprovalParameters(refused.p)))
        .digest("hex"),
  });
  assert.deepEqual(await refused.invoke("offer"), { state: "held" });
  assert.equal(refused.counts.source, 0);
  const missing = noteReadbackFixture();
  // Pin omission has no fallback to the returned proof's source window.
  delete missing.p.sourceWindowExpiresAt;
  assert.deepEqual(await missing.invoke("offer"), { state: "held" });
  assert.equal(missing.counts.roles, 0);
});

test("earlier purpose decision and later independent read decision admit nonidentical millisecond deadlines without renewal", async () => {
  const f = noteReadbackFixture();
  f.afterDecision = () => f.advance(1);
  assert.equal((await f.invoke("offer")).state, "pending");
  const row = f.journal.get(f.a.assignmentId),
    original = row.expiresAt;
  assert.equal((await f.invoke("publish", row.handoffId)).state, "ready");
  assert.equal(f.journal.get(f.a.assignmentId).expiresAt, original);
});

test("one reviewed pin and both verification keys are required before protected I/O", async () => {
  for (const change of [
    (f) => { f.options.readPins = () => []; },
    (f) => { f.options.readPins = () => [f.p, f.p]; },
    (f) => { f.options.readPins = () => [f.p, {...f.p, originalOperationId:randomUUID()}]; },
    (f) => { f.options.crmPublicKey = undefined; },
    (f) => { f.consumer.decisionKey = undefined; },
  ]) {
    const f = noteReadbackFixture();
    change(f);
    f.useAdapter(createWorkflowNoteReadback(f.options));
    assert.deepEqual(await f.invoke("offer"), {state:"held"});
    assert.deepEqual(f.counts, {roles:0, source:0, consent:0, native:0});
    assert.equal(f.journal.size, 0);
  }
});

test("acquires both device signatures before consuming either one-use Roles request", async () => {
  const f = noteReadbackFixture();
  assert.equal((await f.invoke("offer")).state, "pending");
  assert.deepEqual(f.challengeRoleCounts, [0, 0]);
  assert.equal(f.counts.roles, 2);
  assert.equal(f.consumedProofs.size, 2);
});

test("wrong second device signature holds without consuming the valid first proof", async () => {
  const f = noteReadbackFixture();
  f.changeDeviceProof = (proof, index) => index === 1 ? {...proof, signature:"bad"} : proof;
  assert.deepEqual(await f.invoke("offer"), {state:"held"});
  assert.equal(f.counts.roles, 0);
  assert.equal(f.counts.source, 0);
  assert.equal(f.journal.size, 0);
});

function joinedPrivateReaders() {
  const f = noteReadbackFixture();
  const phases = [];
  const timing = [];
  let phase = "prepare";
  const record = (edge, milliseconds) => {
    timing.push({phase,edge,start:f.now(),milliseconds});
    f.advance(milliseconds);
  };
  f.afterDecision = () => record("roles", 50);
  const host = createPrivateWorkflowNoteHostReaders({
    enabled: true, clock: f.now, decisionKey: f.consumer.decisionKey, crmPublicKey: f.options.crmPublicKey,
    readBinding: () => binding,
  });
  const binding = {
    ...f.p, enabled:true, revoked:false, revision:1, principal:f.a.principal,
    assignmentDigest:createHash("sha256").update(canonical(f.a)).digest("hex"),
    workflowCommittedRead:createCommittedWorkflowNoteTransport({
      enabled:true, originalRunId:f.p.originalRunId, connectionId:f.p.connectionId,
      originalOperationId:f.p.originalOperationId, bearer:"synthetic-Workflow-bearer".repeat(2),
      async fetchImpl(url, options) {
        phases.push("workflow");
        record("workflow-committed-read", 90);
        assert.equal(url, `https://workflow.bittrees.org/api/task-runs/${f.p.originalRunId}/note-review/committed`);
        assert.equal(options.signal.aborted,false);
        const decisionEnvelope = JSON.parse(Buffer.from(options.headers["x-bittrees-roles-decision"], "base64url"));
        const body = JSON.parse(options.body);
        assert.equal(body.originalRunId,f.p.originalRunId);
        assert.deepEqual(body.assignment,f.a);
        const result = Response.json({
          ...f.source,
          readAt:f.now(),
          reviewExpiresAt: Math.min(f.source.reviewExpiresAt,decisionEnvelope.decision.expiresAt),
        });
        Object.defineProperty(result,"url",{value:url});
        return result;
      },
    }),
    crmPostapprovalRead:createCommittedCrmNoteConsentTransport({
      enabled:true, pin:f.p, datasetBearer:"ab".repeat(32),
      async requestPrivateCrm(url,options) {
        phases.push("crm");
        // Model the CRM issuer's two separately authorized Workflows reads.
        // These are synthetic clock increments, not measured provider latency.
        for (let i=0;i<2;i++) {
          record("crm-workflow-read-authority", 40);
          record("crm-workflow-committed-read", 70);
        }
        record("crm-consent-transaction", 20);
        assert.equal(url,"https://crm.bittrees.org/api/private/workflow-note-consent/committed");
        assert.equal(options.signal.aborted,false);
        const body=JSON.parse(options.body);
        const decisionEnvelope=JSON.parse(Buffer.from(options.headers["x-bittrees-roles-decision"],"base64url"));
        assert.equal(body.purpose,"crm-note-delayed-pickup");
        assert.deepEqual(body.assignment,f.a);
        const consent=await f.options.readConsent(f.p,{decisionEnvelope,request:decisionEnvelope.decision.request},{
          ...f.source,
          reviewExpiresAt:Math.min(f.source.reviewExpiresAt,decisionEnvelope.decision.expiresAt),
        });
        const reply=Response.json(consent,{headers:{"cache-control":"no-store"}});
        Object.defineProperty(reply,"url",{value:url});
        return reply;
      },
    }),
  };
  const joined = createWorkflowNoteReadback({
    ...f.options,...host,
    async readNativeAcceptance(...args) {
      record("native-journal-read",30);
      return f.options.readNativeAcceptance(...args);
    },
  });
  const invoke = async (op,...args) => {
    phase = op;
    return f.invokeWith(joined,op,...args);
  };
  return {f,phases,timing,invoke};
}

test("strict signed private readers and fixed source transports compose with the one-use outbox", async () => {
  const {f,phases,invoke} = joinedPrivateReaders();
  const offered = await invoke("offer");
  assert.equal(offered.state,"pending");
  assert.deepEqual(f.challengeRoleCounts,[0,0]);
  assert.deepEqual(phases,["workflow","crm"]);
  assert.equal(f.counts.roles,2);
  assert.equal(f.journal.size,1);
});


test("synthetic phase trace preserves the original five-second handoff deadline", async (t) => {
  const {f,timing,invoke} = joinedPrivateReaders();
  const began = f.now();
  const offered = await invoke("offer");
  assert.equal(offered.state,"pending");
  const {ticket,expiresAt} = offered.handoff;
  assert.ok(expiresAt-began<=5000);
  const ready = await invoke("publish",ticket);
  assert.equal(ready.state,"ready");
  assert.equal(ready.validUntil,expiresAt);
  const inspected = await invoke("inspect");
  assert.equal(inspected.state,"eligible");
  assert.ok(f.now()<Math.min(inspected.validUntil,expiresAt));
  assert.equal(f.journal.get(f.a.assignmentId).expiresAt,expiresAt);
  assert.equal(f.journal.size,1);
  const perPhase = timing.reduce((result,{phase,milliseconds}) =>
    ({...result,[phase]:(result[phase]??0)+milliseconds}),{});
  assert.deepEqual(perPhase,{offer:430,publish:460,inspect:430});
  assert.deepEqual(timing.filter((item) => item.edge==="roles").map((item) => item.phase),
    ["offer","offer","publish","publish","inspect","inspect"]);
  assert.equal(timing.filter((item)=>item.edge==="crm-workflow-read-authority").length,6);
  assert.ok(timing.some((item)=>item.phase==="publish"&&item.edge==="native-journal-read"));
  t.diagnostic(JSON.stringify({syntheticOnly:true,perPhase,finishedInMs:f.now()-began,originalWindowMs:expiresAt-began}));

  const slow = joinedPrivateReaders();
  const delayed = await slow.invoke("offer");
  assert.equal(delayed.state,"pending");
  const old = delayed.handoff;
  // Start before expiry but finish the modeled consent reads after expiry.
  slow.f.advance(old.expiresAt-slow.f.now()-200);
  assert.deepEqual(await slow.invoke("publish",old.ticket),{state:"held"});
  assert.ok(slow.f.now()>old.expiresAt);
  assert.equal(slow.f.journal.get(slow.f.a.assignmentId).handoffId,old.ticket);
  assert.deepEqual(await slow.invoke("publish",old.ticket),{state:"held"});
  assert.deepEqual(await slow.invoke("offer"),{state:"held"});
  assert.equal(slow.f.journal.get(slow.f.a.assignmentId).state,"expired");
  assert.equal(slow.f.journal.get(slow.f.a.assignmentId).expiresAt,old.expiresAt);
  assert.equal(slow.f.journal.size,1);
  assert.ok(!slow.timing.some((item)=>item.edge==="native-journal-read"));
});
