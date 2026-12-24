// Exports live in iii's storage worker, in a bucket the settings name. Their bytes come down
// through a signed GET straight to a temporary file: only the signed address crosses the engine,
// so no export passes through a function's input or output, or its trace.
// https://github.com/iii-hq/workers/tree/main/storage
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { Effect, Option, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";

export const presignUrl = defineFunction({
  description: "A signed address for one object (iii's storage worker).",
  id: "storage::presignUrl",
  input: Schema.Struct({
    bucket: Schema.String,
    expires_in_seconds: Schema.Int,
    key: Schema.String,
    method: Schema.Literal("GET"),
  }),
  output: Schema.Struct({ url: Schema.String }),
});

export const listObjects = defineFunction({
  description: "Objects under a prefix (iii's storage worker).",
  id: "storage::listObjects",
  input: Schema.Struct({
    bucket: Schema.String,
    cursor: Schema.optionalKey(Schema.String),
    limit: Schema.Int,
    prefix: Schema.String,
  }),
  output: Schema.Struct({
    next_cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
    objects: Schema.Array(
      Schema.Struct({
        key: Schema.String,
        last_modified: Schema.String,
        size: Schema.Int,
      })
    ),
  }),
});

export const deleteObject = defineFunction({
  description: "Deletes one object (iii's storage worker).",
  id: "storage::deleteObject",
  input: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});

/** What storage::on-object-created tells an observer (the fields this worker reads). */
export const ObjectCreated = Schema.Struct({
  bucket: Schema.String,
  key: Schema.String,
});

/** Whether an object is an export this worker reads. */
export const isExport = (key: string) => /\.(?:zip|json)$/iu.test(key);

export interface Stored {
  /** The date storage gives it (Unix milliseconds), 0 when this worker cannot read it. */
  readonly dated: number;
  readonly key: string;
  /**
   * When it was uploaded (Unix milliseconds), or when this worker first saw it if storage's date lay
   * ahead then; 0 when storage gave no date this worker can read.
   */
  readonly modified: number;
  readonly size: number;
}

/** Where the uploads that were dated ahead are kept, each with when it was first seen. */
const AHEAD = { key: "dated-ahead", scope: "chat-history-chatgpt" };
const decodeAhead = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Finite)
);

/**
 * The same uploads, one whose date lay ahead with when it was first seen: a clock that was wrong
 * must not make it the newest once that date has passed. One that is gone is not kept.
 */
const asFirstSeen = (found: readonly Stored[]) =>
  Effect.gen(function* firstSeen() {
    const now = Date.now();
    const known = Option.getOrElse(
      decodeAhead(yield* call(stateGet, AHEAD)),
      (): Readonly<Record<string, number>> => ({})
    );
    const uploads = found.map((stored) => {
      const id = `${stored.modified} ${stored.key}`;
      const seen = known[id] ?? (stored.modified > now ? now : undefined);
      return { id, seen, stored };
    });
    const ahead = uploads.flatMap(({ id, seen }) =>
      seen === undefined ? [] : [[id, seen] as const]
    );
    if (
      ahead.length !== Object.keys(known).length ||
      ahead.some(([id]) => known[id] === undefined)
    ) {
      yield* call(stateSet, { ...AHEAD, value: Object.fromEntries(ahead) });
    }
    return uploads.map(({ seen, stored }) => ({
      ...stored,
      modified: seen ?? stored.modified,
    }));
  });

/** The exports under `prefix`, newest first; those without a date come last. */
export const exportsIn = (bucket: string, prefix: string) =>
  Effect.gen(function* list() {
    const found: Stored[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 100; page += 1) {
      const listed = yield* call(listObjects, {
        bucket,
        limit: 1000,
        prefix,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const object of listed.objects) {
        if (isExport(object.key)) {
          const dated = Date.parse(object.last_modified) || 0;
          found.push({
            dated,
            key: object.key,
            modified: dated,
            size: object.size,
          });
        }
      }
      const next = listed.next_cursor ?? null;
      if (next === null) {
        break;
      }
      cursor = next;
    }
    const uploads = yield* asFirstSeen(found);
    return uploads.toSorted((a, b) => b.modified - a.modified);
  });

/** The object could not be fetched from its signed address. */
export class DownloadFailed extends Schema.TaggedError<DownloadFailed>()(
  "DownloadFailed",
  { message: Schema.String }
) {}

/** Downloads one object to a temporary file, removed when the scope closes. */
export const download = (bucket: string, key: string) =>
  Effect.gen(function* fetchObject() {
    const { url } = yield* call(presignUrl, {
      bucket,
      expires_in_seconds: 600,
      key,
      method: "GET",
    });
    const folder = yield* Effect.acquireRelease(
      Effect.promise(
        async () => await mkdtemp(path.join(tmpdir(), "chat-history-chatgpt-"))
      ),
      (made) =>
        Effect.promise(async () => {
          await rm(made, { force: true, recursive: true });
        })
    );
    const file = path.join(folder, "export");
    yield* Effect.tryPromise({
      catch: () =>
        new DownloadFailed({
          message: "the export could not be downloaded from storage",
        }),
      try: async (signal) => {
        // A plain fetch on purpose, not iii's `web::fetch`: the signed address is the engine's
        // own storage listener, not the web, and `web::fetch` would carry the whole export
        // through a function's output (and its trace) and refuse a loopback address.
        // The signal ends the body too, so a cancelled import stops mid-file.
        const answer = await fetch(url, { signal });
        if (!answer.ok || answer.body === null) {
          throw new Error(`storage answered ${answer.status}`);
        }
        await pipeline(Readable.fromWeb(answer.body), createWriteStream(file));
      },
    });
    return file;
  });
