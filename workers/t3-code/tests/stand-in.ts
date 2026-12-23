// A stand-in for T3 Code's socket: a real WebSocket server on loopback that speaks T3's frames.
// What it sends was taken from a real T3 (protocol 2) working on made-up threads, cut to the
// fields that matter here plus a few the worker must ignore.
import { once } from "node:events";
import { createServer } from "node:http";

import { WebSocketServer } from "@effect/platform-node/NodeWS";
import type { WebSocket } from "@effect/platform-node/NodeWS";
import { Effect, Option, Schema } from "effect";

const RequestId = Schema.Union([Schema.String, Schema.Int]);
const Frame = Schema.fromJsonString(
  Schema.Struct({
    _tag: Schema.String,
    id: Schema.optionalKey(RequestId),
    payload: Schema.optionalKey(Schema.Unknown),
    tag: Schema.optionalKey(Schema.String),
  })
);
const readAddress = Schema.decodeUnknownSync(
  Schema.Struct({ port: Schema.Int })
);
const readFrame = Schema.decodeUnknownSync(Frame);

export const project = {
  archivedAt: null,
  autoPull: false,
  createdAt: "2026-12-23T11:59:14.373Z",
  defaultModelSelection: null,
  id: "p-demo",
  scripts: [],
  title: "demo",
  trackedFolders: [],
  updatedAt: "2026-12-23T11:59:14.373Z",
  workspaceRoot: "/work/demo",
};

export const thread = {
  activeRunId: null,
  archivedAt: null,
  branch: "main",
  createdAt: "2026-12-23T11:59:57.064Z",
  createdBy: "user",
  creationSource: "web",
  deletedAt: null,
  id: "th-1",
  itemCount: 4,
  lastVisitedAt: "2026-12-23T11:59:57.066Z",
  latestRunId: "run-1",
  lineage: {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: "th-1",
  },
  modelSelection: { instanceId: "devReplay", model: "multi-turn" },
  pendingRuntimeRequest: null,
  projectId: "p-demo",
  runtimeMode: "full-access",
  settledAt: null,
  settledOverride: null,
  status: "completed",
  title: "First thread",
  updatedAt: "2026-12-23T11:59:59.018Z",
  worktreePath: null,
};

export const snapshot = (
  projects: readonly Schema.Json[],
  threads: readonly Schema.Json[]
) => ({
  kind: "snapshot",
  snapshot: {
    archivedThreads: [],
    projects,
    schemaVersion: 2,
    snapshotSequence: 36,
    threads,
  },
});

export interface Asked {
  readonly payload: unknown;
  readonly tag: string;
}

/** What T3 answers one request: values of a stream, or the end of a call. */
export type Answer = (
  asked: Asked
) =>
  | { readonly breaks: "answer" | "socket" }
  | { readonly fail: Schema.Json }
  | { readonly stream: readonly Schema.Json[] }
  | { readonly value: Schema.Json };

export const usual: Answer = ({ tag }) =>
  tag === "orchestration.subscribeShell"
    ? {
        stream: [
          snapshot([project], [thread]),
          { kind: "synchronized" },
          // T3 reads a folder's repository again: one project, and no thread.
          {
            ...snapshot([{ ...project, title: "demo, renamed" }], []),
            resolvedRepositoryIdentityRoots: ["/work/demo"],
          },
        ],
      }
    : { value: { resumed: false, threadId: "th-new" } };

/** A T3 on a loopback port that takes `token` only, stopped when the scope closes. */
export const standIn = (options: {
  readonly answer?: Answer;
  readonly token: () => string;
}) =>
  Effect.gen(function* serveT3() {
    const asked: Asked[] = [];
    const sockets = new Map<WebSocket, typeof RequestId.Type | null>();
    /** The open streams of single threads, by the thread's id. */
    const threads = new Map<
      string,
      { readonly requestId: typeof RequestId.Type; readonly ws: WebSocket }
    >();
    const readThreadId = Schema.decodeUnknownOption(
      Schema.Struct({ threadId: Schema.String })
    );
    const http = createServer();
    const server = new WebSocketServer({ noServer: true });
    http.on("upgrade", (request, socket, head) => {
      if (request.headers.authorization !== `Bearer ${options.token()}`) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      server.handleUpgrade(request, socket, head, (ws) => {
        sockets.set(ws, null);
        const send = (frame: Schema.Json) => {
          ws.send(JSON.stringify(frame));
        };
        ws.on("close", () => {
          sockets.delete(ws);
        });
        ws.on("message", (data) => {
          const frame = readFrame(
            Buffer.isBuffer(data) ? data.toString("utf-8") : ""
          );
          if (frame._tag === "Ping") {
            send({ _tag: "Pong" });
          }
          const requestId = frame.id;
          if (
            frame._tag !== "Request" ||
            frame.tag === undefined ||
            requestId === undefined
          ) {
            return;
          }
          const one = { payload: frame.payload, tag: frame.tag };
          asked.push(one);
          const answer = (options.answer ?? usual)(one);
          if ("breaks" in answer) {
            if (answer.breaks === "socket") {
              ws.terminate();
              return;
            }
            // T3 reports a defect of its own as the end of the call, on an open connection.
            send({
              _tag: "Exit",
              exit: {
                _tag: "Failure",
                cause: [{ _tag: "Die", defect: "something broke" }],
              },
              requestId,
            });
            return;
          }
          if ("stream" in answer) {
            const single = readThreadId(frame.payload);
            if (Option.isSome(single)) {
              threads.set(single.value.threadId, { requestId, ws });
            } else {
              sockets.set(ws, requestId);
            }
            for (const value of answer.stream) {
              send({ _tag: "Chunk", requestId, values: [value] });
            }
            return;
          }
          send({
            _tag: "Exit",
            exit:
              "fail" in answer
                ? {
                    _tag: "Failure",
                    cause: [{ _tag: "Fail", error: answer.fail }],
                  }
                : { _tag: "Success", value: answer.value },
            requestId,
          });
        });
      });
    });
    yield* Effect.acquireRelease(
      Effect.promise(async () => {
        http.listen(0, "127.0.0.1");
        await once(http, "listening");
      }),
      () =>
        Effect.promise(async () => {
          for (const ws of sockets.keys()) {
            ws.terminate();
          }
          http.close();
          await once(http, "close");
        })
    );
    const { port } = readAddress(http.address());
    return {
      asked,
      /** T3 goes away: every connection ends, as on its restart. */
      drop: () => {
        for (const ws of sockets.keys()) {
          ws.terminate();
        }
      },
      /** T3 sends one more change of its list on every open connection. */
      send: (value: Schema.Json) => {
        for (const [ws, requestId] of sockets) {
          ws.send(
            JSON.stringify({ _tag: "Chunk", requestId, values: [value] })
          );
        }
      },
      /** T3 sends an event of one thread, or `item` as it is, to whoever follows it. */
      sendTo: (threadId: string, event: Schema.Json, item?: Schema.Json) => {
        const open = threads.get(threadId);
        open?.ws.send(
          JSON.stringify({
            _tag: "Chunk",
            requestId: open.requestId,
            values: [item ?? { event, kind: "event", sequence: 50 }],
          })
        );
      },
      url: `http://127.0.0.1:${port}`,
    };
  });
