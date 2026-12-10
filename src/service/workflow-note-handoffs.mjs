// Unmounted staging journal. Uses the existing pg Pool capability and narrow
// per-operation JSONB rows, never the whole MCP state or a background poll.
// Schema is provisioned explicitly by staging owner, never runtime startup.
import { canonical } from "./roles-proof.mjs";
const uuid = (v) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
    v,
  );
function payload(v) {
  const s = canonical(v);
  if (Buffer.byteLength(s) > 4096) throw Error("Handoff metadata too large");
  return s;
}
const hex = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const int = (v) => Number.isSafeInteger(v) && v > 0;
function record(v) {
  if (
    !v ||
    Object.keys(v).sort().join(",") !==
      [
        "version",
        "state",
        "handoffId",
        "pinDigest",
        "nativeEpoch",
        "expiresAt",
        "createdAt",
        "publishedAt",
        "receipt",
      ]
        .sort()
        .join(",") ||
    v.version !== 2 ||
    !uuid(v.handoffId) ||
    !uuid(v.nativeEpoch) ||
    !hex(v.pinDigest) ||
    !int(v.createdAt) ||
    !int(v.expiresAt) ||
    v.expiresAt <= v.createdAt ||
    v.expiresAt - v.createdAt > 5000 ||
    !["offered", "published", "acknowledged", "expired"].includes(v.state)
  )
    throw Error("Invalid handoff metadata");
  if (v.state === "offered" && (v.publishedAt !== null || v.receipt !== null))
    throw Error("Invalid offer");
  if (
    ["published", "acknowledged"].includes(v.state) &&
    (!int(v.publishedAt) ||
      v.publishedAt < v.createdAt ||
      v.publishedAt >= v.expiresAt)
  )
    throw Error("Invalid publication");
  if (v.state === "published" && v.receipt !== null)
    throw Error("Invalid publication receipt");
  if (
    v.state === "acknowledged" &&
    (!v.receipt ||
      Object.keys(v.receipt).sort().join(",") !== "acceptedAt,digest" ||
      !hex(v.receipt.digest) ||
      !int(v.receipt.acceptedAt) ||
      v.receipt.acceptedAt < v.publishedAt ||
      v.receipt.acceptedAt >= v.expiresAt)
  )
    throw Error("Invalid acknowledgement");
  return v;
}
function transition(expected, next) {
  record(next);
  if (expected === null) {
    if (next.state !== "offered") throw Error("Offer required");
    return;
  }
  record(expected);
  const immutable = [
    "version",
    "handoffId",
    "pinDigest",
    "nativeEpoch",
    "createdAt",
    "expiresAt",
  ];
  if (immutable.some((k) => next[k] !== expected[k]))
    throw Error("Immutable handoff changed");
  const allowed = {
    offered: ["published", "expired"],
    published: ["acknowledged", "expired"],
    acknowledged: [],
    expired: [],
  };
  if (!allowed[expected.state].includes(next.state))
    throw Error("Invalid transition");
  if (next.state !== "published" && next.publishedAt !== expected.publishedAt)
    throw Error("Publication changed");
  if (
    next.state === "expired" &&
    canonical(next.receipt) !== canonical(expected.receipt)
  )
    throw Error("Receipt changed");
}
export class PostgresWorkflowNoteHandoffs {
  constructor(pool) {
    if (typeof pool?.query !== "function")
      throw Error("Existing pool required");
    this.pool = pool;
  }
  async read(id) {
    if (!uuid(id)) throw Error("Original operation UUID required");
    const { rows } = await this.pool.query(
      "SELECT record FROM mcp.workflow_note_handoffs WHERE operation_id=$1::uuid",
      [id],
    );
    return rows[0] ? record(rows[0].record) : null;
  }
  async compareAndSet(id, expected, next) {
    if (!uuid(id)) throw Error("Original operation UUID required");
    transition(expected, next);
    const body = payload(next);
    // Each statement commits atomically. No callback or source IO can run while
    // holding its row lock. A lost SQL reply is UNKNOWN: callers read/reconcile
    // the exact ID before retrying; never generate a replacement dispatch.
    const result =
      expected === null
        ? await this.pool.query(
            "INSERT INTO mcp.workflow_note_handoffs(operation_id,record) VALUES($1::uuid,$2::jsonb) ON CONFLICT(operation_id) DO NOTHING RETURNING operation_id",
            [id, body],
          )
        : await this.pool.query(
            "UPDATE mcp.workflow_note_handoffs SET record=$3::jsonb WHERE operation_id=$1::uuid AND record=$2::jsonb RETURNING operation_id",
            [id, payload(expected), body],
          );
    return result.rowCount === 1;
  }
}
