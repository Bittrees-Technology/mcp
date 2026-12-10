import { createHash } from "node:crypto";
import { canonical, DECISION_ENDPOINT, verifyDecision } from "./roles-proof.mjs";
import { crmAssignmentParameters } from "./crm-assignment-runtime.mjs";
import {
  verifyWorkflowNotePostapprovalConsent,
  workflowNotePostapprovalBody,
  workflowNotePostapprovalParameters,
} from "./workflow-note-postapproval-consent.mjs";

const hash = (v) => createHash("sha256").update(canonical(v)).digest("hex");
const id = (v) => typeof v === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
const text = (v) => typeof v === "string" && v.length > 0 && v.length <= 128;
const hex = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const time = (v) => Number.isSafeInteger(v) && v > 0;
const hold = () => Error("Private Workflow note source read held");
const must = (value) => { if (!value) throw hold(); };
const identity = [
  "originalRunId", "originalRunRevision", "originalOperationId",
  "tenant", "workspace", "connectionId", "credentialId", "runtimeLeaseId",
  "runtimeBindingDigest", "policyVersion", "policyDigest",
];
const snapshotFields = [
  ...identity, "version", "owner", "assignment", "reviewExpiresAt", "queuedAt",
  "readAt", "revoked", "runState", "runRevision", "runAssignmentId", "runAssignmentDigest",
  "jobCount", "jobConnectionId", "jobIndex", "jobState", "approvalEventCount",
];
const exact = (v, keys) => v && typeof v === "object" && !Array.isArray(v) &&
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const sides = {
  committed: "workflowCommittedRead",
  consent: "crmPostapprovalRead",
};

/**
 * Unmounted host-only readers for createWorkflowNoteReadback. readBinding is
 * synchronous, private and opt-in for one original operation; its two methods
 * are separate, source-bound transports already in the host's custody. Neither
 * reader accepts a URL, bearer, headers, destination, input text or new grant.
 * A transport must use its own verified private service connection and must
 * never select a URL or retrieve credentials from these request objects.
 */
export function createPrivateWorkflowNoteHostReaders({
  enabled = false,
  readBinding,
  decisionKey,
  crmPublicKey,
  clock = Date.now,
} = {}) {
  if (enabled !== true || typeof readBinding !== "function" || !decisionKey || !crmPublicKey) return undefined;

  function bindingFor(pin, side) {
    const current = clock();
    must(id(pin?.originalRunId) && id(pin?.originalOperationId) &&
      pin.originalOperationId === pin.assignment?.assignmentId &&
      [pin.bindingId, pin.owner, pin.subject].every(text) && hex(pin.actorTokenHash) &&
      pin.completeTask === false &&
      time(pin.expiresAt) && pin.expiresAt > current &&
      time(pin.sourceWindowExpiresAt) && pin.sourceWindowExpiresAt > current);
    const b = readBinding();
    must(b && b.enabled === true && b.revoked === false &&
      identity.every((k) => pin[k] != null && b[k] === pin[k]) &&
      b.bindingId === pin.bindingId && b.owner === pin.owner &&
      b.subject === pin.subject && b.actorTokenHash === pin.actorTokenHash &&
      b.principal === pin.assignment.principal && b.completeTask === false &&
      b.assignmentDigest === hash(pin.assignment) &&
      b.sourceWindowExpiresAt === pin.sourceWindowExpiresAt &&
      time(b.expiresAt) && b.expiresAt > current &&
      Number.isSafeInteger(b.revision) && b.revision > 0 &&
      typeof b[sides[side]] === "function" &&
      typeof b[sides.committed] === "function" &&
      typeof b[sides.consent] === "function" &&
      b[sides.committed] !== b[sides.consent]);
    return {
      reader: b[sides[side]],
      revision: b.revision,
      expiresAt: b.expiresAt,
    };
  }

  function authorize(pin, proof, side, deadline) {
    const now = clock();
    const parameters = side === "committed"
      ? crmAssignmentParameters(pin.assignment, pin.connectionId, { kind: "task" }).parameters
      : workflowNotePostapprovalParameters(pin);
    const r = proof?.request;
    const d = verifyDecision(proof?.decisionEnvelope, r, decisionKey, now);
    must(r?.version === 1 && r.source === "mcp.bittrees.org" &&
      r.audience === DECISION_ENDPOINT && id(r.requestId) &&
      r.stage === "execute" && r.project === "workflow" && r.action === "workflow:claim" &&
      r.resource === "workflow:" + pin.assignment.workflowId &&
      r.delegationId === null && time(r.issuedAt) && r.issuedAt <= now + 1000 &&
      r.issuedAt >= now - 15000 && r.operationId === pin.originalOperationId &&
      r.principal === pin.assignment.principal && r.tenant === pin.tenant &&
      r.workspace === pin.workspace && r.credentialId === pin.credentialId &&
      r.runtimeBindingDigest === pin.runtimeBindingDigest && r.leaseId === pin.runtimeLeaseId &&
      d.allowed === true && d.leaseId === pin.runtimeLeaseId &&
      d.policyVersion === pin.policyVersion && d.policyDigest === pin.policyDigest &&
      time(d.checkedAt) && d.expiresAt > d.checkedAt &&
      r.parametersDigest === hash(parameters));
    const validUntil = Math.min(d.expiresAt, deadline, pin.expiresAt, pin.sourceWindowExpiresAt);
    must(validUntil > now);
    return { validUntil, decisionExpiresAt: d.expiresAt };
  }

  function snapshot(pin, approval, sourceDeadline) {
    const now = clock();
    must(exact(approval, snapshotFields) && identity.every((k) => approval[k] === pin[k]) &&
      approval.version === 1 && approval.owner === pin.owner && approval.revoked === false &&
      time(approval.readAt) && approval.readAt <= now && now - approval.readAt <= 5000 &&
      time(approval.queuedAt) && approval.queuedAt <= approval.readAt &&
      time(approval.reviewExpiresAt) && approval.reviewExpiresAt > now &&
      approval.reviewExpiresAt <= sourceDeadline &&
      approval.runState === "running" && Number.isSafeInteger(approval.runRevision) &&
      approval.runRevision > pin.originalRunRevision && approval.runAssignmentId === pin.originalOperationId &&
      approval.runAssignmentDigest === hash(pin.assignment) && hash(approval.assignment) === hash(pin.assignment) &&
      approval.jobCount === 1 && approval.jobConnectionId === pin.connectionId && approval.jobIndex === 0 &&
      ["queued", "running"].includes(approval.jobState) && approval.approvalEventCount === 1);
  }

  async function oneRead(pinInput, proofInput, side, initialSnapshot) {
    try {
      const pin = structuredClone(pinInput);
      const proof = structuredClone(proofInput);
      const before = bindingFor(pin, side);
      const { validUntil, decisionExpiresAt } = authorize(pin, proof, side, before.expiresAt);
      const a = initialSnapshot === undefined ? undefined : structuredClone(initialSnapshot);
      if (side === "consent") {
        // The CRM read authorizes a different purpose and may have a shorter
        // TTL than the independent Workflow read. Never demand equal TTLs.
        snapshot(pin, a, Number.MAX_SAFE_INTEGER);
      }
      const { purpose, ...committedBody } = workflowNotePostapprovalBody(pin);
      const signal = AbortSignal.timeout(Math.max(1, Math.min(5000, validUntil - clock())));
      const payload = {
        body: side === "committed" ? committedBody : { ...committedBody, purpose },
        decisionEnvelope: proof.decisionEnvelope,
      };
      // Only the exact body and signed Roles envelope cross each private trust
      // boundary. Never send the other source's response or credentials.
      const response = await waitForRead(before.reader, payload, signal);
      const after = bindingFor(pin, side);
      must(!signal.aborted && after.reader === before.reader &&
        after.revision === before.revision && after.expiresAt === before.expiresAt);
      authorize(pin, proof, side, after.expiresAt);
      // The source computes its own review/device/owner deadlines. Its
      // snapshot must not outlive this specific signed read decision, but
      // it does not know local admission deadlines. Do not widen either:
      // local timeout/rechecks are separate, and the consent proof must fit
      // the local bound before it can enter the original handoff.
      if (side === "committed") snapshot(pin, response, decisionExpiresAt);
      else {
        snapshot(pin, a, Number.MAX_SAFE_INTEGER);
        const current = verifyWorkflowNotePostapprovalConsent(response, { pin, approval: a }, crmPublicKey, clock());
        must(current.expiresAt <= validUntil);
      }
      return response;
    } catch { throw hold(); }
  }

  return Object.freeze({
    readApproval: (pin, proof) => oneRead(pin, proof, "committed"),
    readConsent: (pin, proof, approval) => oneRead(pin, proof, "consent", approval),
  });
}

async function waitForRead(read, payload, signal) {
  let onAbort;
  try {
    const timeout = new Promise((_, reject) => {
      onAbort = () => reject(hold());
      signal.addEventListener("abort", onAbort, { once: true });
    });
    const data = await Promise.race([
      Promise.resolve().then(() => {
        must(!signal.aborted);
        return read(structuredClone(payload), { signal });
      }),
      timeout,
    ]);
    // Contract callbacks must already bound response body at parsing. This
    // extra bound checks the returned projection before any use.
    must(Buffer.byteLength(JSON.stringify(data) ?? "") <= 24_000);
    return structuredClone(data);
  } finally { signal.removeEventListener("abort", onAbort); }
}
