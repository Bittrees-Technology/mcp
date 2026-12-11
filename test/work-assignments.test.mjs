import test from "node:test";
import assert from "node:assert/strict";
import {
  createHash,
  generateKeyPairSync,
  randomUUID,
  sign,
  verify,
} from "node:crypto";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { configuredWorkAssignments } from "../src/service/work-assignments.mjs";
import {
  parseWorkAssignmentBindings,
  validateWorkAssignmentBindings,
  workAssignmentParameters,
  workBindingDigest,
} from "../src/service/work-assignment-bindings.mjs";
import { RolesConsumer } from "../src/service/roles-consumer.mjs";
import {
  requestMessage,
  decisionMessage,
} from "../src/service/roles-proof.mjs";
import { createMcpHandler } from "../src/service/http.mjs";
import { emptyState } from "../src/service/store.mjs";
const pem = (k, type) => k.export({ format: "pem", type }).toString();
function fixture() {
  let now = Date.now();
  const signer = generateKeyPairSync("ed25519"),
    gateway = generateKeyPairSync("ed25519"),
    roles = generateKeyPairSync("ed25519");
  const c = {
    version: 1,
    id: "pilot",
    actorTokenHash: "a".repeat(64),
    tenant: "test",
    subject: "worker",
    rolesBindingId: "enrolled-worker",
    principal: "agent:" + randomUUID(),
    credentialId: createHash("sha256")
      .update(pem(signer.publicKey, "spki"))
      .digest("hex"),
    delegationId: randomUUID(),
    connectionId: randomUUID(),
    workflowId: "review-work",
    workflowRevision: 1,
    crmOwnerId: randomUUID(),
    crmWorkspaceId: randomUUID(),
    crmProjectId: randomUUID(),
    workSelector: {
      source: "crm",
      requiredRoleResource: "project:crm:role:evidence-reviewer",
      works: [{ workId: randomUUID(), workRevision: 1 }],
    },
    approvedAt: now - 1000,
    expiresAt: now + 60000,
    completionApproval: { approved: false },
  };
  const actor = {
    tokenHash: c.actorTokenHash,
    tenant: c.tenant,
    subject: c.subject,
    audience: "https://mcp.bittrees.org",
    expiresAt: Date.now() + 120000,
    permissions: ["workflow:execute"],
    projectIds: ["crm", "workflow"],
    rolesAuthorityBinding: c.rolesBindingId,
  };
  const input = {
    bindingId: c.id,
    operationId: randomUUID(),
    action: "assign",
    workId: c.workSelector.works[0].workId,
    workRevision: 1,
    workflowId: c.workflowId,
    workflowRevision: 1,
    requiredRoleResource: c.workSelector.requiredRoleResource,
  };
  const binding = {
    id: c.rolesBindingId,
    actorTokenHash: c.actorTokenHash,
    tenant: c.tenant,
    subject: c.subject,
    workspace: c.crmWorkspaceId,
    principal: c.principal,
    credentialId: c.credentialId,
    delegationId: c.delegationId,
    privateKey: pem(signer.privateKey, "pkcs8"),
    permissions: ["workflow:claim", "workflow:complete"].map((action) => ({
      project: "workflow",
      resource: "workflow:" + c.workflowId,
      action,
    })),
  };
  const f = {
    c,
    actor,
    input,
    calls: 0,
    allowed: true,
    after: () => {},
    requests: [],
  };
  const rolesConsumer = new RolesConsumer({
    bindings: [binding],
    gatewayKey: pem(gateway.privateKey, "pkcs8"),
    decisionKey: pem(roles.publicKey, "spki"),
    clock: () => now,
    request: async (_url, options) => {
      f.calls++;
      const body = JSON.parse(options.body),
        message = Buffer.from(requestMessage(body.request));
      assert(
        verify(
          null,
          message,
          signer.publicKey,
          Buffer.from(body.principalSignature, "base64"),
        ),
      );
      assert(
        verify(
          null,
          message,
          gateway.publicKey,
          Buffer.from(body.signature, "base64"),
        ),
      );
      f.requests.push(body.request);
      const decision = {
        version: 1,
        issuer: "https://roles.bittrees.org",
        audience: "https://mcp.bittrees.org",
        request: body.request,
        allowed: f.allowed,
        checkedAt: now,
        expiresAt: now + 5000,
        requiresSourceAuthorization: true,
      };
      f.after();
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
  const env = {
      MCP_WORK_ASSIGNMENTS_ENABLED: "true",
      MCP_WORK_ASSIGNMENTS_JSON: JSON.stringify([c]),
    },
    assembly = configuredWorkAssignments({
      env,
      rolesConsumer,
      clock: () => now,
    });
  return Object.assign(f, {
    env,
    rolesConsumer,
    assembly,
    save: () => {
      env.MCP_WORK_ASSIGNMENTS_JSON = JSON.stringify([c]);
    },
    now: () => now,
    advance: (ms) => {
      now += ms;
    },
  });
}
test("disabled, missing and legacy-only configuration never falls back or calls authority", async () => {
  const f = fixture();
  f.env.MCP_WORK_ASSIGNMENTS_ENABLED = "false";
  Object.defineProperty(f.env, "MCP_WORK_ASSIGNMENTS_JSON", {
    get() {
      throw Error("disabled JSON must not be inspected");
    },
  });
  assert.deepEqual(f.assembly.health(), {
    state: "disabled",
    configuredBindings: 0,
    liveExecution: "not-verified",
  });
  await assert.rejects(f.assembly.prepare(f.actor, f.input));
  assert.equal(f.calls, 0);
  const legacy = configuredWorkAssignments({
    env: {
      MCP_WORK_ASSIGNMENTS_ENABLED: "true",
      MCP_CRM_ASSIGNMENTS_ENABLED: "true",
      MCP_CRM_ASSIGNMENTS_JSON: JSON.stringify([f.c]),
    },
    rolesConsumer: f.rolesConsumer,
  });
  await assert.rejects(legacy.prepare(f.actor, f.input));
  assert.equal(f.calls, 0);
});
test("exact binding prepares only, pins every parameter and never claims live execution", async () => {
  const f = fixture(),
    result = await f.assembly.prepare(f.actor, f.input),
    expected = workAssignmentParameters(f.c, f.input);
  assert.equal(result.state, "prepared");
  assert.equal(result.liveExecution, "not-verified");
  assert.equal(result.parametersDigest, workBindingDigest(expected));
  assert.equal(f.requests[0].parametersDigest, workBindingDigest(expected));
  assert.equal(f.requests[0].operationId, f.input.operationId);
  assert.equal(f.requests[0].delegationId, f.c.delegationId);
  assert.equal(f.requests[0].resource, "workflow:" + f.c.workflowId);
  assert.equal(f.requests[0].principal, f.c.principal);
  assert.equal(f.calls, 1);
  assert.deepEqual(f.assembly.health(), {
    state: "enabled",
    configuredBindings: 1,
    liveExecution: "not-verified",
  });
});
test("wrong actor, tenant, exact role resource, work revision or workflow fails before authority", async () => {
  for (const change of [
    (f) => (f.actor.tenant = "other"),
    (f) => (f.actor.subject = "other"),
    (f) => (f.actor.tokenHash = "b".repeat(64)),
    (f) => (f.actor.projectIds = ["workflow"]),
    (f) => (f.input.requiredRoleResource = "project:crm:role:admin"),
    (f) => (f.input.workflowId = "other"),
    (f) => (f.input.workflowRevision = 2),
    (f) => (f.input.workRevision = 2),
    (f) => (f.input.workId = randomUUID()),
    (f) => (f.input.url = "https://wrong.invalid"),
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(f.assembly.prepare(f.actor, f.input));
    assert.equal(f.calls, 0);
  }
});
test("expired binding, changed principal and revoked or changed delegation deny without legacy fallback", async () => {
  for (const change of [
    (f) => {
      f.c.expiresAt = f.now() - 1;
      f.save();
    },
    (f) => (f.rolesConsumer.bindings[0].principal = "agent:" + randomUUID()),
    (f) => (f.rolesConsumer.bindings[0].delegationId = randomUUID()),
    (f) => (f.rolesConsumer.bindings = []),
    (f) => {
      f.c.workSelector.requiredRoleResource = "project:crm:role:*";
      f.save();
    },
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(f.assembly.prepare(f.actor, f.input));
    assert.equal(f.calls, 0);
  }
  const revoked = fixture();
  revoked.allowed = false;
  await assert.rejects(revoked.assembly.prepare(revoked.actor, revoked.input));
  assert.equal(revoked.calls, 1);
});
test("authority or binding changes and expiry during Roles decision cannot prepare", async () => {
  for (const change of [
    (f) => f.advance(60001),
    (f) => {
      f.c.workflowRevision = 2;
      f.save();
    },
    (f) => {
      f.rolesConsumer.bindings[0].delegationId = randomUUID();
    },
  ]) {
    const f = fixture();
    f.after = () => change(f);
    await assert.rejects(f.assembly.prepare(f.actor, f.input));
  }
});
test("completion preparation needs its own finite approval, and still cannot mark a work item done", async () => {
  const f = fixture();
  f.input.action = "complete";
  await assert.rejects(f.assembly.prepare(f.actor, f.input));
  assert.equal(f.calls, 0);
  f.c.completionApproval = {
    approved: true,
    approvalRef: "review-1",
    approvedAt: f.now(),
    expiresAt: f.c.expiresAt,
  };
  f.save();
  assert.equal((await f.assembly.prepare(f.actor, f.input)).state, "prepared");
  assert.equal(f.requests[0].action, "workflow:complete");
  assert.equal(f.assembly.health().liveExecution, "not-verified");
  f.c.completionApproval.expiresAt = f.c.expiresAt + 1;
  f.save();
  await assert.rejects(f.assembly.prepare(f.actor, f.input));
});
test("schema and parser reject unknown/secret fields, infinite/absent expiry, broad selectors and ambiguity", () => {
  const f = fixture();
  for (const change of [
    (c) => (c.sourceToken = "not-allowed"),
    (c) => (c.delegationId = "invalid"),
    (c) => (c.expiresAt = Infinity),
    (c) => delete c.completionApproval,
    (c) => (c.workSelector.works = []),
    (c) => (c.workSelector.requiredRoleResource = "project:crm:role:"),
    (c) => c.workSelector.works.push(c.workSelector.works[0]),
    (c) => (c.workSelector.all = true),
    (c) => (c.liveExecution = "verified"),
  ]) {
    const c = structuredClone(f.c);
    change(c);
    assert.throws(() => validateWorkAssignmentBindings([c]));
  }
  assert.throws(() => validateWorkAssignmentBindings([f.c, f.c]));
  assert.throws(() => parseWorkAssignmentBindings("not json"));
  assert.throws(() => parseWorkAssignmentBindings("x".repeat(262145)));
});
test("GET /health projects safe local configuration and mounts no work execution route", async () => {
  const f = fixture(),
    state = emptyState();
  const handler = createMcpHandler({
    engine: { store: { transaction: async (fn) => fn(state) } },
    workAssignments: f.assembly,
  });
  const invoke = async (path) => {
    let code, body;
    await handler(
      { url: path, method: "GET", headers: {} },
      {
        writeHead(c) {
          code = c;
        },
        end(v) {
          body = v;
        },
      },
    );
    return { code, body: JSON.parse(body) };
  };
  const result = await invoke("/health");
  assert.equal(result.code, 200);
  assert.deepEqual(result.body.workAssignments, {
    state: "enabled",
    configuredBindings: 1,
    liveExecution: "not-verified",
  });
  assert(!JSON.stringify(result.body).includes(f.c.principal));
  assert.equal(f.calls, 0);
  assert.equal((await invoke("/v1/work-assignments")).code, 404);
  f.env.MCP_WORK_ASSIGNMENTS_ENABLED = "false";
  assert.equal(
    (await invoke("/health")).body.workAssignments.state,
    "disabled",
  );
});
test("offline CLI validates the actual file entry point, makes no connections and never prints bindings", async () => {
  const f = fixture(),
    path = join(tmpdir(), "mcp-work-binding-" + process.pid + ".json"),
    preload = path + ".mjs";
  await writeFile(path, JSON.stringify([f.c]), { mode: 0o600 });
  await writeFile(
    preload,
    "import net from 'node:net'; import tls from 'node:tls'; net.Socket.prototype.connect=()=>{throw Error('network forbidden')}; tls.connect=()=>{throw Error('network forbidden')}; globalThis.fetch=()=>{throw Error('network forbidden')};",
    { mode: 0o600 },
  );
  try {
    const cmd = [
      "--import",
      preload,
      "scripts/verify-work-assignments.mjs",
      path,
    ];
    const result = spawnSync(process.execPath, cmd, {
      encoding: "utf8",
      env: { PATH: process.env.PATH },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      valid: true,
      configuredBindings: 1,
      createsGrant: false,
      networkConnections: 0,
      liveExecution: "not-verified",
    });
    assert(!result.stdout.includes(f.c.principal));
    await writeFile(
      path,
      JSON.stringify([{ ...f.c, privateKey: "do-not-print-fixture-secret" }]),
    );
    const invalid = spawnSync(process.execPath, cmd, {
      encoding: "utf8",
      env: { PATH: process.env.PATH },
    });
    assert.equal(invalid.status, 1);
    assert(!invalid.stderr.includes("do-not-print-fixture-secret"));
  } finally {
    await unlink(path);
    await unlink(preload);
  }
});
