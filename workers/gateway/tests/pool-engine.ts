// The pool's engine as Gateway sees it, for the real SDK to connect to: it says who is connected
// where, as `engine::workers::list` and `engine::workers::info` do, and calls Gateway's functions
// for one of those connections, stamped with its id and name as the engine stamps a call. Every
// other function of the pool is absent.
import { randomUUID } from "node:crypto";
import { once } from "node:events";

import { Option, Predicate, Schema } from "effect";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";

export interface Connection {
  readonly id: string;
  readonly name: string;
  readonly namespace: string;
  /** A console's tab gives no process id, and the engine's list leaves it out. */
  readonly pid?: number;
}

/** What the page sends its functions. */
export interface PageInput {
  readonly days?: number;
  readonly teamSizes?: readonly number[];
}

const GATEWAY = "connection-gateway";

// What the stand-in reads of the SDK's frames.
const Frame = Schema.Union([
  Schema.Struct({
    id: Schema.String,
    type: Schema.Literal("registerfunction"),
  }),
  Schema.Struct({
    data: Schema.optional(Schema.Unknown),
    function_id: Schema.String,
    invocation_id: Schema.optional(Schema.NullOr(Schema.NonEmptyString)),
    type: Schema.Literal("invokefunction"),
  }),
  Schema.Struct({
    error: Schema.optional(
      Schema.NullOr(Schema.Struct({ message: Schema.String }))
    ),
    invocation_id: Schema.String,
    result: Schema.optional(Schema.Unknown),
    type: Schema.Literal("invocationresult"),
  }),
]);
const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(Frame));
type Invoke = Extract<typeof Frame.Type, { type: "invokefunction" }>;
type Answer = Extract<typeof Frame.Type, { type: "invocationresult" }>;
const decodeWho = Schema.decodeUnknownOption(
  Schema.Struct({ name: Schema.String, namespace: Schema.String })
);
// How iii-effect sends a refusal by a contract's `callers`.
const decodeRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ error: Schema.Struct({ code: Schema.Literal("denied") }) })
  )
);

export const poolEngine = async (connections: readonly Connection[]) => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  if (address === null || Predicate.isString(address)) {
    throw new Error("the pool's engine has no port");
  }
  const everyone: Connection[] = [
    { id: GATEWAY, name: "gateway", namespace: "default", pid: 1 },
    ...connections,
  ];
  const answers = new Map<string, (answer: Answer) => void>();
  /** The pool's functions Gateway asked for. */
  const sources = new Set<string>();
  let gateway: WebSocket | undefined;

  const answer = ({ data, function_id: functionId }: Invoke) => {
    if (functionId === "engine::workers::list") {
      return {
        result: { workers: everyone.filter(({ pid }) => pid !== undefined) },
      };
    }
    if (functionId === "engine::workers::info") {
      const who = Option.getOrUndefined(decodeWho(data));
      const worker = everyone.find(
        ({ name, namespace }) =>
          name === who?.name && namespace === who.namespace
      );
      return worker === undefined
        ? { error: { code: "NOT_FOUND", message: "no such worker" } }
        : { result: { functions: [], observers: [], worker } };
    }
    if (functionId.startsWith("engine::")) {
      return { result: null };
    }
    sources.add(functionId);
    return {
      error: { code: "function_not_found", message: "not in this pool" },
    };
  };

  const onFrame = (socket: WebSocket, frame: typeof Frame.Type) => {
    if (frame.type === "registerfunction") {
      socket.send(
        JSON.stringify({
          id: frame.id,
          local_dispatch: true,
          observers: [],
          revision: 1,
          type: "functionregistered",
        })
      );
    } else if (frame.type === "invocationresult") {
      answers.get(frame.invocation_id)?.(frame);
    } else if (Predicate.isNotNullish(frame.invocation_id)) {
      socket.send(
        JSON.stringify({
          ...answer(frame),
          invocation_id: frame.invocation_id,
          type: "invocationresult",
        })
      );
    }
  };

  server.on("connection", (socket, request) => {
    if (request.url?.startsWith("/otel") === true) {
      return;
    }
    gateway = socket;
    socket.on("message", (raw: Buffer) => {
      Option.map(decodeFrame(raw.toString()), (frame) => {
        onFrame(socket, frame);
      });
    });
    socket.send(
      JSON.stringify({
        features: ["observe.v1", "observe.v2", "local-dispatch.v1"],
        type: "workerregistered",
        worker_id: GATEWAY,
      })
    );
  });

  return {
    /** Whether Gateway refuses `caller` this function because of who calls. */
    refuses: async (
      caller: Pick<Connection, "id" | "name">,
      functionId: string,
      data: PageInput
    ) => {
      const invocationId = randomUUID();
      const answered = Promise.withResolvers<Answer>();
      answers.set(invocationId, answered.resolve);
      gateway?.send(
        JSON.stringify({
          caller: { worker_id: caller.id, worker_name: caller.name },
          data,
          function_id: functionId,
          invocation_id: invocationId,
          type: "invokefunction",
        })
      );
      const { error } = await answered.promise;
      return Option.isSome(decodeRefusal(error?.message));
    },
    close: async () => {
      for (const client of server.clients) {
        client.terminate();
      }
      server.close();
      await once(server, "close");
    },
    sources,
    url: `ws://127.0.0.1:${address.port}`,
  };
};
