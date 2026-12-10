# Private Workflow note source readers (not mounted)

This opt-in composition boundary supplies only the committed Workflows and
postapproval CRM readers to a separately reviewed note handoff. No production
entry point imports it. It has no defaults that make requests, no public API
or discovery tool, and no credentials, environment knobs, database schema,
scheduler or deployment changes.

The host must inject a **single current exact private binding** read from its
own tenant-bound registry. A binding ties the original operation and run,
assignment digest, workspace, connection, principal, credential, policy,
runtime lease, owner, caller scope, explicit note-only permission and unchanged
original source deadline. Its revision must advance on any change; revocation
and replacements are checked before and after each source read. Absence or
uncertainty holds and does not fall back to a general task finish.

Provide two separately custodied read-only transports. Each receives only
the exact body and a signed Roles decision envelope for its own purpose:
- Workflow: POST the protected committed readback implemented in independently
  verified staged Workflows source for the original run. No deployed
  availability is asserted here. Use the existing Workflow-only service credential, no query or cookies.
- CRM: call the private refreshed postapproval consent issuer with the existing
  exact dataset bearer. CRM must independently check fresh committed state via
  its own authorized Workflows readback; never use caller-supplied state.

Keep credentials inside the transport closures and validate the mapped server
identity, bounded response, no redirect, finite timeout, status and JSON.
The transport returns only parsed source-specific metadata; it never exposes
arbitrary fetch or caller-supplied URL selection. This module revalidates
signed purpose, exact lease and scope, and absolute deadlines. It does not
grant authority, hold an app credential, open a connection, or claim that
remote revocation can be observed instantaneously.

In the verified staged Workflows handler, SQL bounds returned
`reviewExpiresAt` by the original review, device and owner-authority
deadlines and this read's signed Roles decision. The host checks that
projection against the latter deadline without rewriting it. The source does
not know the host registry's cutoff or original CRM consent window. Local
timeouts and pre/post-read checks enforce those separately; the refreshed
CRM proof must fit their minimum as well as the independent source deadline.
The host never treats the Workflows projection alone as permission to run.

The verifying handoff
still must validate native acceptance, keep the original ID, and independently
check a real source receipt before recording completion.

## Committed Workflows HTTP port

An explicitly configured host can supply `workflowCommittedRead` using
`createCommittedWorkflowNoteTransport`. The factory requires the one original
run, connection, and operation plus a dedicated Workflow-only service bearer.
It uses only the canonical committed readback path, sends the already-verified
Roles envelope in the exact source header, disallows redirects and ambient
credentials, and bounds the response stream (24 KB) and time (at most five
seconds and no longer than the enclosing host's signal). It never retries;
transport errors hold without exposing upstream details. The surrounding host
must still verify authorization, revision, freshness and the full response.

No production entry point imports or enables this transport. It is not a CRM
transport and accepts no CRM bearer, caller URL or permissive fallback. CRM
issuer route ownership, private binding storage, durable handoff and native
acceptance, and current owner/device/source approval are separate requirements.

## Committed CRM consent HTTP port

An explicitly configured host can supply `crmPostapprovalRead` using
`createCommittedCrmNoteConsentTransport`. This client matches the CRM
private ingress contract for
`POST https://crm.bittrees.org/api/private/workflow-note-consent/committed`.
It freezes one reviewed task and original run revision at construction;
the only request purpose is `crm-note-delayed-pickup` and the only
destination scope is `crm-task-note-only`. The client accepts no caller URL,
cookies, generic claim decision, or previous Workflows response. The
request includes a fresh purpose-specific Roles envelope and the dedicated
CRM dataset bearer, which stays inside the transport closure and is never
forwarded to Workflows. Use separately custodied carrier functions.

The CRM port accepts only a matching bounded no-store JSON reply with the
expected envelope shape. The existing private host then independently
verifies the CRM signature, exact policy/approval metadata, freshness, and
deadline. Redirects, deadline loss, malformed responses, and unavailable
CRM consent are held without retry or fallback. This client is not mounted
and does not create credentials or presume the CRM route is configured.

## Latency and recovery boundary

The synthetic source-to-outbox trace instruments offer, publish and the
native broker's subsequent inspect separately. Each currently incurs the
two distinct Roles decisions, one direct Workflows committed read and
one CRM consent call, whose independent Workflows readback and authority
delivery run twice around the source transaction. Publish additionally
requires a positive native journal read. Production timing is not proved.
The synthetic overrun retains the original ticket/deadline and holds
rather than publishing a new handoff or extending the lease.

The native acceptance read must use a private, native-initiated channel,
including original operation, exact handoff/pin/epoch, bounded freshness
and independently authenticated native session identity. A failed
transport is unknown, never positive journal absence. On the Workflows
side an already-committed approval must reconcile by its original receipt;
do not retry the paused source path as if the approval had never happened.
