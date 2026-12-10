import assert from "node:assert/strict";
import {
  createHash,
  generateKeyPairSync,
  randomUUID,
  sign,
  verify,
} from "node:crypto";
import { createWorkflowNoteReadback } from "../../src/service/workflow-note-readback.mjs";
import {
  workflowNoteApprovalDigest,
  workflowNotePostapprovalParameters,
} from "../../src/service/workflow-note-postapproval-consent.mjs";
import { RolesConsumer } from "../../src/service/roles-consumer.mjs";
import {
  canonical,
  requestMessage,
  decisionMessage,
} from "../../src/service/roles-proof.mjs";
const digest = (v) => createHash("sha256").update(canonical(v)).digest("hex");
const keys = () => generateKeyPairSync("ed25519");
export function noteReadbackFixture() {
  let now = 1000000;
  const native = keys(),
    gateway = keys(),
    roles = keys(),
    crm = keys(),
    pub = native.publicKey.export({ type: "spki", format: "pem" });
  const a = {
    assignmentId: randomUUID(),
    taskId: randomUUID(),
    taskRevision: 2,
    projectId: randomUUID(),
    workflowId: "reviewed-note",
    workflowRevision: 1,
    principal: "agent:" + randomUUID(),
  };
  const actor = {
    tenant: "fixture",
    subject: "native",
    tokenHash: "a".repeat(64),
    audience: "https://mcp.bittrees.org",
    expiresAt: Date.now() + 120000,
    permissions: ["workflow:execute"],
    projectIds: ["crm", "workflow"],
    rolesAuthorityBinding: "fixture",
  };
  const p = {
    version: 1,
    assignment: a,
    originalRunId: randomUUID(),
    originalRunRevision: 1,
    originalOperationId: a.assignmentId,
    owner: "fixture-owner",
    actorTokenHash: actor.tokenHash,
    tenant: actor.tenant,
    subject: actor.subject,
    workspace: randomUUID(),
    bindingId: actor.rolesAuthorityBinding,
    connectionId: randomUUID(),
    credentialId: createHash("sha256").update(pub).digest("hex"),
    runtimeBindingDigest: "b".repeat(64),
    runtimeLeaseId: randomUUID(),
    policyVersion: 1,
    policyDigest: "c".repeat(64),
    approvedAt: now - 1000,
    expiresAt: now + 90000,
    completeTask: false,
    sourceWindowExpiresAt: now + 90000,
    nativeEpoch: randomUUID(),
    profileId: "fixture-profile",
    modelDigest: "d".repeat(64),
    validator: { id: "fixture-exact", revision: "e".repeat(64) },
    criteria: [
      {
        assignmentDigest: digest(a),
        inputDigest: "1".repeat(64),
        resultDigest: "2".repeat(64),
        evidenceReference: "synthetic-source-evidence",
        reviewedAt: now - 2000,
      },
    ],
  };
  const binding = {
    id: p.bindingId,
    tenant: p.tenant,
    subject: p.subject,
    actorTokenHash: p.actorTokenHash,
    workspace: p.workspace,
    principal: a.principal,
    credentialId: p.credentialId,
    leaseId: p.runtimeLeaseId,
    runtimeBindingDigest: p.runtimeBindingDigest,
    publicKey: pub,
    permissions: [
      {
        project: "workflow",
        resource: "workflow:" + a.workflowId,
        action: "workflow:claim",
      },
    ],
  };
  const f = {
    p,
    a,
    actor,
    native: {
      ready: true,
      review: {
        version: 1,
        epoch: p.nativeEpoch,
        approvedAt: p.approvedAt,
        expiresAt: now + 60000,
        profileId: p.profileId,
        modelDigest: p.modelDigest,
        validator: p.validator,
        completeTask: false,
        assignments: [a],
      },
      criteria: p.criteria,
    },
    hint: {
      version: 1,
      originalRunId: p.originalRunId,
      originalOperationId: a.assignmentId,
      queuedAt: now - 500,
    },
    source: {
      version: 1,
      assignment: a,
      originalRunId: p.originalRunId,
      originalRunRevision: 1,
      originalOperationId: a.assignmentId,
      owner: p.owner,
      connectionId: p.connectionId,
      tenant: p.tenant,
      workspace: p.workspace,
      credentialId: p.credentialId,
      runtimeBindingDigest: p.runtimeBindingDigest,
      runtimeLeaseId: p.runtimeLeaseId,
      policyVersion: p.policyVersion,
      policyDigest: p.policyDigest,
      reviewExpiresAt: p.expiresAt,
      queuedAt: now - 500,
      readAt: now,
      revoked: false,
      runState: "running",
      runRevision: 2,
      runAssignmentId: a.assignmentId,
      runAssignmentDigest: digest(a),
      jobCount: 1,
      jobConnectionId: p.connectionId,
      jobIndex: 0,
      jobState: "queued",
      approvalEventCount: 1,
    },
    counts: { roles: 0, source: 0, consent: 0, native: 0 },
    consumedProofs: new Set(),
    challengeRoleCounts: [],
    changeDeviceProof: (proof) => proof,
    journal: new Map(),
    allow: true,
    changeDecision: (d) => d,
    changeProof: (c) => c,
    afterSource: () => {},
    afterConsent: () => {},
    afterCas: () => {},
  };
  const consumer = new RolesConsumer({
    bindings: [binding],
    gatewayKey: gateway.privateKey.export({ type: "pkcs8", format: "pem" }),
    decisionKey: roles.publicKey.export({ type: "spki", format: "pem" }),
    clock: () => now,
    request: async (_url, options) => {
      f.counts.roles++;
      const b = JSON.parse(options.body),
        bytes = Buffer.from(requestMessage(b.request));
      assert(
        verify(
          null,
          bytes,
          native.publicKey,
          Buffer.from(b.principalSignature, "base64"),
        ),
      );
      assert(
        verify(
          null,
          bytes,
          gateway.publicKey,
          Buffer.from(b.signature, "base64"),
        ),
      );
      assert(b.runtimeAttestation?.request?.synthetic === true);
      // Model the actual Roles one-use authority-request table.
      if (f.consumedProofs.has(b.request.requestId)) return Response.json({}, {status:409});
      f.consumedProofs.add(b.request.requestId);
      const decision = f.changeDecision({
        version: 1,
        issuer: "https://roles.bittrees.org",
        audience: "https://mcp.bittrees.org",
        request: b.request,
        allowed: f.allow,
        checkedAt: now,
        expiresAt: now + 5000,
        requiresSourceAuthorization: true,
        leaseId: p.runtimeLeaseId,
        policyVersion: p.policyVersion,
        policyDigest: p.policyDigest,
      });
      f.afterDecision?.();
      return Response.json({
        decision,
        signature: sign(
          null,
          Buffer.from(decisionMessage(decision)),
          roles.privateKey,
        ).toString("base64"),
      });
    },
  });
  const options = {
    enabled: true,
    clock: () => now,
    readPins: () => [p],
    rolesConsumer: consumer,
    crmPublicKey: crm.publicKey.export({ type: "spki", format: "pem" }),
    readApprovalHint: async () => f.hint,
    readNativeAcceptance: async (_pin, metadata, context) => {
      assert.equal(context.request.operationId, a.assignmentId);
      assert.deepEqual(metadata.identity, {
        tenant: p.tenant,
        workspace: p.workspace,
        principal: a.principal,
        credentialId: p.credentialId,
        runtimeBindingDigest: p.runtimeBindingDigest,
        runtimeLeaseId: p.runtimeLeaseId,
        reviewDigest: digest(f.native.review),
      });
      return f.acceptance ?? { state: "absent" };
    },
    readNativeCriteria: async () => {
      f.counts.native++;
      return f.native;
    },
    readApproval: async (_pin, context) => {
      assert.equal(context.request.operationId, a.assignmentId);
      assert.equal(
        context.request.parametersDigest,
        digest({
          tool: "workflow_crm_task",
          arguments: {
            connectionId: p.connectionId,
            workflowId: a.workflowId,
            assignmentDigest: digest(a),
          },
        }),
      );
      assert(
        context.principalSignature &&
          context.signature &&
          context.decisionEnvelope,
      );
      f.counts.source++;
      f.afterSource();
      return {
        ...f.source,
        reviewExpiresAt: Math.min(
          f.source.reviewExpiresAt,
          context.decisionEnvelope.decision.expiresAt,
        ),
      };
    },
    readConsent: async (_pin, context, approval) => {
      assert.equal(
        context.request.parametersDigest,
        digest(workflowNotePostapprovalParameters(p)),
      );
      assert.notEqual(
        context.request.parametersDigest,
        digest({
          tool: "workflow_crm_task",
          arguments: {
            connectionId: p.connectionId,
            workflowId: a.workflowId,
            assignmentDigest: digest(a),
          },
        }),
      );
      f.counts.consent++;
      const proof = f.changeProof({
        version: 1,
        issuer: "https://crm.bittrees.org",
        audience: "https://mcp.bittrees.org",
        assignmentDigest: digest(a),
        connectionId: p.connectionId,
        issuedAt: now,
        expiresAt: Math.min(
          now + 5000,
          context.decisionEnvelope.decision.expiresAt,
        ),
        kind: "workflow-note-postapproval-consent",
        purpose: "crm-note-delayed-pickup",
        originalRunRevision: p.originalRunRevision,
        originalOperationId: p.originalOperationId,
        runRevision: approval.runRevision,
        queuedAt: approval.queuedAt,
        approvalDigest: workflowNoteApprovalDigest(approval),
        policyVersion: p.policyVersion,
        policyDigest: p.policyDigest,
        credentialId: p.credentialId,
        runtimeBindingDigest: p.runtimeBindingDigest,
        runtimeLeaseId: p.runtimeLeaseId,
        sourceWindowExpiresAt: p.sourceWindowExpiresAt,
        completeTask: false,
        originalRunId: p.originalRunId,
        tenant: p.tenant,
        workspace: p.workspace,
        destination: "crm-task-note-only",
      });
      const result = {
        proof,
        signature: sign(
          null,
          Buffer.from(
            "Bittrees CRM Workflows assignment proof v1\n" + canonical(proof),
          ),
          crm.privateKey,
        ).toString("base64"),
      };
      f.afterConsent();
      if (f.corruptSignature) result.signature = "invalid";
      return result;
    },
    handoffs: {
      read: async (id) => structuredClone(f.journal.get(id) ?? null),
      compareAndSet: async (id, expected, value) => {
        if (!same(f.journal.get(id) ?? null, expected)) return false;
        f.journal.set(id, structuredClone(value));
        f.afterCas();
        return true;
      },
    },
  };
  let adapter = createWorkflowNoteReadback(options);
  const invokeWith = async (target, method, ...args) => {
    const caller = structuredClone(actor);
    delete caller.rolesProof;
    for (let i = 0; i < 4; i++) {
      try {
        return await target[method](caller, a.assignmentId, ...args);
      } catch (error) {
        if (!error.deviceChallenge) throw error;
        f.challengeRoleCounts.push(f.counts.roles);
        const r = error.deviceChallenge.request;
        assert.equal(r.operationId, a.assignmentId);
        const proof = {
          request: r,
          signature: sign(
            null,
            Buffer.from(requestMessage(r)),
            native.privateKey,
          ).toString("base64"),
          attestation: {
            request: { synthetic: true },
            signature: "synthetic-runtime-attestation-only",
          },
        };
        caller.rolesProof = {
          proofs: [...(caller.rolesProof?.proofs ?? []), f.changeDeviceProof(proof, caller.rolesProof?.proofs?.length ?? 0)],
        };
      }
    }
    throw Error("Bounded device challenge limit");
  };
  const invoke = (method, ...args) => invokeWith(adapter, method, ...args);
  return Object.assign(f, {
    options,
    useAdapter: (value) => {
      adapter = value;
    },
    adapter,
    consumer,
    invoke,
    invokeWith,
    now: () => now,
    advance: (ms) => {
      now += ms;
    },
  });
}
const same = (a, b) => canonical(a) === canonical(b);
