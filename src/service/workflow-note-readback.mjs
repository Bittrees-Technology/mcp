import { createHash, createPublicKey, randomUUID } from "node:crypto";
import { authorize } from "./engine.mjs";
import { canonical, DECISION_ENDPOINT, requestMessage, verifyDecision, verifyEd25519 } from "./roles-proof.mjs";
import {
  workflowNotePostapprovalParameters,
  verifyWorkflowNotePostapprovalConsent,
} from "./workflow-note-postapproval-consent.mjs";
import { crmAssignmentParameters } from "./crm-assignment-runtime.mjs";
const digest = (v) => createHash("sha256").update(canonical(v)).digest("hex");
const uuid = (v) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
    v,
  );
const hex = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const text = (v) => typeof v === "string" && v.length > 0 && v.length <= 128;
const integer = (v) => Number.isSafeInteger(v) && v > 0;
const exact = (v, keys) =>
  v &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  Object.keys(v).length === keys.length && keys.every((key) => Object.hasOwn(v, key));
const same = (a, b) => canonical(a) === canonical(b);
const held = () => ({ state: "held" });
const reject = () => {
  throw Error("Note approval readback held");
};
const require = (v) => {
  if (!v) reject();
};
const assignmentKeys = [
  "assignmentId",
  "taskId",
  "taskRevision",
  "projectId",
  "workflowId",
  "workflowRevision",
  "principal",
];
const assignment = (a) =>
  exact(a, assignmentKeys) &&
  [a.assignmentId, a.taskId, a.projectId].every(uuid) &&
  [a.taskRevision, a.workflowRevision].every(integer) &&
  text(a.workflowId) &&
  typeof a.principal === "string" &&
  a.principal.startsWith("agent:") &&
  uuid(a.principal.slice(6));
const pinKeys = [
  "version",
  "assignment",
  "originalRunId",
  "originalRunRevision",
  "originalOperationId",
  "owner",
  "actorTokenHash",
  "tenant",
  "subject",
  "workspace",
  "bindingId",
  "connectionId",
  "credentialId",
  "runtimeBindingDigest",
  "runtimeLeaseId",
  "policyVersion",
  "policyDigest",
  "approvedAt",
  "expiresAt",
  "completeTask",
  "sourceWindowExpiresAt",
  "nativeEpoch",
  "profileId",
  "modelDigest",
  "validator",
  "criteria",
];
function validPin(p, now) {
  return (
    exact(p, pinKeys) &&
    p.version === 1 &&
    assignment(p.assignment) &&
    p.originalOperationId === p.assignment.assignmentId &&
    [
      p.originalRunId,
      p.originalOperationId,
      p.workspace,
      p.connectionId,
      p.runtimeLeaseId,
      p.nativeEpoch,
    ].every(uuid) &&
    [p.originalRunRevision, p.policyVersion, p.approvedAt, p.expiresAt].every(
      integer,
    ) &&
    p.approvedAt <= now &&
    p.expiresAt > now &&
    p.expiresAt - p.approvedAt <= 900000 &&
    [p.owner, p.tenant, p.subject, p.bindingId, p.profileId].every(text) &&
    [
      p.actorTokenHash,
      p.credentialId,
      p.runtimeBindingDigest,
      p.policyDigest,
    ].every(hex) &&
    typeof p.modelDigest === "string" &&
    /^(sha256:)?[a-f0-9]{64}$/.test(p.modelDigest) &&
    p.completeTask === false &&
    integer(p.sourceWindowExpiresAt) &&
    p.sourceWindowExpiresAt > now &&
    exact(p.validator, ["id", "revision"]) &&
    text(p.validator.id) &&
    hex(p.validator.revision) &&
    Array.isArray(p.criteria) &&
    p.criteria.length === 1 &&
    p.criteria.every(
      (c) =>
        exact(c, [
          "assignmentDigest",
          "inputDigest",
          "resultDigest",
          "evidenceReference",
          "reviewedAt",
        ]) &&
        c.assignmentDigest === digest(p.assignment) &&
        hex(c.inputDigest) &&
        hex(c.resultDigest) &&
        typeof c.evidenceReference === "string" &&
        c.evidenceReference.length > 0 &&
        c.evidenceReference.length <= 1024 &&
        integer(c.reviewedAt) &&
        c.reviewedAt <= p.approvedAt,
    )
  );
}
const snapshotKeys = [
  "version",
  "assignment",
  "originalRunId",
  "originalRunRevision",
  "originalOperationId",
  "owner",
  "connectionId",
  "tenant",
  "workspace",
  "credentialId",
  "runtimeBindingDigest",
  "runtimeLeaseId",
  "policyVersion",
  "policyDigest",
  "reviewExpiresAt",
  "queuedAt",
  "readAt",
  "revoked",
  "runState",
  "runRevision",
  "runAssignmentId",
  "runAssignmentDigest",
  "jobCount",
  "jobConnectionId",
  "jobIndex",
  "jobState",
  "approvalEventCount",
];

/** Unregistered, default-off host adapter. All readers and the atomic metadata
 * handoff journal are already-approved private capabilities, never caller URLs,
 * tokens, database handles or model callbacks. No runtime imports this module.
 * The approval hint avoids remote reads while waiting; it grants no authority.
 */
export function createWorkflowNoteReadback({
  enabled = false,
  readPins,
  readApprovalHint,
  readApproval,
  readConsent,
  readNativeCriteria,
  readNativeAcceptance,
  rolesConsumer,
  crmPublicKey,
  handoffs,
  clock = Date.now,
} = {}) {
  const wired = () =>
    enabled === true &&
    Boolean(crmPublicKey && rolesConsumer?.decisionKey) &&
    [
      readPins,
      readApprovalHint,
      readApproval,
      readConsent,
      readNativeCriteria,
      readNativeAcceptance,
      rolesConsumer?.execute,
      handoffs?.read,
      handoffs?.compareAndSet,
    ].every((f) => typeof f === "function");
  const pin = (actor, id) => {
    authorize(actor, "workflow:execute");
    require(
      uuid(id) &&
        ["crm", "workflow"].every((p) => actor.projectIds?.includes(p)),
    );
    const rows = readPins();
    require(Array.isArray(rows) && rows.length === 1 &&
      validPin(rows[0], clock()) && rows[0].assignment.assignmentId === id);
    const p = structuredClone(rows[0]);
    require(
      p.actorTokenHash === actor.tokenHash &&
        p.tenant === actor.tenant &&
        p.subject === actor.subject &&
        p.bindingId === actor.rolesAuthorityBinding,
    );
    const bs =
        rolesConsumer.bindings?.filter((b) => b.id === p.bindingId) ?? [],
      b = bs[0];
    require(
      bs.length === 1 &&
        b.publicKey &&
        b.privateKey == null &&
        b.delegationId == null &&
        b.actorTokenHash === p.actorTokenHash &&
        b.tenant === p.tenant &&
        b.subject === p.subject &&
        b.workspace === p.workspace &&
        b.principal === p.assignment.principal &&
        b.credentialId === p.credentialId &&
        b.leaseId === p.runtimeLeaseId &&
        b.runtimeBindingDigest === p.runtimeBindingDigest &&
        b.permissions?.some(
          (x) =>
            x.project === "workflow" &&
            x.resource === "workflow:" + p.assignment.workflowId &&
            x.action === "workflow:claim",
        ),
    );
    require(
      createHash("sha256")
        .update(
          createPublicKey(b.publicKey).export({ type: "spki", format: "pem" }),
        )
        .digest("hex") === p.credentialId,
    );
    return p;
  };
  async function requireDevicePair(actor, p, scope, purposes) {
    const proofs = actor.rolesProof?.proofs ?? (actor.rolesProof ? [actor.rolesProof] : []);
    require(Array.isArray(proofs) && proofs.length <= purposes.length);
    const expected = new Map(purposes.map((parameters) => [digest(parameters), parameters]));
    const found = new Set(), requestIds = new Set();
    const publicKey = rolesConsumer.bindings.find((binding) => binding.id === p.bindingId).publicKey;
    for (const proof of proofs) {
      const r = proof?.request;
      const attestation = proof?.attestation;
      const now = clock();
      require(r?.version === 1 && r.source === "mcp.bittrees.org" && r.audience === DECISION_ENDPOINT &&
        r.stage === scope.stage && r.project === scope.project && r.action === scope.action &&
        r.resource === scope.resource && r.operationId === scope.operationId &&
        r.principal === p.assignment.principal && r.credentialId === p.credentialId &&
        r.tenant === p.tenant && r.workspace === p.workspace && r.leaseId === p.runtimeLeaseId &&
        r.runtimeBindingDigest === p.runtimeBindingDigest && r.delegationId === null &&
        uuid(r.requestId) && !requestIds.has(r.requestId) &&
        integer(r.issuedAt) && Math.abs(now - r.issuedAt) <= 15000 &&
        expected.has(r.parametersDigest) && !found.has(r.parametersDigest) &&
        attestation?.request && typeof attestation.signature === "string" &&
        JSON.stringify(attestation).length <= 4096 &&
        verifyEd25519(requestMessage(r), proof.signature, publicKey));
      found.add(r.parametersDigest);
      requestIds.add(r.requestId);
    }
    const missing = [...expected].find(([hash]) => !found.has(hash));
    if (missing) {
      // Ask the real RolesConsumer for this exact device challenge with no
      // proof. Its device-held branch returns the local challenge before any
      // remote decision (which would irrevocably consume a request ID).
      const unsignedActor = {...actor, rolesProof: undefined};
      await rolesConsumer.execute(unsignedActor, p.bindingId, scope, missing[1], reject);
      reject();
    }
  }
  async function inspect(actor, id) {
    if (!wired()) return held();
    try {
      const p = pin(actor, id),
        fingerprint = digest(p),
        current = () => require(digest(pin(actor, id)) === fingerprint);
      const hint = structuredClone(await readApprovalHint(p));
      require(
        exact(hint, [
          "version",
          "originalRunId",
          "originalOperationId",
          "queuedAt",
        ]) &&
          hint.version === 1 &&
          hint.originalRunId === p.originalRunId &&
          hint.originalOperationId === id &&
          integer(hint.queuedAt) &&
          hint.queuedAt >= p.approvedAt &&
          hint.queuedAt <= clock(),
      );
      current();
      const native = structuredClone(await readNativeCriteria(p));
      current();
      require(
        exact(native, ["ready", "review", "criteria"]) &&
          native.ready === true &&
          same(native.criteria, p.criteria),
      );
      const n = native.review;
      require(
        exact(n, [
          "version",
          "epoch",
          "approvedAt",
          "expiresAt",
          "profileId",
          "modelDigest",
          "validator",
          "completeTask",
          "assignments",
        ]) &&
          n.version === 1 &&
          n.epoch === p.nativeEpoch &&
          n.profileId === p.profileId &&
          n.modelDigest === p.modelDigest &&
          same(n.validator, p.validator) &&
          n.completeTask === false &&
          integer(n.approvedAt) &&
          integer(n.expiresAt) &&
          n.approvedAt >= p.approvedAt &&
          n.approvedAt <= clock() &&
          n.expiresAt > clock() &&
          n.expiresAt <= p.expiresAt &&
          n.expiresAt - n.approvedAt <= 900000 &&
          Array.isArray(n.assignments) &&
          n.assignments.length === 1 &&
          same(n.assignments[0], p.assignment),
      );
      const consentParameters = workflowNotePostapprovalParameters(p);
      const auth = crmAssignmentParameters(p.assignment, p.connectionId, {
        kind: "task",
        assignmentId: id,
      });
      const scope = {
        project: "workflow",
        resource: "workflow:" + p.assignment.workflowId,
        action: "workflow:claim",
        operationId: id,
        stage: "execute",
        deviceChallenge: true,
      };
      // Roles decisions consume their request IDs. Requesting the second
      // challenge after the first decision would make a correct resubmission
      // fail replay detection before it can ever read either source.
      await requireDevicePair(actor, p, scope, [consentParameters, auth.parameters]);
      current();
      return await rolesConsumer.execute(
        actor,
        p.bindingId,
        scope,
        consentParameters,
        async (_params, consentEnvelope, consentContext) => {
          const freshFor = (decisionEnvelope, parameters) => {
            current();
            const r = decisionEnvelope?.decision?.request,
              d = verifyDecision(
                decisionEnvelope,
                r,
                rolesConsumer.decisionKey,
                clock(),
              );
            require(
              d.allowed &&
                d.policyVersion === p.policyVersion &&
                d.policyDigest === p.policyDigest &&
                d.leaseId === p.runtimeLeaseId &&
                r.leaseId === p.runtimeLeaseId &&
                r.runtimeBindingDigest === p.runtimeBindingDigest &&
                r.credentialId === p.credentialId &&
                r.principal === p.assignment.principal &&
                r.operationId === id &&
                r.parametersDigest === digest(parameters),
            );
            return d;
          };
          const fresh = () => freshFor(consentEnvelope, consentParameters);
          fresh();
          return await rolesConsumer.execute(
            actor,
            p.bindingId,
            scope,
            auth.parameters,
            async (_readParams, envelope, proofContext) => {
              const freshBoth = () => {
                fresh();
                freshFor(envelope, auth.parameters);
              };
              freshBoth();
              const s = structuredClone(
                await readApproval(p, structuredClone(proofContext)),
              );
              freshBoth();
              require(
                exact(s, snapshotKeys) &&
                  s.version === 1 &&
                  same(s.assignment, p.assignment) &&
                  s.originalRunId === p.originalRunId &&
                  s.originalRunRevision === p.originalRunRevision &&
                  s.originalOperationId === id &&
                  s.owner === p.owner &&
                  s.connectionId === p.connectionId &&
                  s.tenant === p.tenant &&
                  s.workspace === p.workspace &&
                  s.credentialId === p.credentialId &&
                  s.runtimeBindingDigest === p.runtimeBindingDigest &&
                  s.runtimeLeaseId === p.runtimeLeaseId &&
                  s.policyVersion === p.policyVersion &&
                  s.policyDigest === p.policyDigest &&
                  s.revoked === false &&
                  integer(s.readAt) &&
                  s.readAt <= clock() &&
                  clock() - s.readAt <= 5000 &&
                  integer(s.queuedAt) &&
                  s.queuedAt === hint.queuedAt &&
                  s.queuedAt <= s.readAt &&
                  integer(s.reviewExpiresAt) &&
                  s.reviewExpiresAt > clock() &&
                  s.runState === "running" &&
                  integer(s.runRevision) &&
                  s.runRevision > p.originalRunRevision &&
                  s.runAssignmentId === id &&
                  s.runAssignmentDigest === digest(p.assignment) &&
                  s.jobCount === 1 &&
                  s.jobConnectionId === p.connectionId &&
                  s.jobIndex === 0 &&
                  ["queued", "running"].includes(s.jobState) &&
                  s.approvalEventCount === 1,
              );
              const raw = structuredClone(
                await readConsent(
                  p,
                  structuredClone(consentContext),
                  structuredClone(s),
                ),
              );
              freshBoth();
              const c = verifyWorkflowNotePostapprovalConsent(
                raw,
                { pin: p, approval: s },
                crmPublicKey,
                clock(),
              );
              const lastNative = structuredClone(await readNativeCriteria(p));
              freshBoth();
              require(same(lastNative, native) && clock() - s.readAt <= 5000);
              const validUntil = Math.min(
                p.expiresAt,
                n.expiresAt,
                s.reviewExpiresAt,
                s.readAt + 5000,
                c.expiresAt,
                p.sourceWindowExpiresAt,
                consentEnvelope.decision.expiresAt,
                envelope.decision.expiresAt,
              );
              require(validUntil > clock());
              return {
                state: "eligible",
                pinDigest: fingerprint,
                validUntil,
                nativeEpoch: n.epoch,
                review: structuredClone(n),
                readbackContext: structuredClone(proofContext),
              };
            },
          );
        },
      );
    } catch (error) {
      if (error.deviceChallenge) throw error;
      return held();
    }
  }
  const attempt = async (actor, id, work) => {
    if (!wired()) return held();
    try {
      pin(actor, id);
      return await work();
    } catch (error) {
      if (error.deviceChallenge) throw error;
      return held();
    }
  };
  const validRecord = (r) =>
    exact(r, [
      "version",
      "state",
      "handoffId",
      "pinDigest",
      "nativeEpoch",
      "expiresAt",
      "createdAt",
      "publishedAt",
      "receipt",
    ]) &&
    r.version === 2 &&
    ["offered", "published", "acknowledged", "expired"].includes(r.state) &&
    uuid(r.handoffId) &&
    hex(r.pinDigest) &&
    uuid(r.nativeEpoch) &&
    integer(r.expiresAt) &&
    integer(r.createdAt) &&
    r.expiresAt > r.createdAt &&
    (r.publishedAt === null || integer(r.publishedAt)) &&
    (r.receipt === null ||
      (exact(r.receipt, ["digest", "acceptedAt"]) &&
        hex(r.receipt.digest) &&
        integer(r.receipt.acceptedAt)));
  const readRecord = async (id) => {
    const r = structuredClone(await handoffs.read(id));
    require(r === null || validRecord(r));
    return r;
  };
  const live = (actor, id, r, result) => {
    require(
      r.expiresAt > clock() &&
        result.state === "eligible" &&
        result.validUntil >= r.expiresAt &&
        r.pinDigest === result.pinDigest &&
        r.nativeEpoch === result.nativeEpoch &&
        digest(pin(actor, id)) === r.pinDigest,
    );
  };
  const receiver = async (p, r, result) => {
    const response = structuredClone(
      await readNativeAcceptance(
        p,
        {
          handoffId: r.handoffId,
          originalOperationId: p.originalOperationId,
          nativeEpoch: r.nativeEpoch,
          pinDigest: r.pinDigest,
          validUntil: r.expiresAt,
          identity: {
            tenant: p.tenant,
            workspace: p.workspace,
            principal: p.assignment.principal,
            credentialId: p.credentialId,
            runtimeBindingDigest: p.runtimeBindingDigest,
            runtimeLeaseId: p.runtimeLeaseId,
            reviewDigest: digest(result.review),
          },
        },
        structuredClone(result.readbackContext),
      ),
    );
    if (exact(response, ["state"]) && response.state === "absent") return null;
    require(
      exact(response, ["state", "receipt", "identity"]) &&
        response.state === "accepted" &&
        same(response.identity, {
          tenant: p.tenant,
          workspace: p.workspace,
          principal: p.assignment.principal,
          credentialId: p.credentialId,
          runtimeBindingDigest: p.runtimeBindingDigest,
          runtimeLeaseId: p.runtimeLeaseId,
          reviewDigest: digest(result.review),
        }),
    );
    const a = response.receipt;
    require(
      exact(a, [
        "version",
        "handoffId",
        "originalOperationId",
        "nativeEpoch",
        "pinDigest",
        "validUntil",
        "acceptedAt",
        "receiptDigest",
      ]) &&
        a.version === 1 &&
        a.handoffId === r.handoffId &&
        a.originalOperationId === p.originalOperationId &&
        a.nativeEpoch === r.nativeEpoch &&
        a.pinDigest === r.pinDigest &&
        a.validUntil === r.expiresAt &&
        integer(a.acceptedAt) &&
        a.acceptedAt <= clock() &&
        integer(r.publishedAt) &&
        a.acceptedAt >= r.publishedAt &&
        a.acceptedAt < r.expiresAt &&
        hex(a.receiptDigest),
    );
    return { digest: a.receiptDigest, acceptedAt: a.acceptedAt };
  };
  const confirmed = (r) => ({
    state: "acknowledged",
    handoffId: r.handoffId,
    receiptDigest: r.receipt.digest,
  });
  async function reconcile(actor, id, r, result) {
    live(actor, id, r, result);
    const receipt = await receiver(pin(actor, id), r, result);
    live(actor, id, r, result);
    if (!receipt) return null;
    if (r.state === "acknowledged") {
      require(same(r.receipt, receipt));
      return confirmed(r);
    }
    require(r.state === "published");
    const next = { ...r, state: "acknowledged", receipt };
    if (!(await handoffs.compareAndSet(id, r, next))) {
      const existing = await readRecord(id);
      require(
        existing?.state === "acknowledged" &&
          existing.handoffId === r.handoffId &&
          same(existing.receipt, receipt),
      );
    }
    live(actor, id, r, result);
    return confirmed(next);
  }
  return Object.freeze({
    inspect: async (actor, id) => {
      const r = await inspect(actor, id);
      return r.state === "eligible"
        ? { state: "eligible", validUntil: r.validUntil }
        : held();
    },
    offer: (actor, id) =>
      attempt(actor, id, async () => {
        let record = await readRecord(id);
        if (
          record &&
          (!["offered", "published"].includes(record.state) ||
            record.expiresAt <= clock())
        )
          return held();
        const result = await inspect(actor, id);
        if (result.state !== "eligible") return held();
        if (!record) {
          const candidate = {
            version: 2,
            state: "offered",
            handoffId: randomUUID(),
            pinDigest: result.pinDigest,
            nativeEpoch: result.nativeEpoch,
            expiresAt: result.validUntil,
            createdAt: clock(),
            publishedAt: null,
            receipt: null,
          };
          if (await handoffs.compareAndSet(id, null, candidate))
            record = candidate;
          else record = await readRecord(id);
        }
        require(record && ["offered", "published"].includes(record.state));
        live(actor, id, record, result);
        if (
          record.state === "published" &&
          (await reconcile(actor, id, record, result))
        )
          return held();
        live(actor, id, record, result);
        return {
          state: "pending",
          handoff: {
            ticket: record.handoffId,
            assignmentId: id,
            expiresAt: record.expiresAt,
          },
        };
      }),
    publish: (actor, id, ticket) =>
      attempt(actor, id, async () => {
        let record = await readRecord(id);
        if (
          !record ||
          !uuid(ticket) ||
          record.handoffId !== ticket ||
          record.state === "expired"
        )
          return held();
        if (record.expiresAt <= clock()) {
          if (record.state !== "acknowledged")
            await handoffs.compareAndSet(id, record, {
              ...record,
              state: "expired",
            });
          return held();
        }
        const result = await inspect(actor, id);
        live(actor, id, record, result);
        if (record.state !== "offered") {
          const ack = await reconcile(actor, id, record, result);
          if (ack) return ack;
          require(record.state === "published");
        } else {
          // Receiver must positively know this original handoff is not accepted.
          require((await receiver(pin(actor, id), record, result)) === null);
          live(actor, id, record, result);
          const next = { ...record, state: "published", publishedAt: clock() };
          if (!(await handoffs.compareAndSet(id, record, next))) {
            record = await readRecord(id);
            require(
              record?.state === "published" && record.handoffId === ticket,
            );
            const ack = await reconcile(actor, id, record, result);
            if (ack) return ack;
          } else record = next;
        }
        live(actor, id, record, result);
        // Retrying reads the SAME publication. Receiver deduplicates handoffId.
        return {
          state: "ready",
          validUntil: record.expiresAt,
          review: result.review,
        };
      }),
    acknowledge: (actor, id, ticket) =>
      attempt(actor, id, async () => {
        const r = await readRecord(id);
        require(
          r &&
            r.handoffId === ticket &&
            ["published", "acknowledged"].includes(r.state) &&
            r.expiresAt > clock(),
        );
        const result = await inspect(actor, id);
        return (await reconcile(actor, id, r, result)) ?? held();
      }),
  });
}

// Private preparation only: existing credential-owning broker applies its own
// transport authorization. No network, source token, new route or public tool.
export function workflowNoteCommittedReadRequest(pin, proofContext) {
  require(
    uuid(pin?.originalRunId) &&
      integer(pin.originalRunRevision) &&
      uuid(pin.connectionId) &&
      assignment(pin.assignment),
  );
  const envelope = proofContext?.decisionEnvelope;
  require(
    envelope?.decision?.request?.operationId === pin.assignment.assignmentId,
  );
  const header = Buffer.from(canonical(envelope)).toString("base64url");
  require(header.length <= 16384);
  return {
    method: "POST",
    path: "/api/task-runs/" + pin.originalRunId + "/note-review/committed",
    headers: {
      "content-type": "application/json",
      "x-bittrees-roles-decision": header,
    },
    body: {
      version: 1,
      connectionId: pin.connectionId,
      assignment: structuredClone(pin.assignment),
      originalRunId: pin.originalRunId,
      originalRunRevision: pin.originalRunRevision,
      destination: "crm-task-note-only",
    },
  };
}
