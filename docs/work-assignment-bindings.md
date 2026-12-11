# Work assignment binding — Phase 1.3

This server-only preparation assembly implements the work-item v1 gateway binding.
It does not register a tool or route, dispatch a Workflow, create an actor/grant,
read a source, mark work done or fall back to legacy CRM task sync.

`MCP_WORK_ASSIGNMENTS_ENABLED` must equal the string `true`. Bindings come only
from `MCP_WORK_ASSIGNMENTS_JSON` (a strict array, at most 60). Missing configuration
has zero bindings and denies preparation. Disabled configuration is not inspected.
Malformed, expired or ambiguous configuration fails closed. No production binding
or environment change is included.

## Exact binding schema

```json
{
  "version": 1,
  "id": "reviewed-pilot",
  "actorTokenHash": "64 lowercase hex characters",
  "tenant": "reviewed-tenant",
  "subject": "reviewed-worker",
  "rolesBindingId": "existing-enrolled-binding",
  "principal": "agent:<uuid>",
  "credentialId": "Roles credential ID, 64 lowercase hex characters",
  "delegationId": "uuid or explicit null",
  "connectionId": "uuid",
  "workflowId": "reviewed-workflow",
  "workflowRevision": 1,
  "crmOwnerId": "uuid",
  "crmWorkspaceId": "uuid",
  "crmProjectId": "uuid",
  "workSelector": {
    "source": "crm",
    "requiredRoleResource": "project:crm:role:evidence-reviewer",
    "works": [{ "workId": "uuid", "workRevision": 1 }]
  },
  "approvedAt": 1796990000000,
  "expiresAt": 1796990600000,
  "completionApproval": { "approved": false }
}
```

The example is descriptive, not an enrollable production binding. Timestamps are
positive finite integer milliseconds: approval must already exist and expiry must
be later than now and approval. A selector contains 1–60 distinct exact work IDs
and revisions, no wildcard/all selector or model-provided criteria. Source work
revision pins the source's Workflow, risk and acceptance requirements. Labels or
task text cannot change authority. Unknown fields, keys/tokens/URLs and duplicate
binding IDs or ambiguous actor/connection/Workflow/project mappings are rejected.
Roles credential IDs follow the existing Roles enrollment convention, not the
work-event DER-key ID convention. No signing key belongs in this JSON.

Completion preparation requires a separate reviewed pin:

```json
{
  "approved": true,
  "approvalRef": "review-reference",
  "approvedAt": 1796990000000,
  "expiresAt": 1796990300000
}
```

Its window must be current and wholly inside the binding window. This pin applies
to the binding's exact reviewed selector; it is not a grant or a validation proof.
Completion preparation still needs its own fresh Roles decision. CRM can mark
`done` only after independently verifying the signed Workflow completion AND the
accepted independent validation required by work-item v1. This assembly cannot
assert either or change work status.

## Assembly and parameter binding

`configuredWorkAssignments({env,rolesConsumer,clock})` returns `health()` and
`prepare(actor,input)`. Input has exactly `bindingId,operationId,action,workId,
workRevision,workflowId,workflowRevision,requiredRoleResource`; action is `assign`
or `complete`. It must match all reviewed binding fields. The original operation
ID is carried unchanged; no dispatch ID or durable execution is created.

The existing enrolled Roles binding must match actor hash/tenant/subject,
principal, credential, delegation and workspace. Its exact Workflow permission
must exist. Existing `RolesConsumer` obtains and verifies a fresh current decision
for `workflow:claim` or separately `workflow:complete`, resource
`workflow:<workflowId>`. It binds the canonical parameter digest to connection,
Workflow/revision, CRM owner/workspace/project, exact work/revision/role resource,
reviewed-selector digest, completion-review digest and original operation ID.
Bindings and authority identity are checked again after the decision. Missing
native proof/key/enrollment or denied/revoked delegation fails closed; no new
signer or authentication fallback is added.

The internal parameter tool names are `workflow_work_assignment_prepare` and
`workflow_work_completion_prepare`; neither is registered as a public MCP tool.
Roles may deny these purpose-specific parameters until the matching reviewed
source integration is supported. A successful response is `prepared`, never
executed/completed; health remains `not-verified`.

## Offline validation and health

```sh
node scripts/verify-work-assignments.mjs /private/path/bindings.json
```

The CLI reads a regular file up to 256 KiB and validates the strict schema, scope
and current expiry. It opens no connection, reads no credential store and creates
no grant. It prints only counts/outcome, never binding identities or contents.
It cannot establish current Roles or source authority offline.

`GET /health` (and matching HEAD behavior) adds a content-free projection:

```json
{
  "workAssignments": {
    "state": "disabled",
    "configuredBindings": 0,
    "liveExecution": "not-verified"
  }
}
```

The flag controls exact `enabled`/`disabled` state; only valid current bindings are
counted. No source receipt exists in Phase 1.3, so authorization/configuration can
never turn `liveExecution` green. Health adds no network/store read beyond the
existing health route. Existing storage/degraded behavior is preserved. No live
health claim is made from a fixture.

The upstream Workflow signed work intake must be merged/adopted for future source
execution. This preparation-only binding is safe while that integration remains
unavailable; it must not be bypassed with the legacy assignment pipeline. There
is no work route to enable in this change. Production source receipt verification
and execution adoption remain separate work and explicit authority gates.
