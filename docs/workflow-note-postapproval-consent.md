# MCP verification of an already approved CRM note

This module only handles the signed packet contract. It is not imported by the
running service and registers no tool, HTTP route, model work, queue, database
schema or connector. Importing it grants no access. There is no runtime switch
in this change. A separate host composition must first establish current
Roles authority, a server-custodied CRM signer key and exact original task
consent, and independently authenticate/refetch the committed Workflows state.
An untrusted request body must never become the pin or the committed snapshot.

It compares the CRM signature, purpose, audience and note-only action against
one original task operation, the pinned tenant/workspace/device/policy, and
the digest of one current Workflows approval and queued job. The CRM
proof is valid for at most five seconds and may not extend the earliest
of the original source window, host pin expiry and Workflows review expiry.
A CRM proof issued before the queue commitment is rejected. A failure is a
hold, not permission to fall back to a general CRM finish operation.

Conformance tests use independent synthetic signature and committed-state
fixtures. They do not prove a live connector, a real CRM note, durable replay
handling or Workflow successor execution.
