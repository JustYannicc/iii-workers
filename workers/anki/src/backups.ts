// Backups outlive this machine: each backup Anki writes into <ANKI_FOLDER>/backups is copied into
// a bucket of iii's storage worker (ANKI_BACKUP_BUCKET), under anki/backups/. The bytes go
// from this host's disk to the storage worker through a signed address; only the address crosses
// the engine. A backup Anki rotated away is removed from the bucket too, but only one this process
// saw in the folder: a new machine, an empty folder, never empties the bucket of the copies it
// is there to keep.
//
// The working collection and its media folder stay files on this host: Anki's library opens
// the collection as a SQLite file and reads and writes media as files. Media outlives the
// machine through sync instead: the sync server and every device keep every media file.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

import { Effect, Schema } from "effect";
import { call, defineFunction, EvlogLogger, implement } from "iii-effect";

import { askBridge, operationOf } from "./bridged.ts";
import { backupsCreate, backupsList } from "./contract/sync.ts";
import { machine } from "./machine.ts";

export const PREFIX = "anki/backups/";

/** Backups this process has seen in the folder; only those are ever removed from the bucket. */
const seenHere = new Set<string>();

// The storage worker's functions, as far as this worker uses them
// (https://github.com/iii-hq/workers/tree/main/storage).
const presignUrl = defineFunction({
  description: "A signed address for one object (iii's storage worker).",
  id: "storage::presignUrl",
  input: Schema.Struct({
    bucket: Schema.String,
    content_type: Schema.optionalKey(Schema.String),
    expires_in_seconds: Schema.Int,
    key: Schema.String,
    method: Schema.Literals(["GET", "PUT"]),
  }),
  output: Schema.Struct({ expires_at: Schema.String, url: Schema.String }),
});
const listObjects = defineFunction({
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
const deleteObject = defineFunction({
  description: "Delete an object (iii's storage worker).",
  id: "storage::deleteObject",
  input: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});

const Local = Schema.Struct({
  backups: Schema.Array(
    Schema.Struct({ at: Schema.String, bytes: Schema.Int, name: Schema.String })
  ),
});

class StoreFailed extends Schema.TaggedError<StoreFailed>()("StoreFailed", {
  reason: Schema.String,
}) {}

const storeFailed = (what: string) => (failure: { readonly message: string }) =>
  new StoreFailed({ reason: `${what}: ${failure.message}`.slice(0, 300) });

/** The backups already in the bucket, by file name. */
const stored = (bucket: string) =>
  call(listObjects, { bucket, limit: 1000, prefix: PREFIX }).pipe(
    Effect.map(
      ({ objects }) =>
        new Set(objects.map((each) => each.key.slice(PREFIX.length)))
    ),
    Effect.mapError(storeFailed("the bucket could not be listed"))
  );

const upload = (bucket: string, name: string, file: string) =>
  Effect.gen(function* uploadBackup() {
    const { url } = yield* call(presignUrl, {
      bucket,
      content_type: "application/octet-stream",
      expires_in_seconds: 3600,
      key: `${PREFIX}${name}`,
      method: "PUT",
    }).pipe(Effect.mapError(storeFailed("no signed address")));
    yield* Effect.tryPromise({
      catch: (error) =>
        new StoreFailed({
          reason:
            `the copy failed: ${error instanceof Error ? error.message : String(error)}`.slice(
              0,
              300
            ),
        }),
      try: async (signal) => {
        const { size } = await stat(file);
        const answer = await fetch(url, {
          body: Readable.toWeb(createReadStream(file)) as ReadableStream,
          // A body that is a stream is sent as it is read.
          duplex: "half",
          headers: {
            "Content-Length": String(size),
            "Content-Type": "application/octet-stream",
          },
          method: "PUT",
          signal,
        });
        if (!answer.ok) {
          throw new Error(`storage answered ${answer.status}`);
        }
      },
    });
  });

export interface Mirrored {
  readonly bucket: string | null;
  readonly stored: ReadonlySet<string>;
  readonly copied: number;
  readonly removed: number;
  readonly problem: string | null;
}

/** Puts every local backup the bucket lacks into it, and removes the ones Anki rotated away. */
export const mirror = Effect.gen(function* mirrorBackups() {
  const { backupBucket } = machine();
  const local = yield* askBridge(Local, operationOf(backupsList.id), {});
  if (backupBucket === "") {
    return {
      bucket: null,
      copied: 0,
      problem: null,
      removed: 0,
      stored: new Set<string>(),
    };
  }
  const names = new Set(local.backups.map((each) => each.name));
  for (const name of names) {
    seenHere.add(name);
  }
  const result = yield* Effect.gen(function* copyAll() {
    const there = yield* stored(backupBucket);
    let copied = 0;
    let removed = 0;
    for (const name of names) {
      if (!there.has(name)) {
        yield* upload(
          backupBucket,
          name,
          path.join(machine().folder, "backups", name)
        );
        there.add(name);
        copied += 1;
      }
    }
    for (const name of there) {
      if (!names.has(name) && seenHere.has(name)) {
        yield* call(deleteObject, {
          bucket: backupBucket,
          key: `${PREFIX}${name}`,
        }).pipe(
          Effect.mapError(storeFailed("an old backup could not be removed"))
        );
        there.delete(name);
        removed += 1;
      }
    }
    return { copied, problem: null as string | null, removed, stored: there };
  }).pipe(
    Effect.catchTag("StoreFailed", ({ reason }) =>
      Effect.succeed({
        copied: 0,
        problem: reason,
        removed: 0,
        stored: new Set<string>(),
      })
    )
  );
  return { bucket: backupBucket, ...result };
});

const listed = (mirrored: Mirrored, local: typeof Local.Type) => ({
  backups: local.backups.map((each) => ({
    ...each,
    stored: mirrored.stored.has(each.name),
  })),
  bucket: mirrored.bucket,
  problem: mirrored.problem,
});

// Listing only reads: the copying is the tick's and anki::backups::create's.
export const backupsListLive = implement(backupsList, () =>
  Effect.gen(function* backupsListHandler() {
    const { backupBucket } = machine();
    const local = yield* askBridge(Local, operationOf(backupsList.id), {});
    if (backupBucket === "") {
      return listed(
        {
          bucket: null,
          copied: 0,
          problem: null,
          removed: 0,
          stored: new Set(),
        },
        local
      );
    }
    const there = yield* stored(backupBucket).pipe(
      Effect.map((names) => ({
        problem: null as string | null,
        stored: names,
      })),
      Effect.catchTag("StoreFailed", ({ reason }) =>
        Effect.succeed({ problem: reason, stored: new Set<string>() })
      )
    );
    return listed(
      { bucket: backupBucket, copied: 0, removed: 0, ...there },
      local
    );
  })
);

export const backupsCreateLive = implement(backupsCreate, () =>
  Effect.gen(function* backupsCreateHandler() {
    const made = yield* askBridge(
      Schema.Struct({ created: Schema.Boolean }),
      operationOf(backupsCreate.id),
      {}
    );
    const mirrored = yield* mirror;
    const wide = yield* EvlogLogger;
    wide.set({ anki: { copied: mirrored.copied, removed: mirrored.removed } });
    const local = yield* askBridge(Local, operationOf(backupsList.id), {});
    return { ...listed(mirrored, local), created: made.created };
  })
);
