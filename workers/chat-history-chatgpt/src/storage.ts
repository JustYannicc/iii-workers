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

import { Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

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
  readonly key: string;
  /** When it was uploaded (Unix milliseconds); 0 when storage gave no date this worker can read. */
  readonly modified: number;
}

/** How far storage's clock may be ahead of this one before a date it gave is not to be trusted. */
const SKEW_MS = 5 * 60 * 1000;

/** Whether storage says when it was uploaded, and that is not a time still to come. */
export const isDated = ({ modified }: Stored) =>
  modified > 0 && modified <= Date.now() + SKEW_MS;

const orderOf = (stored: Stored) => (isDated(stored) ? stored.modified : 0);

/** The exports under `prefix`, newest first; those whose date says nothing come last. */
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
          found.push({
            key: object.key,
            modified: Date.parse(object.last_modified) || 0,
          });
        }
      }
      const next = listed.next_cursor ?? null;
      if (next === null) {
        break;
      }
      cursor = next;
    }
    return found.toSorted((a, b) => orderOf(b) - orderOf(a));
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
