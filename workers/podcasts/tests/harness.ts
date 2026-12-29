// The worker on a test engine: a podcast host on this machine that a test fills with feeds, the
// real fetcher asking it, iii's database worker on node:sqlite, and its secrets worker in memory.
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingHttpHeaders } from "node:http";

import { Effect, Layer, Result, Schema } from "effect";
import type { SqlClient } from "effect/sql";
import type { WideEvent } from "evlog";
import { memoryState, serve, testLayer } from "iii-effect";
import type { IIIWorker, TestLayerOptions } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { CallFailed } from "iii-effect/contract";
import { GateStandIn } from "person-approval/testing";
import { onTestFinished } from "vitest";

import { backendLive } from "../src/backend.ts";
import { copiesLive, dropCopies } from "../src/copies.ts";
import {
  episodeEvents,
  getEpisodeLive,
  listEpisodesLive,
} from "../src/episodes.ts";
import { feedsLive, readDue } from "../src/feeds.ts";
import { fetcherLive, PrivateAllowed } from "../src/fetch-feed.ts";
import { importFeedsLive } from "../src/import-feeds.ts";
import { settings } from "../src/settings.ts";
import { migrate } from "../src/tables.ts";

export interface Item {
  readonly guid: string;
  readonly title?: string;
  readonly at?: string;
  readonly audio?: string;
  readonly extra?: string;
}

/** An episode's place in time: `day` days after the first of December 2026. */
export const day = (n: number) =>
  new Date(Date.UTC(2026, 11, 1 + n, 6)).toUTCString();

export const rss = (
  items: readonly Item[],
  { channel = "", title = "Night Trains" } = {}
) => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0">
<channel><title>${title}</title><link>https://shows.example.com/night</link><description>About &lt;b&gt;trains&lt;/b&gt;</description>${channel}
${items
  .map(
    ({ at = day(1), audio, extra = "", guid, title: name = guid }) =>
      `<item><title>${name}</title><guid isPermaLink="false">${guid}</guid><pubDate>${at}</pubDate><enclosure url="${audio ?? `https://cdn.example.com/${guid}.mp3`}" length="1000" type="audio/mpeg"/>${extra}</item>`
  )
  .join("\n")}
</channel></rss>`;

export interface Asked {
  readonly headers: IncomingHttpHeaders;
  readonly path: string;
}
export interface Answer {
  /** Runs once the host was asked, before it answers. */
  readonly before?: () => void;
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly status?: number;
  /** Sends the body and then nothing more, without ending. */
  readonly stalls?: boolean;
}

const Listening = Schema.Struct({ port: Schema.Int });

/** A podcast host: what it answers at each path, and what it was asked. */
export const podcastHost = async () => {
  const pages = new Map<string, Answer>();
  const asked: Asked[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "/";
    asked.push({ headers: request.headers, path });
    const {
      before,
      body = "",
      headers = {},
      stalls = false,
      status = 200,
    }: Answer = pages.get(path) ?? { status: 404 };
    before?.();
    const { etag } = headers;
    const same =
      etag !== undefined && request.headers["if-none-match"] === etag;
    response.writeHead(same ? 304 : status, headers);
    if (stalls) {
      response.write(body);
      return;
    }
    response.end(same ? undefined : body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = Schema.decodeUnknownSync(Listening)(server.address());
  return {
    asked,
    at: (path: string) => `http://127.0.0.1:${port}${path}`,
    pages,
  };
};

/** What the secrets worker is asked with, as far as this worker asks it. */
const SecretCall = Schema.Struct({
  expected: Schema.optionalKey(Schema.NullOr(Schema.String)),
  name: Schema.optionalKey(Schema.String),
  ref: Schema.optionalKey(Schema.String),
  value: Schema.optionalKey(Schema.String),
});

/** The secrets worker, as far as this worker uses it, over a map a test reads. */
const secretsOf =
  (
    vault: Map<string, string>,
    trouble: { readonly deletingAnswersLost: boolean }
  ): NonNullable<TestLayerOptions["intercept"]> =>
  ({ functionId, payload }, proceed) => {
    if (!functionId.startsWith("secrets::")) {
      return proceed;
    }
    const { expected, name, ref, value } =
      Schema.decodeUnknownSync(SecretCall)(payload);
    const secret = name ?? ref?.replace(/^secret:\/\//u, "") ?? "";
    const kept = vault.get(secret);
    if (functionId === "secrets::resolve") {
      const code = "SECRET_NOT_FOUND";
      return kept === undefined
        ? Effect.fail(new CallFailed({ code, functionId, message: code }))
        : Effect.succeed({ name: secret, value: kept });
    }
    if (functionId === "secrets::delete") {
      const deleted = vault.delete(secret);
      return trouble.deletingAnswersLost
        ? Effect.fail(
            new CallFailed({ code: "TIMEOUT", functionId, message: "lost" })
          )
        : Effect.succeed({ deleted });
    }
    const swapped = (kept ?? null) === expected;
    if (swapped) {
      vault.set(secret, value ?? "");
    }
    return Effect.succeed({ swapped });
  };

const StorageCall = Schema.Struct({
  bucket: Schema.String,
  content_type: Schema.optionalKey(Schema.String),
  key: Schema.String,
});

interface Meanwhile {
  taking?: () => Promise<void>;
}

/** iii's storage worker with a bucket on this machine, which takes files at signed addresses. */
export const storageHost = async () => {
  const files = new Map<string, { bytes: string; type: string | undefined }>();
  const trouble = {
    answering: false,
    deleting: false,
    signing: false,
    taking: false,
  };
  /** What happens while a file is on its way up. */
  const meanwhile: Meanwhile = {};
  const server = createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on("data", (part: Buffer) => {
      parts.push(part);
    });
    const take = async () => {
      await meanwhile.taking?.();
      if (!trouble.taking) {
        const key = decodeURIComponent((request.url ?? "").split("?")[0] ?? "");
        files.set(key.slice(1), {
          bytes: Buffer.concat(parts).toString("latin1"),
          type: request.headers["content-type"],
        });
      }
      response.writeHead(trouble.taking ? 500 : 200).end();
    };
    request.on("end", () => {
      Effect.runFork(Effect.promise(take));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = Schema.decodeUnknownSync(Listening)(server.address());
  const intercept: NonNullable<TestLayerOptions["intercept"]> = (
    { functionId, payload },
    proceed
  ) => {
    if (!functionId.startsWith("storage::")) {
      return proceed;
    }
    const {
      bucket,
      content_type: type,
      key,
    } = Schema.decodeUnknownSync(StorageCall)(payload);
    const name = `${bucket}/${key}`;
    const refuse = (code: string) =>
      Effect.fail(new CallFailed({ code, functionId, message: code }));
    if (functionId === "storage::presignUrl") {
      if (trouble.signing) {
        return refuse("UNKNOWN_BUCKET");
      }
      if (type === undefined) {
        // As the real one: it signs no file without its type.
        return refuse("INVALID_PRESIGN_PARAMS");
      }
      return Effect.succeed({
        expires_at: "2099-01-01T00:00:00Z",
        url: `http://127.0.0.1:${port}/${encodeURIComponent(name)}?signed=1`,
      });
    }
    if (functionId === "storage::headObject") {
      if (trouble.answering) {
        return refuse("TIMEOUT");
      }
      const file = files.get(name);
      return file === undefined
        ? Effect.fail(
            new CallFailed({
              code: "invocation_failed",
              functionId,
              message: 'handler error: {"code":"OBJECT_NOT_FOUND"}',
            })
          )
        : Effect.succeed({
            content_type: file.type ?? "application/octet-stream",
            etag: "e1",
            last_modified: "2026-12-01T00:00:00Z",
            size: file.bytes.length,
          });
    }
    if (trouble.deleting) {
      return refuse("STORAGE_ERROR");
    }
    return Effect.succeed({ deleted: files.delete(name) });
  };
  return { files, intercept, meanwhile, trouble };
};

/** The worker, kept across the runs of one test: its database, its secrets and its events. */
export const podcasts = (
  settled: Partial<typeof settings.schema.Type> = {},
  {
    allowPrivate = true,
    // Calls come from the worker's page, the only door for a private address.
    caller = "browser:console",
    gate = new GateStandIn(),
    secrets = true,
    slowDatabase = false,
    storage = (_asked, proceed) => proceed,
  }: {
    readonly allowPrivate?: boolean;
    /** The worker the test's calls come from. */
    readonly caller?: string;
    /** approval-gate's receipts; without a person's yes in it, it approves nothing. */
    readonly gate?: GateStandIn;
    readonly secrets?: boolean;
    readonly slowDatabase?: boolean;
    readonly storage?: NonNullable<TestLayerOptions["intercept"]>;
  } = {}
) => {
  const events: WideEvent[] = [];
  const vault = new Map<string, string>();
  /** What goes wrong with the secrets worker, as a test sets it. */
  const secretsTrouble = { deletingAnswersLost: false };
  const database = databaseInMemory();
  const state = memoryState();
  const live = Layer.mergeAll(
    serve(
      ...feedsLive,
      importFeedsLive,
      listEpisodesLive,
      getEpisodeLive,
      ...copiesLive,
      gate.consume,
      ...backendLive
    ),
    readDue.layer,
    dropCopies.layer,
    episodeEvents.layer
  ).pipe(
    Layer.provide(fetcherLive),
    Layer.provide(Layer.succeed(PrivateAllowed, allowPrivate)),
    Layer.provide(
      Layer.effectDiscard(migrate).pipe(Layer.provideMerge(sqlClient({})))
    ),
    Layer.provide(
      settings.of({
        bucket: "media",
        due_limit: 1000,
        event_attempts: 5,
        keep_copies_days: 14,
        largest_feed_megabytes: 1,
        largest_recording_megabytes: 1,
        new_within_days: 3650,
        poll_seconds: 30,
        prefix: "podcasts/",
        refresh_minutes: 60,
        timeout_seconds: 5,
        ...settled,
      })
    ),
    Layer.provideMerge(database.layer),
    Layer.provideMerge(
      testLayer({
        caller: { worker: caller },
        // Without it, a call of it finds no such function.
        intercept: (asked, proceed) => {
          const stored = storage(asked, proceed);
          const answer = secrets
            ? secretsOf(vault, secretsTrouble)(asked, stored)
            : stored;
          return slowDatabase && asked.functionId.startsWith("database::")
            ? Effect.delay(answer, "4 millis")
            : answer;
        },
        name: "podcasts",
        onEvent: (event) => {
          events.push(event);
        },
        state,
      })
    )
  );
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(Effect.result(effect).pipe(Effect.provide(live)));
  /** Runs what reads the store itself, as the event's poll does. */
  const store = async <A, E>(
    effect: Effect.Effect<A, E, SqlClient.SqlClient>
  ) =>
    Result.getOrThrow(
      await run(
        effect.pipe(
          Effect.provide(
            Layer.effectDiscard(migrate).pipe(Layer.provideMerge(sqlClient({})))
          )
        )
      )
    );
  return {
    database: database.main,
    events,
    run,
    secretsTrouble,
    store,
    vault,
  };
};
