# Staged Workflow note approval readback

`src/service/workflow-note-readback.mjs` exports an unregistered host-only factory.
It is default-off and no production runtime imports it. It adds no tool, route,
scheduler, polling, task, CRM write, credential, grant or native review setting.

## Host contract and authority

`readPins()` supplies exactly one metadata-only original assignment for the pilot, with
reviewed task/workflow revisions, original operation/run/revision, actor binding,
owner, tenant/workspace, runtime digest/lease/credential, policy version/digest, the original finite CRM `sourceWindowExpiresAt`,
native epoch/model/profile/validator and exact outcome criteria. Maximum review
lifetime is 15 minutes. `completeTask` must be false. Do not seed queue jobs or
configure a new gateway binding after approval as a shortcut.

`readApprovalHint(pin)` reads a locally delivered committed approval hint. Missing
hint holds before native, Roles, consent or source readers run. It is not approval
or authority. No remote polling fallback exists.

`readNativeCriteria(pin)` must be a trusted current native reader, independent of
caller/model input. It returns the existing strict native review plus exact
criteria. Native eligibility is rechecked after source/consent reads.

The existing device-held `RolesConsumer` obtains a fresh signed decision for the
existing typed `workflow_crm_task` read, with the original operation UUID and exact
assignment digest. No approval signature is reused across actions or audiences.
No device key is exported. Binding, permissions, policy, runtime lease and actor
are rechecked across asynchronous boundaries. A private device challenge goes to
the existing native signer, never public discovery.

`readApproval(pin, proofContext)` must implement a source-owned protected read
using the existing native assignment broker and canonical source verifier. The
context contains the current exact request, device/gateway signatures and signed
Roles decision. It is not permission to bypass source authorization. Return only
the documented exact source snapshot: same owner, connection, original IDs and
revisions, active review, fresh read timestamp, one matching queued/running job
and one committed approval event. Completed jobs/runs hold rather than offering
new work. Do not expose snapshots or envelopes through public tools.

`readConsent(pin, consentContext, committedApproval)` is a separate purpose-specific
protected broker read. The adapter obtains a fresh device/gateway/Role decision
for `workflow_crm_postapproval_note_consent` with original run/revision, original
operation, exact assignment digest, destination `crm-task-note-only` and purpose
`crm-note-delayed-pickup`. The generic task-read proof cannot authorize this issuer.
The purpose decision is obtained before the separate generic task-read decision,
so a consent bounded by the earlier decision cannot outlive the independently
read snapshot solely because of millisecond timing. All strict proof/read expiry
checks remain. Both signature challenges complete before source reads; the existing bounded
multi-proof native transport must sign each exact request without key export.

`verifyWorkflowNotePostapprovalConsent` adopts only the exact CRM-signed
`workflow-note-postapproval-consent`, audience `https://mcp.bittrees.org`, purpose
`crm-note-delayed-pickup`, maximum lifetime five seconds and `completeTask:false`.
It reuses the existing CRM key, assignment-proof signature domain and canonical
JSON. It verifies all pin/run/revision/agent/policy/queued/job metadata through the
exact stable approval digest, independently fresh committed readback and original
trusted source-window pin. The returned packet cannot supply or renew that pin.
Paused `workflow-note-consent`, Workflows audience, other purpose, extra fields,
wrong digest and stale/extended proof are denied. Fresh consent cannot extend an
existing handoff's immutable deadline.

The current Workflows private committed readback contract is matched by
`workflowNoteCommittedReadRequest(pin, proofContext)`. It prepares its exact body
and decision header without a token or network call. The private composed test
uses actual Workflows Request handlers/SQL and actual CRM issuer on two isolated
PGlite stores after a natural 30-second delay. Production transport remains
unwired. No route imports this adapter or the staged issuer.

## Finite handoff, not a runnable pending offer

`inspect` returns only held or eligible with an expiry, never assignment IDs.
`offer` persists a metadata-only original-operation row, returning the same opaque
handoff UUID (ticket) after a lost response or adapter restart. Recovery of a
published handoff requires current source/native/consent/Role checks and a trusted
receiver read positively reporting absence of acceptance. Unknown is held.

`publish` marks the row published; it does not consume it before acknowledgement.
Repeated publication is readback of that same ID and exact review, never a new
dispatch. The existing strict native provider wire shape is preserved:
`{state:'ready',validUntil,review}`; ticket identity stays in the offer/private
journal. The original deadline is immutable and at most five seconds, bounded by
pin, native/source review, source freshness, CRM consent and signed Roles. A new
consent or Roles decision cannot renew it.

`readNativeAcceptance(pin, metadata, readbackContext)` is a required trusted private callback. It
must report positive absence, unknown (held), or a durable acceptance receipt
bound to the exact handoff/original operation, native epoch, pin digest and original
deadline, with a durable accepted timestamp and opaque receipt digest. Accepted responses must
also carry the authenticated exact tenant/workspace/principal, credential/runtime
lease/digest and native review digest. The trusted reader must derive this identity
from its native session/journal, never echo caller-supplied metadata. Fresh signed
readback context is passed privately; it is not a new native grant. Missing or
mismatched identity holds. `acknowledge`
reconciles this before marking acknowledged. A lost acknowledgement reply recovers
the same receipt; accepted work never becomes a new runnable offer. Revocation,
expiry, mismatches and unavailable/unknown journals hold. There is no reset API.
Loss of both journals cannot establish safe replay.

`PostgresWorkflowNoteHandoffs` uses an injected existing `pg` Pool and fixed,
bounded per-operation SELECT/INSERT/conditional UPDATE statements. Each write is
an atomic committed compare-and-set; source/native/consent/Roles IO happens outside
SQL locks. It never uses the big state row or introduces polling. The explicit
operator-applied staging DDL is `staging/workflow-note-handoffs.sql`; it is not
imported by runtime/migrations. Production capacity, credentials and privileges
are neither selected nor modified. SQL commit-response loss is unknown until an
original-ID read reconciles it.

## Required native boundary before activation

Reviewed AI source has a note-approval provider with a SQLite transaction
checking the gateway `validUntil` before recording the original reservation
and acceptance receipt. This is native source coverage, not an installed app,
a deployed connection or live authorization.

A reviewed private bridge must connect that receipt reader to the host without
giving the worker source credentials. Keep this adapter unmounted/default-off
until the bridge, source-owned postapproval readback and CRM issuer, current
Roles/runtime enrollment, and durable host journal are independently verified.
Neither a published review nor a synthetic receipt is live execution authority.

## Local verification

Run `node --test test/workflow-note-readback.test.mjs` (Node 22). Synthetic tests
exercise device/gateway/CRM signatures, current signed Roles decisions, changed
source/runtime/policy, note-only scope, expiry, concurrent publication and restart
with a retained journal. Runtime attestation is an explicit synthetic stub, not
real enrollment evidence. A separate private composition exercises the actual
native `AssignmentService.tick()` entry point with held review responses; no
native app, CRM mutation, model or external request is needed.

### Paired device challenges and one-use decisions

Before contacting Roles, the adapter gathers both distinct device signatures:
the exact delayed-pickup consent purpose and the exact committed-read purpose.
While either is missing, it asks the device for only that purpose and consumes
no authority request. Each supplied proof must match the pinned scope, its
own purpose digest, and its own request ID, with a valid local possession
signature. Actual Roles still verifies runtime attestation and consumes each
request ID at admission. If a submitted pair is rejected or the outcome is
uncertain, do not replay used request IDs or create another handoff operation.
