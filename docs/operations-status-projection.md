# Dedicated public-status projection

Status previously transferred the entire global state JSON to the application,
including retained audit/run/outbox history. `PostgresStore.readOperationsSnapshot`
now reads the public worker fields and deferred-run count in one locked snapshot.
`Operations.snapshot` renders the same JSON inside that transaction. It never
passes a partial state to the generic mutable transaction API. File/custom stores
retain the original transaction path.

The dedicated query preserves the existing row lock, writer-version setting,
lock timeout, missing-row error and rollback behavior. For normal version-2
containers it projects only worker fields consumed by public status, strips
unused worker/sample fields and counts deferred occurrences server-side. Existing
public job-outcome/error values are preserved rather than silently sanitized.

Uncertain/legacy/malformed shapes return the full original body from the same
query. The original format validator and JavaScript rendering then determine
success/failure. Fallback does not issue a second read or hide source corruption.
The source row is not updated; malformed data is not repaired by observation.

Manual observations cannot advance scheduled success. The exact fifteen-minute
staleness boundary, twelve-sample processing and public response schema remain
unchanged. No scheduler tick, policy, consumer configuration, credential,
retention, migration or public endpoint changes are included.

The query still reads/locks/processes JSON in PostgreSQL. It does not reduce
request frequency, database wakeups, compute billing or prove provider savings.
Fallback keeps the full-body transfer and adds scalar result metadata. Actual
production binding, traffic and eligibility are separate release evidence.

`operations-projection.test.mjs` verifies the dedicated method/fallback contract.
`operations-projection-postgres.test.mjs` is an explicit opt-in synthetic local
test. It requires the exact fixture Unix socket/port/database, rejects TCP-enabled
fixtures, and must never be pointed at shared state. It exercises populated and
malformed history, source preservation, legacy behavior, boundary/failure parity,
one-read counts and concurrent writer/read ordering. Its permissive synthetic
table intentionally permits malformed inputs; it is not an authorization or
production-migration rehearsal. Normal required checks remain required.
