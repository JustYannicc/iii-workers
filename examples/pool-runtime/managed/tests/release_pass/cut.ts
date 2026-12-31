// The moment between the last piece a caller gets and the COMMIT that books its answer. Same file in both releases.
// ROLE=parent: ends a writer process with SIGKILL in exactly that moment, TRIES times at each POINT, and says what stands in Ledger.
//   piece: right after the last piece was passed on. booking: inside the booking's transaction, before its COMMIT.
//   commit: PostgreSQL has the COMMIT and hasn't saved it yet. none: nothing is ended, the control.
// ROLE=controls: the same with three answers whose writer isn't ended and one stop at each place. Fails unless all of it is as it should be.
// QUIET=1: only figures and kinds, never a line of the database or of a process.
// ROLE=moment: how long that moment is, at ten requests a second. LAG=ms later for each answer of the database.
import "iii-effect/private";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { writeSync } from "node:fs";
import { createServer, connect } from "node:net";
import { setTimeout as pause } from "node:timers/promises";
import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, check, createLeaseTable } from "iii-effect-adapters/generation";
import { initialize } from "ledger/ingest";
import { learnCosts } from "../src/routing/costs.ts";
import { makeRouter } from "../src/routing/router.ts";
import { authorization } from "../src/team/dispatch.ts";
import { usageMaintenance } from "../src/team/managed-recovery.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { parseInference } from "../src/team/request.ts";
import { initializeUsageStorage } from "../src/team/usage-storage.ts";
import { writerDatabase } from "../src/team/writer-database.ts";

const role = process.env.ROLE!, base = process.env.PGBASE!, name = process.env.NAME!;
const LAG = Number(process.env.LAG ?? 0), RATE = 10, SECONDS = Number(process.env.SECONDS ?? 25), TRIES = Number(process.env.TRIES ?? 20);
const database = process.env.DATABASE ?? `cut_${role}_${process.pid}`;
const url = base.replace(/[^/]+$/, database), pool = "proof", day = 86_400_000;
const quiet = process.env.QUIET === "1";
const said_ = (text: string) => (quiet ? "" : text);
const say = (row: unknown) => writeSync(1, `${JSON.stringify(row)}\n`);
const models = ["claude-opus-4-6", "claude-sonnet-4-6", "claude-haiku-4-5", "gpt-5.5"];
// The same for every process of one run: a limit that resets at another time is another limit.
const keep = Number(process.env.KEEP ?? Date.now());
const windows = (account: string, names: [string, number][], at: number) => names.map(([n, periodMs]) => ({ bucket: `${account}-${n}`, shared: false, limit: 10_000, kind: "quota",
  unit: "basis_points", remaining: 9000, observedAt: at, resetAt: keep + periodMs / 2, periodMs, cadence: "fixed" }));
const inventory = () => { const at = Date.now() - 500; const route = (provider: string, account: string, model: string, w: [string, number][]) => ({ provider, model, account, aliases: [], restriction: null,
    connected: true, healthy: true, observedAt: at, maxStreams: 1000, billing: "quota", windows: windows(account, w, at) });
  return [..."abcdefghij"].flatMap((l) => models.slice(0, 3).map((m) => route("claude", `claude-${l}`, m, [["five_hour", 5 * 3_600_000], ["seven_day", 7 * day], ["seven_day_opus", 7 * day], ["seven_day_sonnet", 7 * day]]))).concat([..."abcd"].map((l) => route("codex", `codex-${l}`, "gpt-5.5", [["five_hour", 5 * 3_600_000], ["seven_day", 7 * day]]))); };
const directory = { directoryRevision: 1, directoryHistory: "a".repeat(64) }, expiresAt = keep + 3_600_000;

// One writer: takes the lease, takes over what its predecessor left, delivers it, and can answer requests.
const writer = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const token = yield* acquire(pool, randomUUID(), 600_000);
  const inner = yield* openOutbox(token);
  while ((yield* inner.flush) > 0);
  const saved = new Map<string, number>();
  // Runs right after the COMMIT of the booking, before anything of the writer's own that comes after it.
  const outbox = { ...inner, finish: (id: string, ...rest: any[]) => Effect.gen(function* () { yield* sql.afterCommit(Effect.sync(() => { saved.set(id, performance.now()); })); return yield* (inner.finish as any)(id, ...rest); }) } as typeof inner;
  const router = makeRouter({ pool, key: Redacted.make("k".repeat(36)), generation: token.generation, check: check(token), costs: learnCosts(100), inventory: Effect.sync(inventory), maxQueue: 128, maxWaitMs: 5000, pinMs: 60_000, maxAgeMs: 3_000_000 } as any);
  yield* router.initialize; yield* router.recover;
  const run = Effect.runPromiseWith(yield* Effect.context<SqlClient.SqlClient>());
  const faults: string[] = [];
  const authorize = authorization({ router, fault: (p: string) => Effect.sync(() => { faults.push(p); }), stopped: () => faults.length > 0, fresh: () => true, restored: Effect.succeed(true), check: check(token),
    run: async (task: any, signal: any) => await run(task, { signal }), reserve: { tokens: 0, micros: 0, basisPoints: 100 },
    access: { verify: async (caller: string) => ({ caller, expiresAt, credential: caller, team: "team", admin: false, maxConcurrent: 1000, entitlements: [], ...directory }) },
    proxy: { dispatch: async (ticket: { id: string }) => new Response(new ReadableStream({ async start(c) {
      const text = (t: string) => c.enqueue(new TextEncoder().encode(t));
      text('data: {"type":"response.output_text.delta","delta":"hello"}\n\n'); await pause(20);
      text(`: ${ticket.id}\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":4321,"output_tokens":7}}}\n\n`); c.close(); } }), { headers: { "content-type": "text/event-stream" } }) }, outbox } as any);
  const ask = async (n: number, last?: () => void) => {
    const { signal } = new AbortController(); let id = "", passed = 0;
    const reply = await (await authorize(`person-${n % 14}`, signal)).dispatch(parseInference("/v1/responses", Buffer.from(JSON.stringify({ model: models[n % 4], stream: true })), false)!, { signal,
      write: async (bytes: Uint8Array) => { const m = /^: (\S+)/u.exec(Buffer.from(bytes).toString()); if (m) { id = m[1]!; passed = performance.now(); last?.(); } await Promise.resolve(); } } as any);
    return { code: reply ? `${reply.status} ${reply.code}` : "served", ms: (saved.get(id) ?? Number.NaN) - passed };
  };
  return { sql, inner, outbox, ask, faults };
});
const pct = (v: number[], p: number) => +[...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * p))]!.toFixed(1);
const connected = (at: string, most = 10) => PgClient.layer({ url: Redacted.make(at), maxConnections: most });

const child = writer.pipe(Effect.flatMap(({ ask, sql, inner }) => Effect.gen(function* () {
  if (process.env.POINT === "recover") return;
  // The predecessor's record is dealt with. Only from here on may a booking be held, or it would be the one of the takeover.
  const go = once(process, "SIGUSR2"); say("READY"); yield* Effect.promise(() => go);
  const { code } = yield* Effect.promise(() => ask(Number(process.env.N), () => { if (process.env.POINT === "piece") process.kill(process.pid, "SIGKILL"); }));
  say({ code }); void sql; void inner;
})));

const parent = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* createLeaseTable; yield* initialize; yield* initializeUsageStorage; yield* sql`CREATE SCHEMA stop`;
  const start = async (env: Record<string, string>) => { const c = spawn(process.execPath, [process.argv[1]!], { env: { ...process.env, ROLE: "child", DATABASE: database, KEEP: String(keep), ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let said = ""; c.stdout.on("data", (x) => { said += x; }); c.stderr.on("data", (x) => { said += x; }); const done = once(c, "exit"); return { c, done, said: () => said }; };
  const settle = Effect.gen(function* () { for (let i = 0; i < 400; i += 1) { const [r] = yield* sql<{ n: number }>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()`; if (r!.n === 0) break; yield* Effect.sleep("25 millis"); }
    yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp()-interval '1 second'`; });
  // The first writer creates the tables. Then the two places at which a booking can be held.
  const first = yield* Effect.promise(() => start({ POINT: "recover" })); yield* Effect.promise(() => first.done); yield* settle;
  if (first.c.exitCode !== 0) return yield* Effect.die(new Error(`BENCH BROKEN: the first writer didn't start ${said_(first.said().slice(0, 600))}`));
  for (const [f, k] of [["inside", 86], ["during", 87]] as const) yield* sql.unsafe(`CREATE FUNCTION stop.${f}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock_shared(${k}); RETURN NULL; END $$`);
  yield* sql.unsafe("CREATE TRIGGER inside AFTER UPDATE ON gateway_outbox FOR EACH ROW WHEN (NEW.ready) EXECUTE FUNCTION stop.inside()");
  yield* sql.unsafe("CREATE CONSTRAINT TRIGGER during AFTER UPDATE ON gateway_outbox DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.ready) EXECUTE FUNCTION stop.during()");
  const points = (role === "controls" ? "none,booking,commit" : (process.env.POINTS ?? "none,piece,booking,commit")).split(","); const made: { point: string; delivery: string }[] = []; const odd: string[] = []; const met: Record<string, number> = {};
  for (const point of points) for (let n = 0; n < (point === "none" ? 3 : role === "controls" ? 1 : TRIES); n += 1) {
    const key = point === "booking" ? 86 : point === "commit" ? 87 : undefined; 
    const { c, done, said } = yield* Effect.promise(() => start({ POINT: point, N: String(n) }));
    for (let i = 0; i < 2000 && !said().includes("READY") && c.exitCode === null; i += 1) yield* Effect.sleep("10 millis");
    if (key) yield* sql`SELECT pg_advisory_lock(${key}::bigint)`;
    c.kill("SIGUSR2");
    if (key) { let held = false; for (let i = 0; i < 1200 && c.exitCode === null; i += 1) { const [w] = yield* sql<{ q: string }>`SELECT a.query AS q FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE l.locktype='advisory' AND l.objid=${key}::bigint AND NOT l.granted`;
        // What was stopped: the booking of this answer, its COMMIT, or by mistake the takeover of the record before it.
        if (w) { held = true; const kind = /^\s*COMMIT/iu.test(w.q) ? "commit" : /WHERE NOT ready/iu.test(w.q) ? "takeover" : /^\s*UPDATE gateway_outbox/iu.test(w.q) ? "booking" : "something else"; met[`${point}: ${kind}`] = (met[`${point}: ${kind}`] ?? 0) + 1; if (kind !== point) odd.push(`${point} ${n}: stopped at ${kind}`); break; } yield* Effect.sleep("10 millis"); }
      if (!held) odd.push(`${point} ${n}: never got there ${said_(said().slice(0, 200))}`); c.kill("SIGKILL"); yield* Effect.promise(() => done); yield* sql`SELECT pg_advisory_unlock(${key}::bigint)`; }
    else yield* Effect.promise(() => done);
    const wanted = point === "none" ? c.exitCode === 0 && said().includes('"served"') : c.signalCode === "SIGKILL"; if (!wanted) odd.push(`${point} ${n}: exit ${c.exitCode} ${c.signalCode} ${said_(said().slice(0, 300))}`);
    if (point === "none" && !wanted) return yield* Effect.die(new Error(`BENCH BROKEN, control: ${odd.join(" | ").slice(0, 600)}`));
    yield* settle;
    const left = yield* sql<{ delivery: string }>`SELECT delivery FROM gateway_outbox`; if (left.length !== 1) odd.push(`${point} ${n}: ${left.length} deliveries left`); for (const { delivery } of left) made.push({ point, delivery });
  }
  const last = yield* Effect.promise(() => start({ POINT: "recover" })); yield* Effect.promise(() => last.done);
  const rows = yield* sql<{ delivery: string; n: number; what: string }>`SELECT delivery, count(*)::int AS n, min(concat(turn->>'status',', input ',coalesce(turn->>'input','unknown'),', final ',turn->>'final')) AS what FROM ledger_attempts GROUP BY delivery`;
  const [open] = yield* sql<{ n: number }>`SELECT count(*)::int AS n FROM gateway_outbox`;
  const result = Object.fromEntries(points.map((point) => { const own = made.filter((m) => m.point === point); const kinds: Record<string, number> = {}; let none = 0, two = 0;
    for (const { delivery } of own) { const r = rows.filter((x) => x.delivery === delivery); if (!r.length) none += 1; for (const x of r) { if (x.n > 1) two += 1; kinds[x.what] = (kinds[x.what] ?? 0) + 1; } } return [point, { tries: own.length, "no record": none, "two records": two, kinds }]; }));
  say({ release: name, "writer ended": result, "records in Ledger": rows.length, "made in all": made.length, "still open": open!.n, "stopped at": met, odd });
  if (role === "controls") {
    const good = (point: string, kind: string, tries: number) => { const p = result[point] as { tries: number; "no record": number; "two records": number; kinds: Record<string, number> }; return p.tries === tries && p["no record"] === 0 && p["two records"] === 0 && p.kinds[kind] === tries; };
    const booked = "ok, input 4321, final true", checks = { "requests are served and booked": good("none", booked, 3), "the stop meets the booking": met["booking: booking"] === 1, "the stop meets the COMMIT": met["commit: commit"] === 1, "nothing odd": odd.length === 0, "nothing left open": open!.n === 0 };
    say({ release: name, controls: checks }); if (!Object.values(checks).every(Boolean)) return yield* Effect.die(new Error("BENCH BROKEN: a control failed")); }
});

const moment = writer.pipe(Effect.flatMap(({ ask, outbox, faults }) => Effect.gen(function* () {
  const { tick } = usageMaintenance(outbox as any); yield* Effect.forkScoped(tick);
  const warm = yield* Effect.promise(async () => { const got = []; for (let n = 0; n < 10; n += 1) got.push(await ask(n)); return got; });
  if (warm.some(({ code, ms }) => code !== "served" || Number.isNaN(ms))) return yield* Effect.die(new Error(`BENCH BROKEN, warm-up: ${JSON.stringify(warm).slice(0, 500)}`));
  const started = performance.now(), all: Promise<{ code: string; ms: number }>[] = [];
  for (let n = 0; n < RATE * SECONDS; n += 1) { all.push(ask(n)); yield* Effect.sleep(Math.max(0, started + ((n + 1) * 1000) / RATE - performance.now())); }
  const got = yield* Effect.promise(() => Promise.all(all)); const ms = got.filter((g) => g.code === "served").map((g) => g.ms);
  say({ release: name, lag: LAG, asked: got.length, served: ms.length, "moment ms": ms.length ? { median: pct(ms, .5), "95 %": pct(ms, .95), longest: pct(ms, 1), mean: +(ms.reduce((a, b) => a + b, 0) / ms.length).toFixed(1) } : null, "not measured": ms.filter(Number.isNaN).length, faults });
})));

if (role === "inventory") { const { validWindowReadings, consistentBuckets } = await import("pool-routing"); const rows = inventory() as any[]; const now = Date.now();
  say({ accounts: rows.length, consistent: consistentBuckets(rows), readable: rows.every((r) => validWindowReadings(r, { now, maxAgeMs: 3_000_000 })), "with 30 days, as before": rows.every((r) => validWindowReadings({ ...r, windows: r.windows.map((w: any) => ({ ...w, resetAt: now + 30 * day })) }, { now, maxAgeMs: 3_000_000 })) }); process.exit(0); }
let at = url;
if (role === "moment" && LAG) { const target = new URL(url), port = Number(target.port);
  const relay = createServer({ noDelay: true }, (c) => { const d = connect({ host: target.hostname, port, noDelay: true }); c.pipe(d); let order = Promise.resolve();
    d.on("data", (b) => { const due = performance.now() + LAG; order = order.then(async () => { const left = due - performance.now(); if (left > 0) await pause(left); if (!c.destroyed) c.write(b); }); });
    for (const x of [c, d]) x.on("error", () => { c.destroy(); d.destroy(); }); c.on("close", () => d.destroy()); });
  relay.listen(0, "127.0.0.1"); await once(relay, "listening"); target.port = String((relay.address() as any).port); at = target.href; }
if (role !== "child") await Effect.runPromise(SqlClient.SqlClient.use((s) => s`CREATE DATABASE ${s(database)}`).pipe(Effect.provide(connected(base))) as any);
if (role === "moment") await Effect.runPromise(Effect.gen(function* () { yield* createLeaseTable; yield* initialize; yield* initializeUsageStorage; }).pipe(Effect.provide(connected(url))) as any);
const work = role === "parent" || role === "controls" ? parent.pipe(Effect.scoped, Effect.provide(connected(url, 1))) : (role === "child" ? child : moment).pipe(Effect.scoped, Effect.provide(writerDatabase(Redacted.make(at))));
await Effect.runPromise(work as any).catch((e) => { say({ FAILED: name, role, why: quiet ? (/BENCH BROKEN[^\n]{0,200}/u.exec(String(e?.message ?? e))?.[0] ?? String(e?._tag ?? e?.name ?? "unknown")) : String(e?.stack ?? e).slice(0, 500) }); process.exit(1); });
process.exit(0);
