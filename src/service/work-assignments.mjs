import { authorize } from "./engine.mjs";
import {
  parseWorkAssignmentBindings,
  workAssignmentParameters,
  workBindingDigest,
} from "./work-assignment-bindings.mjs";
const denied = () =>
  Object.assign(Error("Exact current work assignment authority required"), {
    statusCode: 403,
  });
// Host-only preparation assembly. No route, source transport, actor/grant creation,
// legacy CRM fallback, scheduling or final work-status mutation is provided.
export function configuredWorkAssignments({
  env = process.env,
  rolesConsumer,
  clock = Date.now,
} = {}) {
  const enabled = () => env.MCP_WORK_ASSIGNMENTS_ENABLED === "true";
  const bindings = () =>
    enabled()
      ? parseWorkAssignmentBindings(env.MCP_WORK_ASSIGNMENTS_JSON ?? "[]", {
          now: clock(),
        })
      : [];
  const health = () => {
    let rows = [];
    try {
      rows = bindings();
    } catch {}
    return {
      state: enabled() ? "enabled" : "disabled",
      configuredBindings: rows.length,
      liveExecution: "not-verified",
    };
  };
  const resolve = (actor, input) => {
    if (!enabled()) throw denied();
    authorize(actor, "workflow:execute");
    if (!["crm", "workflow"].every((id) => actor.projectIds?.includes(id)))
      throw denied();
    const rows = bindings().filter((c) => c.id === input?.bindingId);
    if (rows.length !== 1) throw denied();
    const c = rows[0];
    if (
      c.actorTokenHash !== actor.tokenHash ||
      c.tenant !== actor.tenant ||
      c.subject !== actor.subject ||
      c.rolesBindingId !== actor.rolesAuthorityBinding
    )
      throw denied();
    const found =
        rolesConsumer?.bindings?.filter((b) => b.id === c.rolesBindingId) ?? [],
      b = found[0];
    if (
      found.length !== 1 ||
      b.actorTokenHash !== c.actorTokenHash ||
      b.tenant !== c.tenant ||
      b.subject !== c.subject ||
      b.principal !== c.principal ||
      b.credentialId !== c.credentialId ||
      (b.delegationId ?? null) !== c.delegationId ||
      b.workspace !== c.crmWorkspaceId ||
      !b.permissions?.some(
        (p) =>
          p.project === "workflow" &&
          p.resource === "workflow:" + c.workflowId &&
          p.action ===
            (input.action === "complete"
              ? "workflow:complete"
              : "workflow:claim"),
      )
    )
      throw denied();
    const parameters = workAssignmentParameters(c, input);
    return { c, b, parameters };
  };
  return Object.freeze({
    health,
    prepare: async (actor, input) => {
      actor = structuredClone(actor);
      input = structuredClone(input);
      try {
        const first = resolve(actor, input),
          pin = workBindingDigest({ c: first.c, b: first.b });
        const current = () => {
          const r = resolve(actor, input);
          if (
            workBindingDigest({ c: r.c, b: r.b }) !== pin ||
            workBindingDigest(r.parameters) !==
              workBindingDigest(first.parameters)
          )
            throw denied();
        };
        return await rolesConsumer.execute(
          actor,
          first.c.rolesBindingId,
          {
            project: "workflow",
            resource: "workflow:" + first.c.workflowId,
            action:
              input.action === "complete"
                ? "workflow:complete"
                : "workflow:claim",
            operationId: input.operationId,
            stage: "execute",
          },
          first.parameters,
          async () => {
            current();
            return {
              state: "prepared",
              operationId: input.operationId,
              parametersDigest: workBindingDigest(first.parameters),
              liveExecution: "not-verified",
            };
          },
        );
      } catch {
        throw denied();
      }
    },
  });
}
