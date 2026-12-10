import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { canonical } from "../src/service/roles-proof.mjs";
const identity = (f) => ({
  tenant: f.p.tenant,
  workspace: f.p.workspace,
  principal: f.a.principal,
  credentialId: f.p.credentialId,
  runtimeBindingDigest: f.p.runtimeBindingDigest,
  runtimeLeaseId: f.p.runtimeLeaseId,
  reviewDigest: createHash("sha256")
    .update(canonical(f.native.review))
    .digest("hex"),
});
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { PostgresWorkflowNoteHandoffs } from "../src/service/workflow-note-handoffs.mjs";
import { createWorkflowNoteReadback } from "../src/service/workflow-note-readback.mjs";
import { noteReadbackFixture } from "./fixtures/workflow-note-readback.mjs";
function receipt(f, ready) {
  const r = f.journal.get(f.a.assignmentId);
  return {
    state: "accepted",
    identity: identity(f),
    receipt: {
      version: 1,
      handoffId: r.handoffId,
      originalOperationId: f.a.assignmentId,
      nativeEpoch: r.nativeEpoch,
      pinDigest: r.pinDigest,
      validUntil: r.expiresAt,
      acceptedAt: f.now(),
      receiptDigest: "f".repeat(64),
    },
  };
}
test("lost offer/publication/ack replies reconcile one original handoff; unknown and revoke hold", async () => {
  const f = noteReadbackFixture();
  const lostOffer = await f.invoke("offer");
  assert.deepEqual(await f.invoke("offer"), lostOffer);
  const published = await f.invoke("publish", lostOffer.handoff.ticket);
  assert.equal(published.state, "ready");
  assert.deepEqual(
    await f.invoke("publish", lostOffer.handoff.ticket),
    published,
  );
  f.acceptance = { state: "unknown" };
  assert.deepEqual(await f.invoke("publish", lostOffer.handoff.ticket), {
    state: "held",
  });
  f.acceptance = receipt(f, published);
  f.afterCas = () => {
    if (f.journal.get(f.a.assignmentId).state === "acknowledged")
      throw Error("Synthetic ack commit reply lost");
  };
  assert.deepEqual(await f.invoke("acknowledge", lostOffer.handoff.ticket), {
    state: "held",
  });
  f.afterCas = () => {};
  const ack = await f.invoke("acknowledge", lostOffer.handoff.ticket);
  assert.equal(ack.state, "acknowledged");
  assert.deepEqual(
    await f.invoke("acknowledge", lostOffer.handoff.ticket),
    ack,
  );
  assert.deepEqual(await f.invoke("publish", lostOffer.handoff.ticket), ack);
  f.allow = false;
  assert.deepEqual(await f.invoke("publish", lostOffer.handoff.ticket), {
    state: "held",
  });
});
test("native acknowledgement mismatch or delay never marks accepted or extends original deadline", async () => {
  for (const field of [
    "handoffId",
    "originalOperationId",
    "nativeEpoch",
    "pinDigest",
    "validUntil",
    "acceptedAt",
    "receiptDigest",
  ]) {
    const f = noteReadbackFixture(),
      o = await f.invoke("offer"),
      r = await f.invoke("publish", o.handoff.ticket);
    f.acceptance = receipt(f, r);
    f.acceptance.receipt[field] =
      field === "acceptedAt"
        ? f.now() + 1
        : field === "validUntil"
          ? r.validUntil + 1
          : "wrong";
    assert.deepEqual(await f.invoke("acknowledge", o.handoff.ticket), {
      state: "held",
    });
    assert.equal(f.journal.get(f.a.assignmentId).state, "published");
  }
  const f = noteReadbackFixture(),
    o = await f.invoke("offer"),
    r = await f.invoke("publish", o.handoff.ticket);
  f.acceptance = receipt(f, r);
  f.advance(5000);
  assert.deepEqual(await f.invoke("acknowledge", o.handoff.ticket), {
    state: "held",
  });
  assert.deepEqual(await f.invoke("publish", o.handoff.ticket), {
    state: "held",
  });
});
test("journal queries are fixed per-operation atomic statements, bounded and callback-free", async () => {
  const queries = [],
    journal = new PostgresWorkflowNoteHandoffs({
      query: async (sql, args) => {
        queries.push({ sql, args });
        return { rows: [], rowCount: 1 };
      },
    }),
    id = randomUUID();
  const f = noteReadbackFixture(),
    o = await f.invoke("offer"),
    r = f.journal.get(f.a.assignmentId);
  await journal.read(id);
  await journal.compareAndSet(id, null, r);
  await journal.compareAndSet(id, r, {
    ...r,
    state: "published",
    publishedAt: f.now(),
  });
  assert.equal(queries.length, 3);
  for (const q of queries) {
    assert(!/bittrees_mcp_state|FOR UPDATE|BEGIN|SELECT \*/.test(q.sql));
    assert.equal(q.args[0], id);
  }
  await assert.rejects(
    journal.compareAndSet(id, null, { big: "x".repeat(4097) }),
  );
  await assert.rejects(
    journal.compareAndSet(id, r, {
      ...r,
      state: "published",
      publishedAt: f.now(),
      handoffId: randomUUID(),
    }),
  );
  assert.equal(queries.length, 3);
});
const enabled = process.env.MCP_NOTE_ISOLATED_POSTGRES === "1";
test(
  "isolated PostgreSQL preserves lost-response publication across connections and two workers",
  { skip: !enabled },
  async (t) => {
    const socket = process.env.MCP_NOTE_PG_SOCKET;
    assert.match(socket ?? "", /^\/tmp\/mcp-note-[a-zA-Z0-9_-]+$/);
    const { Pool } = await import("pg");
    const config = {
      host: socket,
      port: 55491,
      database: process.env.MCP_NOTE_PG_DATABASE ?? "postgres",
      user: process.env.USER,
      max: 2,
    };
    let pool = new Pool(config);
    t.after(async () => {
      await pool.end().catch(() => {});
    });
    const ddl = await readFile(
      new URL("../staging/workflow-note-handoffs.sql", import.meta.url),
      "utf8",
    );
    await pool.query(ddl);
    const durability = await pool.query("SHOW synchronous_commit");
    assert.equal(durability.rows[0].synchronous_commit, "on");
    const f = noteReadbackFixture();
    let queryCount = 0;
    const measured = {
      query: async (sql, args) => {
        queryCount++;
        return pool.query(sql, args);
      },
    };
    const journal = new PostgresWorkflowNoteHandoffs(measured);
    f.options.handoffs = journal;
    // Fixture adapter must be reconstructed after changing private host capabilities.
    f.useAdapter(createWorkflowNoteReadback(f.options));
    let lost = false;
    const atomic = journal.compareAndSet.bind(journal);
    journal.compareAndSet = async (...args) => {
      const done = await atomic(...args);
      if (done && args[2].state === "published" && !lost) {
        lost = true;
        throw Error("Synthetic SQL commit reply lost");
      }
      return done;
    };
    const o = await f.invoke("offer");
    assert.equal(o.state, "pending");
    assert.deepEqual(await f.invoke("publish", o.handoff.ticket), {
      state: "held",
    });
    const stored = await journal.read(f.a.assignmentId);
    assert.equal(stored.state, "published");
    await pool.end();
    const data = process.env.MCP_NOTE_PG_DATA;
    assert(data?.endsWith("/pgdata"));
    assert.equal(
      await readFile(
        new URL("../staging-only", "file://" + data + "/"),
        "utf8",
      ),
      "MCP disposable synthetic journal only\n",
    );
    const conf = await readFile(data + "/postgresql.auto.conf", "utf8");
    assert(conf.includes("listen_addresses = ''"));
    assert(conf.includes("unix_socket_directories = '" + socket + "'"));
    const pg = "/opt/homebrew/opt/postgresql@16/bin/pg_ctl";
    execFileSync(pg, ["-D", data, "-m", "immediate", "-w", "stop"], {
      stdio: "pipe",
      env: { ...process.env, LC_ALL: "C", LANG: "C" },
    });
    execFileSync(
      pg,
      ["-D", data, "-w", "start", "-l", data + "/../restart.log"],
      { stdio: "pipe", env: { ...process.env, LC_ALL: "C", LANG: "C" } },
    );
    pool = new Pool(config);
    f.useAdapter(createWorkflowNoteReadback(f.options));
    const renewedOffer = await f.invoke("offer");
    assert.equal(renewedOffer.handoff.ticket, o.handoff.ticket);
    const recovered = await f.invoke("publish", renewedOffer.handoff.ticket);
    assert.equal(
      (await journal.read(f.a.assignmentId)).handoffId,
      o.handoff.ticket,
    );
    assert.equal(recovered.state, "ready");
    const workerA = createWorkflowNoteReadback(f.options),
      workerB = createWorkflowNoteReadback(f.options);
    const two = await Promise.all([
      f.invokeWith(workerA, "publish", o.handoff.ticket),
      f.invokeWith(workerB, "publish", o.handoff.ticket),
    ]);
    assert(two.every((r) => r.state === "ready"));
    const row = await journal.read(f.a.assignmentId);
    f.acceptance = {
      state: "accepted",
      identity: identity(f),
      receipt: {
        version: 1,
        handoffId: row.handoffId,
        originalOperationId: f.a.assignmentId,
        nativeEpoch: row.nativeEpoch,
        pinDigest: row.pinDigest,
        validUntil: row.expiresAt,
        acceptedAt: f.now(),
        receiptDigest: "f".repeat(64),
      },
    };
    const acknowledgements = await Promise.all([
      f.invoke("acknowledge", row.handoffId),
      f.invoke("acknowledge", row.handoffId),
    ]);
    assert(acknowledgements.every((r) => r.state === "acknowledged"));
    assert.equal(
      (await journal.read(f.a.assignmentId)).receipt.digest,
      "f".repeat(64),
    );
    const totals = await pool.query(
      "SELECT count(*)::int AS n FROM mcp.workflow_note_handoffs",
    );
    assert.equal(totals.rows[0].n, 1);
    f.advance(5000);
    const before = queryCount;
    assert.deepEqual(await f.invoke("publish", row.handoffId), {
      state: "held",
    });
    assert(queryCount - before <= 2);
    console.log(
      JSON.stringify({
        isolatedPostgres: true,
        distinctHandoffRows: 1,
        lostCommitReplyRecovered: true,
        postgresCrashRestart: true,
        twoWorkers: true,
        queryCount,
        wholeStateReads: 0,
      }),
    );
    await pool.end();
  },
);

test("native accepted receipt is recognized only for the authenticated exact identity and review context", async () => {
  for (const field of [
    "tenant",
    "workspace",
    "principal",
    "credentialId",
    "runtimeBindingDigest",
    "runtimeLeaseId",
    "reviewDigest",
  ]) {
    const f = noteReadbackFixture(),
      o = await f.invoke("offer"),
      ready = await f.invoke("publish", o.handoff.ticket);
    assert.equal(ready.state, "ready");
    f.acceptance = receipt(f, ready);
    f.acceptance.identity[field] = "wrong";
    assert.deepEqual(await f.invoke("acknowledge", o.handoff.ticket), {
      state: "held",
    });
    assert.equal(f.journal.get(f.a.assignmentId).state, "published");
  }
});
