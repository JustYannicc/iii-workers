import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inspect } from "node:util";

import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Semaphore,
  Tracer,
} from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import {
  evidenceBytes,
  evidencePut,
  EvidenceRefused,
} from "../src/contracts.ts";
import {
  evidencePutLive,
  issuer,
  putEvidence,
  verifyCapture,
  withinBound,
} from "../src/evidence-intake.ts";
import type { Intake } from "../src/evidence-intake.ts";
import { readTrust, trustFromEnvironment } from "../src/evidence-trust.ts";
import {
  capture,
  empty,
  hour,
  memoryDatabase,
  newId,
  otherKeys,
  signWith,
  trust,
} from "./evidence-fixture.ts";

type Database = ReturnType<typeof memoryDatabase>;

/** Serve the intake on a test worker, recording wide events and spans, and
 * put each input as `caller`. */
const world = (database: Database | null, caller = issuer) => {
  const events: WideEvent[] = [];
  const spans: Tracer.Span[] = [];
  const intake: Intake | null =
    database === null ? null : { trust, database: database.layer };
  const live = serve(evidencePutLive(intake)).pipe(
    Layer.provideMerge(
      testLayer({
        caller: { worker: caller },
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const tracer = Tracer.make({
    span: (options) => {
      const span = Tracer.nativeTracer.span(options);
      spans.push(span);
      return span;
    },
  });
  const put = async (input: { message: string; signature: string }) =>
    await Effect.runPromiseExit(
      call(evidencePut, input).pipe(
        Effect.provide(live),
        Effect.provideService(Tracer.Tracer, tracer)
      )
    );
  const seen = () =>
    JSON.stringify([
      events,
      spans.map((span) => [span.name, [...span.attributes]]),
    ]);
  return { events, put, seen, spans };
};

const refusal = (exit: Exit.Exit<unknown, unknown>) => {
  assert.ok(Exit.isFailure(exit), "expected a refusal");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  assert.ok(reason.error instanceof EvidenceRefused, inspect(reason.error));
  return reason.error.reason;
};

const stored = (exit: Exit.Exit<{ duplicate: boolean }, unknown>) => {
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value.duplicate;
};

test("a signed capture is stored once; the same bytes again are a duplicate and other bytes under its id a conflict", async () => {
  const database = memoryDatabase();
  const { put } = world(database);
  const first = capture();
  assert.equal(stored(await put(first)), false);
  assert.equal(stored(await put(first)), true);
  const other = capture({
    cutoffId: first.cutoffId,
    fencedAtMs: Date.now() - 30_000,
  });
  assert.equal(refusal(await put(other)), "conflict");
  assert.equal(database.rows.size, 1);
  assert.equal(database.rows.get(first.cutoffId)?.message, first.message);
});

test("each of the five checks, freshness and the bounds refuse a capture as invalid without reading the database", async () => {
  const now = Date.now();
  const valid = capture();
  const spaced = JSON.stringify(JSON.parse(valid.message), null, 1);
  const cases = [
    ["another key's signature", capture({ key: otherKeys.privateKey })],
    [
      "a changed message",
      {
        message: valid.message.replace('"version":1', '"version":2'),
        signature: valid.signature,
      },
    ],
    ["the access domain", capture({ domain: "access" })],
    ["another pool's scope", capture({ pool: "elsewhere" })],
    ["a shorter signed coverage", capture({ intervalDays: 180 })],
    ["a later signed first bucket", capture({ firstBucket: 900_000 })],
    [
      "a capture time in the future",
      capture({ fencedAtMs: now - 1000, capturedAtMs: now + 60_000 }),
    ],
    [
      "a capture older than the maximum age",
      capture({ fencedAtMs: now - 3 * hour }),
    ],
    [
      "a signature that is not hex",
      { message: valid.message, signature: valid.signature.toUpperCase() },
    ],
    ["an empty message", { message: "", signature: signWith("") }],
    [
      "a signed message that is not canonical",
      { message: spaced, signature: signWith(spaced) },
    ],
  ] as const;
  const database = memoryDatabase();
  const { put } = world(database);
  const exits = await Promise.all(
    cases.map(async ([, input]) => await put(input))
  );
  for (const [i, [name, input]] of cases.entries()) {
    const exit = exits[i];
    assert.ok(exit !== undefined);
    assert.equal(refusal(exit), "invalid", name);
    assert.equal(
      verifyCapture(trust, now, input.message, input.signature),
      undefined,
      name
    );
  }
  assert.deepEqual(database.statements, []);
  assert.equal(stored(await put(valid)), false);
});

test("a validly signed capture over the size bound is refused", () => {
  // About 175 bytes per delivery: enough of them to pass the bound.
  const count = Math.ceil(evidenceBytes / 150);
  const deliveries = Array.from({ length: count }, (_, i) => ({
    key: i.toString(16).padStart(64, "0"),
    bucket: 0,
    state: "recorded" as const,
    digest: "d".repeat(64),
  }));
  const large = capture({
    telemetry: {
      ...empty,
      counts: { ...empty.counts, attempts: count },
      deliveries,
    },
  });
  assert.ok(Buffer.byteLength(large.message) > evidenceBytes);
  assert.equal(
    verifyCapture(trust, Date.now(), large.message, large.signature),
    undefined
  );
});

test("a caller that is not the issuer is refused even with a valid capture", async () => {
  const database = memoryDatabase();
  const { put } = world(database, "ledger");
  assert.equal(refusal(await put(capture())), "invalid");
  assert.deepEqual(database.statements, []);
});

test("without a valid signature a caller named as the issuer cannot store, overwrite, probe or fill the table", async () => {
  const database = memoryDatabase();
  const { put } = world(database);
  const kept = capture();
  assert.equal(stored(await put(kept)), false);
  const before = database.statements.length;
  // Overwrite: the stored id with other bytes, signed by another key.
  const forged = capture({
    cutoffId: kept.cutoffId,
    key: otherKeys.privateKey,
  });
  // Probe: the stored id and an unknown one, both forged, answer the same.
  const unknown = capture({ cutoffId: newId(), key: otherKeys.privateKey });
  const answers = [await put(forged), await put(unknown)].map((exit) =>
    JSON.stringify(Exit.isFailure(exit) ? exit.cause.reasons : exit)
  );
  assert.equal(answers[0], answers[1]);
  // Fill: many unsigned puts with fresh ids.
  const flood = await Promise.all(
    Array.from(
      { length: 200 },
      async () => await put(capture({ key: otherKeys.privateKey }))
    )
  );
  assert.ok(flood.every((exit) => refusal(exit) === "invalid"));
  assert.equal(database.statements.length, before);
  assert.equal(database.rows.size, 1);
  assert.equal(database.rows.get(kept.cutoffId)?.message, kept.message);
});

test("a stored capture removes rows past the maximum age and its tail", async () => {
  const database = memoryDatabase();
  const { put } = world(database);
  const now = Date.now();
  const old = capture({ fencedAtMs: now - trust.maxAgeMs + 60_000 });
  assert.equal(stored(await put(old)), false);
  database.rows.set("planted", {
    fenced: now - trust.maxAgeMs - 2 * hour,
    digest: "",
    message: "",
  });
  const fresh = capture();
  assert.equal(stored(await put(fresh)), false);
  assert.deepEqual(
    [...database.rows.keys()].toSorted(),
    [old.cutoffId, fresh.cutoffId].toSorted()
  );
});

test("an unconfigured intake refuses every call as unavailable", async () => {
  const { put } = world(null);
  assert.equal(refusal(await put(capture())), "unavailable");
});

test("nothing from the input or the database's errors reaches the answer, the wide event or a span", async () => {
  const marker = "planted-evidence-marker-7f3a";
  const valid = capture();
  const failing = memoryDatabase(`driver said ${marker}`);
  const inputs = [
    { message: `{"cutoff":"${marker}"}`, signature: marker },
    { message: marker.repeat(10), signature: signWith(marker.repeat(10)) },
  ];
  const quiet = world(memoryDatabase());
  for (const exit of await Promise.all(inputs.map(quiet.put))) {
    assert.equal(refusal(exit), "invalid");
    assert.ok(!inspect(exit, { depth: 20 }).includes(marker));
  }
  assert.ok(quiet.events.length >= inputs.length);
  assert.ok(!quiet.seen().includes(marker), "an event or span held the input");

  const broken = world(failing);
  const exit = await broken.put(valid);
  assert.equal(refusal(exit), "unavailable");
  assert.ok(failing.statements.length > 0);
  const text = inspect(exit, { depth: 20 }) + broken.seen();
  assert.ok(broken.spans.length > 0);
  // The store runs untraced: no driver span exists to carry its parameters.
  assert.deepEqual(
    broken.spans.flatMap((span) =>
      [...span.attributes.keys()].filter((key) => key.startsWith("db."))
    ),
    []
  );
  for (const secret of [marker, valid.cutoffId, valid.signature]) {
    assert.ok(!text.includes(secret), "a result, event or span held it");
  }
});

test("Ledger's trust needs every value, within the reader's bounds", () => {
  assert.deepEqual(readTrust(trust), trust);
  for (const change of [
    { pool: " example" },
    { publicKey: "00" },
    { firstBucket: 1 },
    { intervalDays: 29 },
    { maxAgeMs: 0 },
    { maxAgeMs: Number.NaN },
  ]) {
    assert.equal(readTrust({ ...trust, ...change }), undefined);
  }
});

test("the size bound counts UTF-8 bytes, not characters", () => {
  // Three bytes per character: under the bound in characters, over in bytes.
  const wide = "\u20AC".repeat(Math.floor(evidenceBytes / 2));
  assert.ok(wide.length <= evidenceBytes);
  assert.equal(withinBound(wide), false);
  assert.equal(withinBound("a".repeat(evidenceBytes)), true);
  assert.equal(withinBound("a".repeat(evidenceBytes + 1)), false);
});

test("a store already running makes another valid put retry, without a second connection", async () => {
  const database = memoryDatabase();
  const intake = { trust, database: database.layer };
  const storing = Semaphore.makeUnsafe(1);
  const held = await Effect.runPromise(
    Effect.gen(function* holdTheGate() {
      const taken = yield* Deferred.make<undefined>();
      const release = yield* Deferred.make<undefined>();
      const holder = yield* Effect.forkChild(
        storing.withPermits(1)(
          Deferred.succeed(taken, undefined).pipe(
            Effect.andThen(Deferred.await(release))
          )
        )
      );
      yield* Deferred.await(taken);
      const exit = yield* Effect.exit(putEvidence(intake, capture(), storing));
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(holder);
      return exit;
    })
  );
  assert.equal(refusal(held), "unavailable");
  assert.deepEqual(database.statements, []);
});

test("the intake's trust comes only from an owner-only key file and whole numbers in the environment", (context) => {
  const folder = mkdtempSync(path.join(tmpdir(), "ledger-trust-"));
  context.onTestFinished(() => {
    rmSync(folder, { recursive: true, force: true });
  });
  const keyFile = path.join(folder, "issuer.pub");
  writeFileSync(keyFile, `${trust.publicKey}\n`, { mode: 0o600 });
  const environment = {
    LEDGER_ISSUER_KEY_FILE: keyFile,
    LEDGER_COVERAGE_FIRST_BUCKET: String(trust.firstBucket),
    LEDGER_INTERVAL_DAYS: String(trust.intervalDays),
    LEDGER_EVIDENCE_MAX_AGE_MS: String(trust.maxAgeMs),
  };
  assert.deepEqual(trustFromEnvironment(trust.pool, environment), trust);
  for (const [name, value] of [
    ["LEDGER_ISSUER_KEY_FILE", undefined],
    ["LEDGER_ISSUER_KEY_FILE", folder],
    ["LEDGER_ISSUER_KEY_FILE", path.join(folder, "missing")],
    ["LEDGER_COVERAGE_FIRST_BUCKET", ""],
    ["LEDGER_COVERAGE_FIRST_BUCKET", " "],
    ["LEDGER_COVERAGE_FIRST_BUCKET", "0x0"],
    ["LEDGER_EVIDENCE_MAX_AGE_MS", undefined],
    ["LEDGER_EVIDENCE_MAX_AGE_MS", "1e6"],
    ["LEDGER_INTERVAL_DAYS", "-181"],
  ] as const) {
    assert.equal(
      trustFromEnvironment(trust.pool, { ...environment, [name]: value }),
      undefined,
      `${name}=${String(value)}`
    );
  }
  for (const mode of [0o620, 0o640, 0o602, 0o604]) {
    chmodSync(keyFile, mode);
    assert.equal(
      trustFromEnvironment(trust.pool, environment),
      undefined,
      mode.toString(8)
    );
  }
});
