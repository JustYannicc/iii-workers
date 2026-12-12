// An engine for the real SDK to connect to: a WebSocket server speaking the engine side of the
// worker protocol, enough for `layer()` to register, be invoked and send `engine::log::*` calls.
// It records those calls and answers the engine's other functions with nothing.
import { randomUUID } from "node:crypto";
import { once } from "node:events";

import { Effect, Layer, Schema } from "effect";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";

import { defineFunction, implement, layer, serve } from "../src/index.ts";
import { isRecord } from "../src/is-record.ts";

/** One `engine::log::*` call as the engine received it. */
export interface LogCall {
  readonly functionId: string;
  readonly payload: Record<string, unknown>;
}

const send = (socket: WebSocket | undefined, message: unknown) => {
  socket?.send(JSON.stringify(message));
};

export const engineStandIn = async () => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const logs: LogCall[] = [];
  const registered = new Set<string>();
  const answers = new Map<string, (result: unknown) => void>();
  let worker: WebSocket | undefined;
  // Fires after every message the stand-in handles, so a wait checks again only when something
  // it could be waiting for has arrived.
  const handled = new EventTarget();

  /** Wait until `ready()` holds, checking after each message; fail after `ms`. */
  const when = async (ready: () => boolean, ms = 5000) => {
    const signal = AbortSignal.timeout(ms);
    while (!ready()) {
      // oxlint-disable-next-line no-await-in-loop -- one message at a time
      await once(handled, "message", { signal });
    }
  };

  const onMessage = (raw: string) => {
    const message: unknown = JSON.parse(raw);
    if (!isRecord(message)) {
      return;
    }
    const {
      type,
      id,
      function_id: functionId,
      invocation_id: invocationId,
    } = message;
    if (type === "registerfunction" && typeof id === "string") {
      registered.add(id);
      send(worker, {
        id,
        local_dispatch: true,
        observers: [],
        revision: 1,
        type: "functionregistered",
      });
    } else if (
      type === "invokefunction" &&
      typeof functionId === "string" &&
      functionId.startsWith("engine::log::")
    ) {
      logs.push({
        functionId,
        payload: isRecord(message.data) ? message.data : {},
      });
    } else if (type === "invokefunction" && typeof invocationId === "string") {
      send(worker, {
        invocation_id: invocationId,
        result: null,
        type: "invocationresult",
      });
    } else if (
      type === "invocationresult" &&
      typeof invocationId === "string"
    ) {
      answers.get(invocationId)?.(message.result);
    }
  };

  server.on("connection", (socket, request) => {
    // Telemetry arrives on its own socket; nothing here reads it.
    if (request.url?.startsWith("/otel") === true) {
      return;
    }
    worker = socket;
    send(socket, {
      features: [
        "observe.v1",
        "observe.v2",
        "observe.capture",
        "local-dispatch.v1",
      ],
      type: "workerregistered",
      worker_id: "worker-1",
    });
    socket.on("message", (raw: Buffer) => {
      onMessage(raw.toString());
      handled.dispatchEvent(new Event("message"));
    });
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the engine stand-in has no port");
  }

  return {
    close: async () => {
      for (const client of server.clients) {
        client.terminate();
      }
      const closed = Promise.withResolvers<undefined>();
      server.close(() => {
        closed.resolve(undefined);
      });
      await closed.promise;
    },
    /** Invoke `functionId` on the worker, as the engine does, and wait for its result. */
    invoke: async (functionId: string, data: unknown) => {
      await when(() => registered.has(functionId));
      const invocationId = randomUUID();
      const result = Promise.withResolvers<unknown>();
      answers.set(invocationId, result.resolve);
      send(worker, {
        data,
        function_id: functionId,
        invocation_id: invocationId,
        type: "invokefunction",
      });
      return await result.promise;
    },
    logs,
    url: `ws://127.0.0.1:${address.port}`,
    when,
  };
};

/** The function whose wide event a log call carries. */
const functionOf = (call: LogCall) =>
  isRecord(call.payload.data) ? call.payload.data["iii.function"] : undefined;

const greet = defineFunction({
  description: "Greets.",
  id: "stand-in::greet",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.Struct({ greeting: Schema.String }),
});

/**
 * Run a worker on `layer()` against a fresh stand-in, invoke `stand-in::greet` once and return
 * its answer and the `engine::log::*` call its wide event became.
 */
export const greetThroughLayer = async () => {
  const engine = await engineStandIn();
  const served = serve(
    implement(greet, ({ name }) => Effect.succeed({ greeting: `Hi ${name}` }))
  ).pipe(
    Layer.provideMerge(
      layer({
        description: "The stand-in's worker.",
        name: "stand-in",
        shutdownGrace: 0,
        url: engine.url,
        version: "0.0.1",
      })
    )
  );
  const run = Effect.promise(async () => {
    const answer = await engine.invoke(greet.id, { name: "Ada" });
    await engine.when(() =>
      engine.logs.some((call) => functionOf(call) === greet.id)
    );
    return answer;
  });
  try {
    const answer = await Effect.runPromise(
      Effect.scoped(Effect.andThen(Layer.build(served), run))
    );
    const log = engine.logs.find((call) => functionOf(call) === greet.id);
    return { answer, log };
  } finally {
    await engine.close();
  }
};
