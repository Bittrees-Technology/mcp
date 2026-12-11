import { createHash } from "node:crypto";
import { canonical } from "./roles-proof.mjs";
export const workBindingDigest = (v) =>
  createHash("sha256").update(canonical(v)).digest("hex");
const exact = (v, k) =>
  v &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  Object.keys(v).sort().join(",") === k.slice().sort().join(",");
const uuid = (v) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
    v,
  );
const hex = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const int = (v) => Number.isSafeInteger(v) && v > 0;
const text = (v) =>
  typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,127}$/.test(v);
const fields = [
  "version",
  "id",
  "actorTokenHash",
  "tenant",
  "subject",
  "rolesBindingId",
  "principal",
  "credentialId",
  "delegationId",
  "connectionId",
  "workflowId",
  "workflowRevision",
  "crmOwnerId",
  "crmWorkspaceId",
  "crmProjectId",
  "workSelector",
  "approvedAt",
  "expiresAt",
  "completionApproval",
];
const reject = () => {
  throw Error("Invalid, expired or ambiguous work assignment binding");
};
export function validateWorkAssignmentBindings(
  input,
  { now = Date.now() } = {},
) {
  if (!Array.isArray(input) || input.length > 60) reject();
  const ids = new Set(),
    selectors = new Set();
  for (const c of input) {
    if (
      !exact(c, fields) ||
      c.version !== 1 ||
      ![c.id, c.tenant, c.subject, c.rolesBindingId, c.workflowId].every(
        text,
      ) ||
      ![c.actorTokenHash, c.credentialId].every(hex) ||
      typeof c.principal !== "string" ||
      !c.principal.startsWith("agent:") ||
      !uuid(c.principal.slice(6)) ||
      !(c.delegationId === null || uuid(c.delegationId)) ||
      ![c.connectionId, c.crmOwnerId, c.crmWorkspaceId, c.crmProjectId].every(
        uuid,
      ) ||
      !int(c.workflowRevision) ||
      !int(c.approvedAt) ||
      !int(c.expiresAt) ||
      c.approvedAt > now ||
      c.expiresAt <= now ||
      c.expiresAt <= c.approvedAt
    )
      reject();
    const s = c.workSelector;
    if (
      !exact(s, ["source", "requiredRoleResource", "works"]) ||
      s.source !== "crm" ||
      !text(s.requiredRoleResource) ||
      !s.requiredRoleResource.startsWith("project:crm:role:") ||
      s.requiredRoleResource.length <= "project:crm:role:".length ||
      !Array.isArray(s.works) ||
      s.works.length < 1 ||
      s.works.length > 60
    )
      reject();
    const works = new Set();
    for (const w of s.works) {
      if (
        !exact(w, ["workId", "workRevision"]) ||
        !uuid(w.workId) ||
        !int(w.workRevision) ||
        works.has(w.workId)
      )
        reject();
      works.add(w.workId);
    }
    const a = c.completionApproval;
    if (
      !exact(
        a,
        a?.approved === false
          ? ["approved"]
          : ["approved", "approvalRef", "approvedAt", "expiresAt"],
      ) ||
      typeof a.approved !== "boolean" ||
      (a.approved &&
        (!text(a.approvalRef) ||
          !int(a.approvedAt) ||
          !int(a.expiresAt) ||
          a.approvedAt < c.approvedAt ||
          a.approvedAt > now ||
          a.expiresAt <= now ||
          a.expiresAt > c.expiresAt ||
          a.expiresAt <= a.approvedAt))
    )
      reject();
    const identity = canonical([
      c.actorTokenHash,
      c.tenant,
      c.subject,
      c.connectionId,
      c.workflowId,
      c.crmProjectId,
    ]);
    if (ids.has(c.id) || selectors.has(identity)) reject();
    ids.add(c.id);
    selectors.add(identity);
  }
  return structuredClone(input);
}
export function parseWorkAssignmentBindings(raw, options) {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > 262144) reject();
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    reject();
  }
  return validateWorkAssignmentBindings(parsed, options);
}
export function workAssignmentParameters(binding, input) {
  if (
    !exact(input, [
      "bindingId",
      "operationId",
      "action",
      "workId",
      "workRevision",
      "workflowId",
      "workflowRevision",
      "requiredRoleResource",
    ]) ||
    input.bindingId !== binding.id ||
    !uuid(input.operationId) ||
    !["assign", "complete"].includes(input.action) ||
    input.workflowId !== binding.workflowId ||
    input.workflowRevision !== binding.workflowRevision ||
    input.requiredRoleResource !== binding.workSelector.requiredRoleResource ||
    !binding.workSelector.works.some(
      (w) => w.workId === input.workId && w.workRevision === input.workRevision,
    )
  )
    reject();
  if (input.action === "complete" && !binding.completionApproval.approved)
    reject();
  return {
    tool:
      input.action === "assign"
        ? "workflow_work_assignment_prepare"
        : "workflow_work_completion_prepare",
    arguments: {
      version: 1,
      operationId: input.operationId,
      connectionId: binding.connectionId,
      workflowId: binding.workflowId,
      workflowRevision: binding.workflowRevision,
      crmOwnerId: binding.crmOwnerId,
      crmWorkspaceId: binding.crmWorkspaceId,
      crmProjectId: binding.crmProjectId,
      workId: input.workId,
      workRevision: input.workRevision,
      requiredRoleResource: input.requiredRoleResource,
      workSelectorDigest: workBindingDigest(binding.workSelector),
      completionApprovalDigest:
        input.action === "complete"
          ? workBindingDigest(binding.completionApproval)
          : null,
    },
  };
}
