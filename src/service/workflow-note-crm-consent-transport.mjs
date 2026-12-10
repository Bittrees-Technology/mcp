import { createHash } from "node:crypto";
import { canonical, DECISION_ENDPOINT } from "./roles-proof.mjs";
import { workflowNotePostapprovalBody, workflowNotePostapprovalParameters } from "./workflow-note-postapproval-consent.mjs";

const url = "https://crm.bittrees.org/api/private/workflow-note-consent/committed";
const uuid = (value) => typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
const number = (value) => Number.isSafeInteger(value) && value > 0;
const exact = (value, fields) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === fields.length && fields.every((key) => Object.hasOwn(value,key));
const hash = (value) => createHash("sha256").update(canonical(value)).digest("hex");
const hold = () => Error("Private committed CRM note consent transport held");
const maxResponse = 24_000;

/**
 * Unmounted delayed-pickup CRM port. Only the trusted host supplies the exact
 * original one-task pin, CRM-owned dataset bearer and authenticated HTTP
 * request implementation. Nothing reads environment or defaults to global fetch.
 * The private host and CRM issuer independently verify the signed scope.
 */
export function createCommittedCrmNoteConsentTransport({
  enabled = false, pin, datasetBearer, requestPrivateCrm,
} = {}) {
  let payload, encodedBody, expectedDigest;
  try {
    if (enabled !== true || pin?.completeTask !== false ||
        ![pin.connectionId,pin.originalRunId,pin.originalOperationId].every(uuid) || !number(pin.originalRunRevision) ||
        typeof datasetBearer !== "string" || !/^[a-f0-9]{64}$/.test(datasetBearer) ||
        typeof requestPrivateCrm !== "function") return undefined;
    const a=pin.assignment;
    if (!exact(a, ["assignmentId","taskId","taskRevision","projectId","workflowId","workflowRevision","principal"]) ||
        a.assignmentId !== pin.originalOperationId || ![a.taskId,a.projectId].every(uuid) ||
        ![a.taskRevision,a.workflowRevision].every(number) || typeof a.workflowId !== "string" ||
        a.workflowId.length < 1 || a.workflowId.length > 128 ||
        typeof a.principal !== "string" || !a.principal.startsWith("agent:") || !uuid(a.principal.slice(6))) return undefined;
    const original = structuredClone(pin);
    payload = workflowNotePostapprovalBody(original);
    encodedBody = JSON.stringify(payload);
    expectedDigest = hash(workflowNotePostapprovalParameters(original));
    if (Buffer.byteLength(encodedBody) > 8000) return undefined;
  } catch { return undefined; }

  return async (input, { signal: parentSignal } = {}) => {
    let signal, onAbort, reader;
    try {
      if (!(parentSignal instanceof AbortSignal) || parentSignal.aborted ||
          !exact(input,["body","decisionEnvelope"]) ||
          canonical(input.body) !== canonical(payload)) throw hold();
      const envelope = input.decisionEnvelope;
      const r = envelope?.decision?.request;
      if (r?.source !== "mcp.bittrees.org" || r.audience !== DECISION_ENDPOINT ||
          r.project !== "workflow" || r.action !== "workflow:claim" || r.stage !== "execute" ||
          r.resource !== "workflow:" + payload.assignment.workflowId ||
          r.principal !== payload.assignment.principal || r.operationId !== payload.assignment.assignmentId ||
          r.parametersDigest !== expectedDigest) throw hold();
      const encodedDecision = Buffer.from(JSON.stringify(envelope)).toString("base64url");
      if (encodedDecision.length > 16_384) throw hold();

      signal = AbortSignal.any([parentSignal, AbortSignal.timeout(5000)]);
      const aborted = new Promise((_, reject) => {
        onAbort = () => reject(hold());
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
      const packet = await Promise.race([aborted,(async () => {
        if (signal.aborted) throw hold();
        const response = await requestPrivateCrm(url, {
          method: "POST", redirect: "error", credentials: "omit", cache: "no-store", signal,
          headers: {
            accept: "application/json", "content-type": "application/json",
            authorization: `Bearer ${datasetBearer}`, "x-bittrees-roles-decision": encodedDecision,
          },
          body: encodedBody,
        });
        if (signal.aborted) {
          void response.body?.cancel().catch(() => {});
          throw hold();
        }
        reader = response.body?.getReader();
        const length = response.headers.get("content-length");
        if (response.status !== 200 || response.redirected || response.url !== url || !reader ||
            !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "") ||
            !response.headers.get("cache-control")?.split(",").some((v) => v.trim().toLowerCase() === "no-store") ||
            (length !== null && (!/^\d+$/.test(length) || Number(length) > maxResponse))) throw hold();

        const parts = [];
        let size = 0;
        for (;;) {
          const { value, done } = await reader.read();
          if (signal.aborted) throw hold();
          if (done) break;
          size += value.byteLength;
          if (size > maxResponse) throw hold();
          parts.push(Buffer.from(value));
        }
        const data = JSON.parse(new TextDecoder("utf-8", { fatal:true }).decode(Buffer.concat(parts)));
        if (!exact(data,["proof","signature"]) || typeof data.signature !== "string" ||
            data.signature.length < 1 || data.signature.length > 128 ||
            !data.proof || typeof data.proof !== "object" || Array.isArray(data.proof)) throw hold();
        return data;
      })()]);
      if (signal.aborted) throw hold();
      return packet;
    } catch { throw hold(); }
    finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
      if (reader) void reader.cancel().catch(() => {});
    }
  };
}
