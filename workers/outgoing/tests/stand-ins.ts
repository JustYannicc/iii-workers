// iii's session-manager and storage, in memory, with the answers the real ones give (session-manager
// 1.7.4, storage 0.2.11): an attachment is looked up in the session named and nowhere else, its
// bytes are left out unless asked for, a failure of storage is JSON in the message, and a signed
// address takes no metadata.
import { Clock, Effect, Layer } from "effect";
import type { Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import type { WideEvent } from "evlog";
import { call, CallFailed, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker, TestLayerOptions } from "iii-effect";
import {
  deleteObject,
  headObject,
  listObjects,
  presignUrl,
} from "iii-effect-adapters/storage";

import { Bucket, bucket } from "../src/bucket.ts";
import { put } from "../src/contracts.ts";
import type { From } from "../src/contracts.ts";
import { sha256 } from "../src/note.ts";
import { putLive } from "../src/put.ts";
import { settings } from "../src/settings.ts";
import {
  copyObject,
  getAttachment,
  getSession,
  listDownloads,
  listTabs,
  readDownload,
  tailOfMessages,
  takeScreenshot,
  wholeMessages,
} from "../src/stock.ts";

export const CHAT = "s_mine";
export const OTHER_CHAT = "s_other";
export const BUCKET = "outgoing";
/** The mark the harness puts on every call it makes for an agent of `CHAT`. */
const FROM_CHAT = { __harness_session: CHAT };
const AN_ATTACHMENT: From = { attachment: "a_1" };
const LISTENER = "http://127.0.0.1:49200/";

interface Attached {
  readonly bytes: Uint8Array;
  readonly created_at: number;
  readonly id: string;
  readonly mime: string;
  readonly name: string;
  readonly session: string;
  /** What session-manager says of it, where a test makes that differ from the bytes. */
  readonly said?: { readonly sha256?: string; readonly size?: number };
}

interface Stored {
  bytes: Uint8Array;
  contentType: string;
  lastModified: string;
  metadata: Readonly<Record<string, string>>;
}

export const attached = (over: Partial<Attached> = {}): Attached => ({
  bytes: new TextEncoder().encode("%PDF-1.7 the plan"),
  created_at: Date.parse("2026-12-26T09:00:00Z"),
  id: "a_1",
  mime: "application/pdf",
  name: "plan.pdf",
  session: CHAT,
  ...over,
});

/** An entry of a chat's record, as session-manager answers it. */
export type Entry = (typeof tailOfMessages.output.Type)["messages"][number];
type Message = NonNullable<Entry["message"]>;

/** When the chats of these tests began, and what a test counts its steps from. */
export const BEGAN = Date.parse("2026-12-26T08:00:00Z");

let entries = 0;
/** A message in the record, `after` milliseconds from the chat's beginning. */
export const entry = (
  message: Omit<Message, "timestamp">,
  after = 1000
): Entry => {
  entries += 1;
  return {
    entry_id: `e_${entries}`,
    message: { ...message, timestamp: BEGAN + after },
  };
};

/** A call of the agent as the harness writes it down before it makes it. */
export const called = (
  id: string,
  function_id: string,
  payload: Schema.Json,
  after?: number
): Entry =>
  entry(
    {
      content: [
        { text: "I do it now.", type: "text" },
        {
          arguments: {
            description: "What it is for",
            function: function_id,
            payload,
          },
          function_id: "agent_call",
          id,
          type: "function_call",
        },
      ],
      role: "assistant",
    },
    after
  );

/** The agent's call of this function for an attachment. */
export const asked = (attachment = "a_1", id = "call_1"): Entry =>
  called(id, put.id, { from: { attachment } });

/** What the harness writes down once a call has its answer. */
export const answered = (
  id = "call_1",
  details: Schema.Json = null,
  after?: number,
  of: string = put.id
): Entry =>
  entry(
    {
      content: [{ text: "{}", type: "text" }],
      details,
      function_call_id: id,
      function_id: of,
      is_error: false,
      role: "function_result",
    },
    after
  );

interface Chat {
  /** Which harness runs it; absent when the record does not say. */
  readonly harness?: string;
  readonly said: readonly Entry[];
  /** When its record began, the chats' beginning unless a test says otherwise. */
  readonly since?: number;
}

type Tab = (typeof listTabs.output.Type)["sessions"][number];
type Downloaded = (typeof listDownloads.output.Type)["downloads"][number];

/** A tab an agent opened, as the browser lists it. */
export const tabOf = (over: Partial<Tab> = {}): Tab => ({
  agents: "use",
  agents_changed: false,
  created_ms: BEGAN + 2500,
  handoffs: [],
  session_id: "b7",
  url: "https://example.org/plan?key=1#top",
  ...over,
});

const listed = (downloads: readonly Downloaded[]) => downloads;
const open = (tabs: readonly Tab[]) => tabs;

export const PICTURE = new TextEncoder().encode("a picture of the plan");
export const DOWNLOADED = new TextEncoder().encode("the plan as a file");

export const world = (files: readonly Attached[] = [attached()]) => {
  /** The chats by session, each with its agent's call open unless a test says otherwise. */
  const chats = new Map<string, Chat>(
    [CHAT, OTHER_CHAT].map((session) => [
      session,
      { harness: "iii", said: [asked()] },
    ])
  );
  const objects = new Map<string, Stored>();
  const reads: { readonly id: string; readonly withData: boolean }[] = [];
  return {
    asked: reads,
    chats,
    files,
    objects,
    /** How many objects storage lists at a time, at most. */
    pageSize: 1000,
    /** Runs right after storage copied a file: another worker writing to the same key. */
    onCopied: (_key: string): void => undefined,
    /** Runs right after the browser took a picture or read a download. */
    onRead: (): void => undefined,
    /** The browser's tabs, downloads and what it says of a picture. */
    browser: {
      downloads: listed([
        {
          file_name: "plan.pdf",
          guid: "0f8e-1",
          received_bytes: DOWNLOADED.byteLength,
          started_ms: BEGAN + 2700,
          state: "completed",
          url: "https://files.example.org/plan.pdf?signed=1",
        },
      ]),
      picture: {
        mime: "image/jpeg",
        url: "https://example.org/plan?key=1#top",
      },
      tabs: open([tabOf()]),
    },
    /** How often a page of the record was read. */
    pages: 0,
  };
};
export type World = ReturnType<typeof world>;

/**
 * An entry as session-manager gives it in a page: the last message with calls and its answers are
 * whole, and of the others a call keeps the function's name and an answer the call's id.
 */
const cutShort = (page: readonly Entry[]) => {
  const last = page.findLast(({ message }) => message?.role === "assistant");
  return (each: Entry): Entry => {
    if (each === last || each.message === undefined) {
      return each;
    }
    const { message } = each;
    if (message.role === "function_result") {
      return page.indexOf(each) > page.indexOf(last ?? each)
        ? each
        : { ...each, message: { ...message, content: [], details: null } };
    }
    return each;
  };
};

const metaOf = (file: Attached) => ({
  attachment_id: file.id,
  created_at: file.created_at,
  mime: file.mime,
  name: file.name,
  session_id: file.session,
  sha256: file.said?.sha256 ?? sha256(file.bytes),
  size: file.said?.size ?? file.bytes.byteLength,
});

const now = Clock.currentTimeMillis.pipe(
  Effect.map((at) => new Date(at).toISOString())
);

const workers = (at: World) =>
  serve(
    implement(getSession, ({ session_id }) =>
      Effect.sync(() => {
        const chat = at.chats.get(session_id);
        if (chat === undefined) {
          return null;
        }
        const created_at = chat.since ?? BEGAN;
        return {
          meta:
            chat.harness === undefined
              ? { created_at }
              : { created_at, harness: chat.harness },
        };
      })
    ),
    implement(tailOfMessages, ({ before_entry_id, limit, session_id }) =>
      Effect.sync(() => {
        at.pages += 1;
        const said = at.chats.get(session_id)?.said ?? [];
        const end =
          before_entry_id === undefined
            ? said.length
            : said.findIndex(({ entry_id }) => entry_id === before_entry_id);
        const start = Math.max(0, end - limit);
        const page = said.slice(start, end);
        const rest = {
          has_more: start > 0,
          messages: page.map(cutShort(page)),
        };
        const [oldest] = page;
        return oldest === undefined
          ? rest
          : { ...rest, oldest_entry_id: oldest.entry_id };
      })
    ),
    implement(wholeMessages, ({ entry_ids, session_id }) =>
      Effect.sync(() => ({
        messages: (at.chats.get(session_id)?.said ?? []).filter(
          ({ entry_id }) => entry_ids.includes(entry_id)
        ),
      }))
    ),
    implement(listTabs, () =>
      Effect.sync(() => ({ sessions: at.browser.tabs }))
    ),
    implement(takeScreenshot, ({ session_id }) =>
      Effect.sync(() => {
        const { mime, url } = at.browser.picture;
        at.onRead();
        return {
          content: [
            {
              data: Buffer.from(PICTURE).toString("base64"),
              mime,
              type: "image",
            },
            { type: "text" },
          ],
          details: { session_id, url },
        };
      })
    ),
    implement(listDownloads, () =>
      Effect.sync(() => ({ downloads: at.browser.downloads }))
    ),
    implement(readDownload, () =>
      Effect.sync(() => {
        at.onRead();
        return {
          data: Buffer.from(DOWNLOADED).toString("base64"),
        };
      })
    ),
    implement(getAttachment, ({ attachment_id, include_data, session_id }) =>
      Effect.sync(() => {
        at.asked.push({ id: attachment_id, withData: include_data });
        const file = at.files.find(
          ({ id, session }) => id === attachment_id && session === session_id
        );
        return file === undefined
          ? null
          : {
              attachment: metaOf(file),
              data: include_data
                ? Buffer.from(file.bytes).toString("base64")
                : null,
            };
      })
    ),
    implement(listObjects, ({ cursor, limit, prefix }) =>
      Effect.sync(() => {
        const found = [...at.objects].flatMap(([key, object]) =>
          key.startsWith(prefix)
            ? [
                {
                  key,
                  last_modified: object.lastModified,
                  size: object.bytes.byteLength,
                },
              ]
            : []
        );
        const start = Number(cursor ?? 0);
        const end = start + Math.min(limit, at.pageSize);
        return {
          next_cursor: end < found.length ? String(end) : null,
          objects: found.slice(start, end),
        };
      })
    ),
    implement(presignUrl, ({ key, method }) =>
      Effect.succeed({
        expires_at: "2026-12-26T09:05:00Z",
        url: `${LISTENER}${key}?signed=${method}`,
      })
    ),
    implement(copyObject, ({ content_type, key, metadata, source_key }) =>
      Effect.gen(function* copying() {
        const source = at.objects.get(source_key);
        if (source === undefined) {
          return yield* Effect.die(new Error("OBJECT_NOT_FOUND"));
        }
        at.objects.set(key, {
          bytes: source.bytes,
          contentType: content_type,
          lastModified: yield* now,
          metadata,
        });
        at.onCopied(key);
        return { size: source.bytes.byteLength };
      })
    ),
    implement(headObject, ({ key }) =>
      Effect.gen(function* looking() {
        const object = at.objects.get(key);
        if (object === undefined) {
          return yield* Effect.die(new Error("OBJECT_NOT_FOUND"));
        }
        const known = {
          content_type: object.contentType,
          etag: "e1",
          last_modified: object.lastModified,
          size: object.bytes.byteLength,
        };
        // Storage leaves the field out for an object without metadata.
        return Object.keys(object.metadata).length === 0
          ? known
          : { ...known, metadata: object.metadata };
      })
    ),
    implement(deleteObject, ({ key }) =>
      Effect.sync(() => ({ deleted: at.objects.delete(key) }))
    )
  );

/** Storage's own listener, which takes and gives the bytes at a signed address. */
const listener = (at: World) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) =>
      Effect.gen(function* answering() {
        const key = url.pathname.slice(1);
        const answer = (body: Uint8Array<ArrayBuffer> | null, status: number) =>
          HttpClientResponse.fromWeb(request, new Response(body, { status }));
        if (url.searchParams.get("signed") !== request.method) {
          return answer(null, 401);
        }
        if (request.method === "PUT") {
          if (request.body._tag !== "Uint8Array") {
            return answer(null, 400);
          }
          at.objects.set(key, {
            bytes: request.body.body,
            contentType: request.body.contentType,
            lastModified: yield* now,
            metadata: {},
          });
          return answer(null, 200);
        }
        const object = at.objects.get(key);
        return object === undefined
          ? answer(null, 404)
          : answer(new Uint8Array(object.bytes), 200);
      })
    )
  );

export const LIMITS = {
  keepHours: 24,
  maxBucketMb: 10,
  maxChatMb: 4,
  maxFileMb: 2,
};

/** Storage's failure as it reaches a caller. */
export const storageSays = (functionId: string, code: string) =>
  new CallFailed({
    code: "invocation_failed",
    functionId,
    message: `handler failed: {"code":"${code}","bucket":"${BUCKET}"}`,
  });

/** The settings as if a person had stored them. */
export const limited = (limits: Partial<typeof LIMITS> = {}) =>
  settings.of({ ...LIMITS, ...limits });

/** The harness's call of outgoing::put for an agent of `CHAT`. */
export const oneCall = (
  from: From = AN_ATTACHMENT,
  metadata: Readonly<Record<string, string>> = FROM_CHAT
) => call(put, { from }, { metadata });

export const layerOf = (
  at: World,
  options: TestLayerOptions = {},
  limits: Layer.Layer<
    Layer.Success<typeof settings.layer>,
    never,
    IIIWorker
  > = limited()
) =>
  Layer.mergeAll(serve(putLive), workers(at)).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        listener(at),
        limits,
        Layer.succeed(Bucket, bucket(BUCKET))
      )
    ),
    Layer.provideMerge(
      testLayer({ caller: { worker: "harness" }, name: "outgoing", ...options })
    )
  );

/** One call of outgoing::put, as the harness makes it for an agent of `CHAT` unless told otherwise. */
export const putAs = async (
  at: World,
  {
    from,
    limits,
    metadata = FROM_CHAT,
    options,
  }: {
    readonly from?: From;
    readonly limits?: Partial<typeof LIMITS>;
    readonly metadata?: Readonly<Record<string, string>>;
    readonly options?: TestLayerOptions;
  } = {}
) => {
  const events: WideEvent[] = [];
  const result = await Effect.runPromise(
    Effect.result(oneCall(from, metadata)).pipe(
      Effect.provide(
        layerOf(
          at,
          {
            ...options,
            onEvent: (event) => {
              events.push(event);
            },
          },
          limited(limits)
        )
      )
    )
  );
  return { events, result };
};
