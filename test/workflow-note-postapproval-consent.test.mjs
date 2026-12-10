import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { canonical } from "../src/service/roles-proof.mjs";
import {
  verifyWorkflowNotePostapprovalConsent,
  workflowNotePostapprovalBody,
  workflowNotePostapprovalParameters,
} from "../src/service/workflow-note-postapproval-consent.mjs";

const sha = (v) => createHash("sha256").update(canonical(v)).digest("hex");
const now = 1_798_000_004_000;
const crm = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
const key = (pair) => pair.publicKey.export({ type: "spki", format: "pem" });
const exactDenial = /Current exact postapproval CRM note consent required/;
function signed(proof, pair = crm) {
  return {
    proof,
    signature: sign(
      null, Buffer.from("Bittrees CRM Workflows assignment proof v1\n" + canonical(proof)), pair.privateKey,
    ).toString("base64"),
  };
}
function scenario() {
  const assignment = { assignmentId: "op-1", workflowId: "workflow-1", sourceRevision: 42 };
  const shared = {
    connectionId: "connection-1", originalRunId: "run-1", originalRunRevision: 4,
    originalOperationId: "op-1", tenant: "tenant-1", workspace: "workspace-1", credentialId: "credential-1",
    runtimeBindingDigest: "b".repeat(64), runtimeLeaseId: "lease-1",
    policyVersion: 31, policyDigest: "a".repeat(64),
  };
  const pin = {
    ...shared, assignment, owner: "owner-1", completeTask: false,
    expiresAt: now + 8000, sourceWindowExpiresAt: now + 4100,
  };
  const approval = {
    ...shared, assignment: structuredClone(assignment), owner: "owner-1", runRevision: 5,
    queuedAt: now - 850, readAt: now - 150, reviewExpiresAt: now + 4000,
    revoked: false, runState: "running", jobCount: 1, approvalEventCount: 1,
    jobIndex: 0, jobState: "queued", jobConnectionId: "connection-1",
    runAssignmentId: "op-1", runAssignmentDigest: sha(assignment),
  };
  // Independently model the CRM publisher's exact signed committed snapshot fields.
  const committed = {
    ...shared, assignmentDigest: sha(assignment), owner: "owner-1",
    runRevision: 5, queuedAt: now - 850, jobConnectionId: "connection-1",
    jobIndex: 0, destination: "crm-task-note-only",
  };
  const proof = {
    ...shared, version: 1, issuer: "https://crm.bittrees.org",
    audience: "https://mcp.bittrees.org", kind: "workflow-note-postapproval-consent",
    purpose: "crm-note-delayed-pickup", completeTask: false, destination: "crm-task-note-only",
    assignmentDigest: sha(assignment), approvalDigest: sha(committed), runRevision: 5,
    queuedAt: committed.queuedAt, issuedAt: now - 50, expiresAt: now + 3900,
    sourceWindowExpiresAt: now + 4100,
  };
  return { proof, context: { pin, approval } };
}
const verify = (packet, context, pem = key(crm), time = now) =>
  verifyWorkflowNotePostapprovalConsent(packet, context, pem, time);

test("accepts only the exact committed note-only proof from the pinned CRM issuer", () => {
  const { proof, context } = scenario();
  assert.deepEqual(verify(signed(proof), context), proof);
  assert.throws(() => verify(signed(proof, other), context), exactDenial);
  assert.throws(() => verify(signed(proof), context, key(other)), exactDenial);
  const tampered = signed(proof);
  tampered.proof = { ...proof, workspace: "another" };
  assert.throws(() => verify(tampered, context), exactDenial);
});

test("consent has a distinct purpose and binds the exact immutable assignment", () => {
  const { context: { pin } } = scenario();
  const body = workflowNotePostapprovalBody(pin);
  assert.notEqual(body.assignment, pin.assignment);
  assert.equal(body.destination, "crm-task-note-only");
  assert.equal(body.purpose, "crm-note-delayed-pickup");
  assert.deepEqual(workflowNotePostapprovalParameters(pin), {
    tool: "workflow_crm_postapproval_note_consent", arguments: {
      connectionId: pin.connectionId, workflowId: pin.assignment.workflowId,
      assignmentDigest: sha(pin.assignment), originalRunId: pin.originalRunId,
      originalRunRevision: pin.originalRunRevision, destination: "crm-task-note-only",
      purpose: "crm-note-delayed-pickup", operationId: "op-1",
    },
  });
});

test("signed semantic substitutions never authorize another operation or task status mutation", () => {
  for (const [field, value] of Object.entries({
    audience: "https://workflow.bittrees.org", issuer: "https://roles.bittrees.org",
    purpose: "workflow-note-consent", kind: "workflow-note-consent", completeTask: true,
    destination: "crm-task-finish", assignmentDigest: "c".repeat(64),
    approvalDigest: "d".repeat(64), originalOperationId: "op-2", originalRunId: "run-2",
    originalRunRevision: 3, runRevision: 6, tenant: "another", workspace: "another",
    runtimeLeaseId: "lease-2", policyVersion: 32, connectionId: "connection-2",
  })) {
    const { proof, context } = scenario();
    assert.throws(() => verify(signed({ ...proof, [field]: value }), context), exactDenial, field);
  }
  const { proof, context } = scenario();
  assert.throws(() => verify(signed({ ...proof, status: "Done" }), context), exactDenial);
});

test("expired, stale, premature or malformed readback and original deadline all fail closed", () => {
  const mutate = [
    (f) => { f.proof.expiresAt = now; },
    (f) => { f.proof.issuedAt = now + 1; },
    (f) => { f.proof.issuedAt = now - 900; },
    (f) => { f.proof.sourceWindowExpiresAt += 1; },
    (f) => { f.proof.expiresAt = now + 4001; },
    (f) => { f.context.approval.readAt = now - 5001; },
    (f) => { f.context.approval.revoked = true; },
    (f) => { f.context.approval.reviewExpiresAt = NaN; },
    (f) => { delete f.context.pin.expiresAt; },
    (f) => { f.context.approval.jobCount = 2; },
    (f) => { f.context.pin.assignment.assignmentId = "op-2"; },
    (f) => { f.context.pin.completeTask = true; },
    (f) => { f.context.approval.approvalEventCount = 0; },
    (f) => { f.context.approval.assignment.sourceRevision = 43; },
    (f) => { f.context.approval.assignment.sourceRevision = undefined; },
  ];
  for (const modify of mutate) {
    const f = scenario();
    modify(f);
    assert.throws(() => verify(signed(f.proof), f.context), exactDenial, String(modify));
  }
  const { proof, context } = scenario();
  assert.throws(() => verify(signed(proof), null), exactDenial);
  assert.throws(() => verify(signed(proof), context, key(crm), NaN), exactDenial);
});
