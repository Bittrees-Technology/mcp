// Exact independent MCP consumer of the staged CRM postapproval contract.
// No paused-proof fallback, network, token, grant or issuer lives here.
import { createHash } from "node:crypto";
import { canonical, verifyEd25519 } from "./roles-proof.mjs";
const hash = (v) => createHash("sha256").update(canonical(v)).digest("hex");
const exact = (v, ks) =>
  v &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  Object.keys(v).length === ks.length &&
  ks.every((k) => Object.hasOwn(v, k));
const int = (v) => Number.isSafeInteger(v) && v > 0;
const hex = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const keys = [
  "version",
  "issuer",
  "audience",
  "kind",
  "purpose",
  "assignmentDigest",
  "connectionId",
  "originalRunId",
  "originalRunRevision",
  "originalOperationId",
  "runRevision",
  "queuedAt",
  "approvalDigest",
  "policyVersion",
  "policyDigest",
  "credentialId",
  "runtimeBindingDigest",
  "runtimeLeaseId",
  "sourceWindowExpiresAt",
  "completeTask",
  "tenant",
  "workspace",
  "destination",
  "issuedAt",
  "expiresAt",
];
const stable = [
  "connectionId",
  "originalRunId",
  "originalRunRevision",
  "originalOperationId",
  "runRevision",
  "queuedAt",
  "owner",
  "tenant",
  "workspace",
  "credentialId",
  "runtimeBindingDigest",
  "runtimeLeaseId",
  "policyVersion",
  "policyDigest",
  "jobConnectionId",
  "jobIndex",
];
export const workflowNotePostapprovalBody = (p) => ({
  version: 1,
  connectionId: p.connectionId,
  assignment: structuredClone(p.assignment),
  originalRunId: p.originalRunId,
  originalRunRevision: p.originalRunRevision,
  destination: "crm-task-note-only",
  purpose: "crm-note-delayed-pickup",
});
export const workflowNotePostapprovalParameters = (p) => ({
  tool: "workflow_crm_postapproval_note_consent",
  arguments: {
    connectionId: p.connectionId,
    workflowId: p.assignment.workflowId,
    assignmentDigest: hash(p.assignment),
    originalRunId: p.originalRunId,
    originalRunRevision: p.originalRunRevision,
    destination: "crm-task-note-only",
    purpose: "crm-note-delayed-pickup",
    operationId: p.assignment.assignmentId,
  },
});
export function workflowNoteApprovalDigest(a) {
  return hash({
    assignmentDigest: a.runAssignmentDigest,
    ...Object.fromEntries(stable.map((k) => [k, a[k]])),
    destination: "crm-task-note-only",
  });
}
// approval is an independently authenticated Workflows committed snapshot;
// sourceWindowExpiresAt is from the ORIGINAL reviewed host pin, not this packet.
export function verifyWorkflowNotePostapprovalConsent(
  packet,
  context,
  key,
  now = Date.now(),
) {
  const deny = () => {
    throw Error("Current exact postapproval CRM note consent required");
  };
  const p = context?.pin;
  const a = context?.approval;
  if (
    !exact(packet, ["proof", "signature"]) ||
    !exact(packet.proof, keys) ||
    !p?.assignment ||
    !a?.assignment ||
    !int(now) ||
    !int(p.originalRunRevision) ||
    typeof p.originalOperationId !== "string" ||
    p.originalOperationId !== p.assignment.assignmentId ||
    p.completeTask !== false ||
    !int(p.expiresAt) ||
    !int(a.reviewExpiresAt) ||
    stable.some((k) => a[k] === undefined)
  ) deny();
  const c = packet.proof;
  let h, approvalHash, approvalAssignmentHash;
  try {
    h = hash(p.assignment);
    approvalAssignmentHash = hash(a.assignment);
    approvalHash = workflowNoteApprovalDigest(a);
  } catch {
    deny();
  }
  if (approvalAssignmentHash !== h || c.approvalDigest !== approvalHash)
    deny();
  if (
    c.version !== 1 ||
    c.issuer !== "https://crm.bittrees.org" ||
    c.audience !== "https://mcp.bittrees.org" ||
    c.kind !== "workflow-note-postapproval-consent" ||
    c.purpose !== "crm-note-delayed-pickup" ||
    c.completeTask !== false ||
    c.destination !== "crm-task-note-only" ||
    !int(c.issuedAt) ||
    !int(c.expiresAt) ||
    c.issuedAt > now ||
    c.expiresAt <= now ||
    c.expiresAt <= c.issuedAt ||
    c.expiresAt - c.issuedAt > 5000 ||
    !int(p.sourceWindowExpiresAt) ||
    c.sourceWindowExpiresAt !== p.sourceWindowExpiresAt ||
    c.expiresAt >
      Math.min(p.sourceWindowExpiresAt, p.expiresAt, a.reviewExpiresAt) ||
    !int(a.readAt) ||
    a.readAt > now ||
    now - a.readAt > 5000 ||
    !int(a.queuedAt) ||
    a.queuedAt > a.readAt ||
    c.issuedAt < a.queuedAt ||
    a.revoked !== false ||
    a.runState !== "running" ||
    a.jobCount !== 1 ||
    a.approvalEventCount !== 1 ||
    a.jobIndex !== 0 ||
    !["queued", "running"].includes(a.jobState) ||
    a.jobConnectionId !== p.connectionId ||
    a.runAssignmentId !== p.originalOperationId ||
    a.runAssignmentDigest !== h ||
    c.assignmentDigest !== h ||
    !int(a.runRevision) ||
    a.runRevision <= p.originalRunRevision
  )
    deny();
  for (const field of [
    "connectionId",
    "originalRunId",
    "originalRunRevision",
    "originalOperationId",
    "tenant",
    "workspace",
    "credentialId",
    "runtimeBindingDigest",
    "runtimeLeaseId",
    "policyVersion",
    "policyDigest",
  ])
    if (c[field] !== p[field] || a[field] !== p[field]) deny();
  for (const field of ["runRevision", "queuedAt"])
    if (c[field] !== a[field]) deny();
  if (
    a.owner !== p.owner ||
    !hex(c.approvalDigest) ||
    !hex(c.policyDigest) ||
    !verifyEd25519(
      "Bittrees CRM Workflows assignment proof v1\n" + canonical(c),
      packet.signature,
      key,
    )
  )
    deny();
  return c;
}
