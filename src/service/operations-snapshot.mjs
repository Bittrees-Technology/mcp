// One authoritative locked snapshot. Uncertain shapes return the original body
// for the existing validation/JavaScript failure path, never a partial state.
export const OPERATIONS_SNAPSHOT_SQL = `
WITH locked AS MATERIALIZED (
 SELECT body FROM mcp.bittrees_mcp_state WHERE id=1 FOR UPDATE
), checked AS (
 SELECT body, (
  body->'version' = '2'::jsonb AND body->'aiDispatchVersion' = '1'::jsonb
  AND jsonb_typeof(body->'aiConnections') = 'object'
  AND jsonb_typeof(body->'aiDispatchOutbox') = 'object'
  AND CASE WHEN jsonb_typeof(body->'runs') = 'object' THEN NOT EXISTS (
   SELECT 1 FROM jsonb_each(body->'runs') AS r WHERE jsonb_typeof(r.value) <> 'object'
  ) ELSE false END
  AND (body->'operations' IS NULL OR body->'operations' = 'null'::jsonb
       OR jsonb_typeof(body->'operations') = 'object')
  AND (body#>'{operations,worker}' IS NULL OR body#>'{operations,worker}' = 'null'::jsonb
       OR jsonb_typeof(body#>'{operations,worker}') = 'object')
  AND CASE WHEN body#>'{operations,worker,samples}' IS NULL
                 OR body#>'{operations,worker,samples}' = 'null'::jsonb THEN true
           WHEN jsonb_typeof(body#>'{operations,worker,samples}') = 'array' THEN NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(body#>'{operations,worker,samples}') AS s
     WHERE jsonb_typeof(s.value) <> 'object'
   ) ELSE false END
 ) IS TRUE AS projected FROM locked
)
SELECT projected, CASE WHEN projected THEN NULL ELSE body END AS body,
 CASE WHEN projected THEN
  CASE WHEN jsonb_typeof(body#>'{operations,worker}') = 'object' THEN (
   SELECT COALESCE(jsonb_object_agg(w.key,
    CASE WHEN w.key = 'samples' AND jsonb_typeof(w.value) = 'array' THEN (
     SELECT COALESCE(jsonb_agg(CASE WHEN s.value ? 'startedAt'
      THEN jsonb_build_object('startedAt',s.value->'startedAt') ELSE '{}'::jsonb END ORDER BY s.n),'[]'::jsonb)
     FROM jsonb_array_elements(w.value) WITH ORDINALITY AS s(value,n)
    ) ELSE w.value END),'{}'::jsonb)
   FROM jsonb_each(body#>'{operations,worker}') AS w
   WHERE w.key = ANY(ARRAY['state','leaseUntil','lastSuccessAt','lastCronSuccessAt',
    'startedAt','finishedAt','source','lastResult','lastError','samples'])
  ) ELSE NULL END
 ELSE NULL END AS worker,
 CASE WHEN projected THEN (
  SELECT count(*)::float8 FROM jsonb_each(body->'runs') AS r
   WHERE r.value->'status' = '"deferred"'::jsonb
 ) ELSE NULL END AS deferred_occurrences
FROM checked`;
