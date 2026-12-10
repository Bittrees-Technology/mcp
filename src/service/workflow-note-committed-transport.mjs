const uuid = (value) => typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value, fields) => object(value) && Object.keys(value).length === fields.length &&
  fields.every((key) => Object.hasOwn(value, key));
const bodyFields = ["version", "connectionId", "assignment", "originalRunId", "originalRunRevision", "destination"];
const assignmentFields = ["assignmentId", "taskId", "taskRevision", "projectId", "workflowId", "workflowRevision", "principal"];
const maxResponse = 24_000;
const hold = () => Error("Private committed Workflow transport held");

/**
 * Optional transport for workflowCommittedRead in the private note host.
 * Its host must supply an already authorized Workflow-only bearer and one
 * exact run/connection/operation. It neither finds nor creates authority.
 * The enclosing private host verifies the Roles proof and committed metadata.
 */
export function createCommittedWorkflowNoteTransport({
  enabled = false, originalRunId, connectionId, originalOperationId, bearer, fetchImpl = globalThis.fetch,
} = {}) {
  if (enabled !== true || ![originalRunId, connectionId, originalOperationId].every(uuid) ||
      typeof bearer !== "string" || !/^[\x21-\x7e]{32,512}$/.test(bearer) ||
      typeof fetchImpl !== "function") return undefined;
  const url = `https://workflow.bittrees.org/api/task-runs/${originalRunId}/note-review/committed`;
  return async (input, { signal: parentSignal } = {}) => {
    let reader;
    let onAbort;
    let signal;
    try {
      if (!(parentSignal instanceof AbortSignal) || parentSignal.aborted ||
          !exact(input, ["body", "decisionEnvelope"])) throw hold();
      const { body, decisionEnvelope } = input;
      if (!exact(body, bodyFields) || !exact(body.assignment, assignmentFields) ||
          body.version !== 1 || body.destination !== "crm-task-note-only" ||
          body.originalRunId !== originalRunId || body.connectionId !== connectionId ||
          body.assignment.assignmentId !== originalOperationId ||
          decisionEnvelope?.decision?.request?.operationId !== originalOperationId) throw hold();
      const encodedBody = JSON.stringify(body);
      const encodedDecision = Buffer.from(JSON.stringify(decisionEnvelope)).toString("base64url");
      if (Buffer.byteLength(encodedBody) > 8000 || encodedDecision.length > 16_384) throw hold();

      signal = AbortSignal.any([parentSignal, AbortSignal.timeout(5000)]);
      const aborted = new Promise((_, reject) => {
        onAbort = () => reject(hold());
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
      const result = await Promise.race([aborted, (async () => {
        if (signal.aborted) throw hold();
        const response = await fetchImpl(url, {
          method: "POST", redirect: "error", credentials: "omit", cache: "no-store", signal,
          headers: {
            accept: "application/json", "content-type": "application/json",
            authorization: `Bearer ${bearer}`, "x-bittrees-roles-decision": encodedDecision,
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
        const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)));
        if (!object(parsed)) throw hold();
        return parsed;
      })()]);
      if (signal.aborted) throw hold();
      return result;
    } catch {
      // Upstream diagnostics and secrets never leave the private host.
      throw hold();
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
      if (reader) void reader.cancel().catch(() => {});
    }
  };
}
