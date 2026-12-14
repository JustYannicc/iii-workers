// The hourly sweeps say a failure once when it starts or changes and once when it is over, and
// a delete that fails does not keep the others from going.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { Effect, Exit, Layer, Logger, Option, Schema, Scope } from "effect";
import { CallFailed, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { Host, HOST_DEFAULTS } from "../src/host.ts";
import { storeLive } from "../src/kept.ts";
import { toSay } from "../src/repeating.ts";
import { settings } from "../src/settings.ts";
import { deleteObject, listObjects, storageLive } from "../src/storage.ts";

const LONG_AGO = "2001-01-01T00:00:00Z";

/** Look until `found` says so: never wait for a time assumed to be enough. */
const until = async (found: () => boolean, what: string) => {
  const deadline = Date.now() + 30_000;
  while (!found()) {
    assert.ok(Date.now() < deadline, `waited 30 s for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- each look waits for the one before
    await delay(5);
  }
};

/** The lines logged, by level. */
interface Logged {
  readonly warn: string[];
  readonly info: string[];
}

/** What is logged, by level, while `layer` is built and `found` is awaited. */
const logsOf = async <A, E>(
  layer: Layer.Layer<A, E>,
  found: (logged: Logged) => boolean
) => {
  const logged: Logged = { info: [], warn: [] };
  const capture = Logger.layer([
    Logger.make(({ logLevel, message }) => {
      const text = Array.isArray(message) ? message.join(" ") : String(message);
      if (logLevel === "Warn") {
        logged.warn.push(text);
      } else if (logLevel === "Info") {
        logged.info.push(text);
      }
    }),
  ]);
  const scope = Scope.makeUnsafe();
  await Effect.runPromise(
    Layer.buildWithScope(layer.pipe(Layer.provide(capture)), scope)
  );
  try {
    await until(() => found(logged), "the sweep");
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
  return logged;
};

const defaults = Schema.decodeUnknownSync(Schema.toCodecJson(settings.schema))(
  {}
);

test("a failure is said when it starts and when it changes, and its end once", () => {
  const what = "the sweep";
  const a = { key: "storage::listObjects TIMEOUT", text: "it timed out" };
  const b = { key: "storage::listObjects FORBIDDEN", text: "it was refused" };
  assert.equal(toSay(what, null, null), null);
  assert.deepEqual(toSay(what, null, a), {
    level: "warning",
    text: "the sweep fails: it timed out",
  });
  assert.equal(toSay(what, a.key, a), null);
  assert.deepEqual(toSay(what, a.key, b), {
    level: "warning",
    text: "the sweep fails: it was refused",
  });
  assert.deepEqual(toSay(what, b.key, null), {
    level: "info",
    text: "the sweep works again",
  });
});

test("the downloads sweep says a delete that failed, and deletes the rest", async () => {
  const deleted: string[] = [];
  const storage = serve(
    implement(listObjects, () =>
      Effect.succeed({
        objects: ["downloads/a/one.mp4", "downloads/b/two.mp4"].map((key) => ({
          key,
          last_modified: LONG_AGO,
          size: 1,
        })),
      })
    ),
    implement(deleteObject, ({ key }) =>
      Effect.sync(() => {
        deleted.push(key);
        return { deleted: true };
      })
    )
  );
  const worker = testLayer({
    intercept: (made, proceed) => {
      const key = Schema.decodeUnknownOption(
        Schema.Struct({ key: Schema.String })
      )(made.payload).pipe(Option.map((payload) => payload.key));
      return made.functionId === deleteObject.id &&
        Option.contains(key, "downloads/a/one.mp4")
        ? Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId: made.functionId,
              message: "no answer",
            })
          )
        : proceed;
    },
  });
  const logged = await logsOf(
    storageLive.pipe(
      Layer.provideMerge(storage),
      Layer.provide(settings.of(defaults)),
      Layer.provide(worker)
    ),
    ({ warn }) => warn.length > 0
  );
  assert.deepEqual(deleted, ["downloads/b/two.mp4"]);
  assert.deepEqual(logged.warn, [
    "the hourly sweep of old downloads fails: 1 downloads past their time not deleted; the first: storage::deleteObject answered TIMEOUT: no answer",
  ]);
  assert.ok(logged.info.includes("deleted 1 downloads past their time"));
});

test("the kept results sweep says a file it could not delete", async () => {
  const data = await mkdtemp(path.join(tmpdir(), "media-kept-"));
  const shelf = path.join(data, "kept", "text");
  await mkdir(shelf, { recursive: true });
  const old = path.join(shelf, "job.json");
  await writeFile(old, "{}");
  await utimes(old, new Date(LONG_AGO), new Date(LONG_AGO));
  // A folder nobody may write to: its files cannot be deleted.
  await chmod(shelf, 0o555);
  try {
    const logged = await logsOf(
      storeLive.pipe(
        Layer.provide(settings.of(defaults)),
        Layer.provide(Layer.succeed(Host, { ...HOST_DEFAULTS, dataDir: data }))
      ),
      ({ warn }) => warn.length > 0
    );
    assert.equal(logged.warn.length, 1);
    assert.match(
      logged.warn[0] ?? "",
      /^the hourly sweep of kept texts fails: 1 past their time not deleted; the first: deleting kept text results: /u
    );
    // A shelf with nothing kept yet has no folder, and that is no failure.
    assert.equal(
      logged.warn.some((line) => line.includes("download answers")),
      false
    );
  } finally {
    await chmod(shelf, 0o755);
    await rm(data, { force: true, recursive: true });
  }
});
