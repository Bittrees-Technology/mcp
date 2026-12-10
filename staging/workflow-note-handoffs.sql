-- Staging-only, operator-applied. No production migration/startup import.
CREATE SCHEMA IF NOT EXISTS mcp;
CREATE TABLE mcp.workflow_note_handoffs (
 operation_id uuid PRIMARY KEY,
 record jsonb NOT NULL CHECK (
  jsonb_typeof(record)='object' AND octet_length(record::text)<=4096
  AND record->>'version'='2'
  AND record->>'state' IN ('offered','published','acknowledged','expired')
 )
);
-- Apply only to an approved private durable store with synchronous_commit=on.
-- No credentials, source payloads, native jobs or CRM records belong here.
