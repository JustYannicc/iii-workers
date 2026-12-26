// iii's session-manager and storage, in memory, with the answers the real ones give (session-manager
// 1.7.4, storage 0.2.11): an attachment is looked up in the session named and nowhere else, its
// bytes are left out unless asked for, a failure of storage is JSON in the message, and a signed
// address takes no metadata.
import { Clock, Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import type { WideEvent } from "evlog";
import { call, CallFailed, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker, TestLayerOptions } from "iii-effect";

import { Bucket, bucket } from "../src/bucket.ts";
import { put } from "../src/contracts.ts";
import { sha256 } from "../src/note.ts";
import { putLive } from "../src/put.ts";
import { settings } from "../src/settings.ts";
import {
  copyObject,
  deleteObject,
  getAttachment,
  getSession,
  headObject,
  listObjects,
  presignUrl,
  tailOfMessages,
} from "../src/stock.ts";

export const CHAT = "s_mine";
export const OTHER_CHAT = "s_other";
export const BUCKET = "outgoing";
/** The mark the harness puts on every call it makes for an agent of `CHAT`. */
const FROM_CHAT = { __harness_session: CHAT };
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

/** An item of a chat's record, as session-manager answers it. */
type Said = (typeof tailOfMessages.output.Type)["messages"][number];

/** The agent's call as the harness writes it down before it makes it. */
export const asked = (attachment = "a_1", id = "call_1"): Said => ({
  message: {
    content: [
      { text: "I hand it on.", type: "text" },
      {
        arguments: {
          description: "Hand on the plan",
          function: put.id,
          payload: { from: { attachment } },
        },
        function_id: "agent_call",
        id,
        type: "function_call",
      },
    ],
    role: "assistant",
  },
});
/** What the harness writes down once a call has its answer. */
export const answered = (id = "call_1"): Said => ({
  message: {
    content: [{ text: "{}", type: "text" }],
    function_call_id: id,
    role: "function_result",
  },
});

interface Chat {
  /** Which harness runs it; absent when the record does not say. */
  readonly harness?: string;
  readonly said: readonly Said[];
}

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
  };
};
export type World = ReturnType<typeof world>;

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
        return {
          meta: chat.harness === undefined ? {} : { harness: chat.harness },
        };
      })
    ),
    implement(tailOfMessages, ({ session_id }) =>
      Effect.sync(() => ({ messages: at.chats.get(session_id)?.said ?? [] }))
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
  attachment = "a_1",
  metadata: Readonly<Record<string, string>> = FROM_CHAT
) => call(put, { from: { attachment } }, { metadata });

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
    attachment = "a_1",
    limits,
    metadata = FROM_CHAT,
    options,
  }: {
    readonly attachment?: string;
    readonly limits?: Partial<typeof LIMITS>;
    readonly metadata?: Readonly<Record<string, string>>;
    readonly options?: TestLayerOptions;
  } = {}
) => {
  const events: WideEvent[] = [];
  const result = await Effect.runPromise(
    Effect.result(oneCall(attachment, metadata)).pipe(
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
