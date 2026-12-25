// An engine for the real SDK to connect to: a WebSocket server speaking the engine side of the
// worker protocol, enough for `layer()` to register, be invoked and send `engine::log::*` calls.
// It records those calls, lists the worker under the name it registered, as the engine does once
// `engine::workers::register` has run, and answers the engine's other functions with nothing.
// It can hold the name back until told, on each connection, and refuse `engine::workers::list`,
// as an engine whose RBAC denies it does.
import { randomUUID } from "node:crypto";
import { once } from "node:events";

import { Effect, Layer, Option, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import type { HttpClient } from "effect/http";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";

import { defineFunction, implement, layer, serve } from "../src/index.ts";
import { isRecord } from "../src/is-record.ts";

/** One `engine::log::*` call as the engine received it. */
export interface LogCall {
  readonly functionId: string;
  readonly payload: Record<string, unknown>;
}

/** What the SDK puts before each frame of spans on its telemetry socket. */
const SPANS = "OTLP";

const send = (socket: WebSocket | undefined, message: unknown) => {
  socket?.send(JSON.stringify(message));
};

const WORKER_ID = "worker-1";
const decodeId = Schema.decodeUnknownOption(Schema.String);
// What the stand-in reads of the SDK's `engine::workers::register` call.
const decodeRegister = Schema.decodeUnknownOption(
  Schema.Struct({ name: Schema.String })
);

export interface StandInOptions {
  /** List the worker without its name on each connection until `releaseName()`. */
  readonly withholdName?: boolean;
  /** Refuse `engine::workers::list` with `FORBIDDEN`. */
  readonly refuseList?: boolean;
}

export const engineStandIn = async (options: StandInOptions = {}) => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const logs: LogCall[] = [];
  /** Each batch of spans the SDK exported, as its JSON. */
  const spans: string[] = [];
  /** Every frame the SDK sent as telemetry, whatever it holds: spans, logs, metrics. */
  const telemetry: string[] = [];
  const registered = new Set<string>();
  const answers = new Map<string, (result: unknown) => void>();
  let worker: WebSocket | undefined;
  let workerName: string | undefined;
  /** Each `engine::workers::list` call, as the name the worker was listed under then. */
  const listed: (string | undefined)[] = [];
  /** Every other function the worker called, in order. */
  const called: string[] = [];
  let released = options.withholdName !== true;
  let connections = 0;

  // `engine::workers::list` lists the worker once it has registered its name, and was told to.
  const workerList = () => {
    const name = released ? workerName : undefined;
    listed.push(name);
    return {
      workers: name === undefined ? [] : [{ id: WORKER_ID, name }],
    };
  };

  const answer = (functionId: string) => {
    if (functionId === "engine::workers::list") {
      return options.refuseList === true
        ? { error: { code: "FORBIDDEN", message: "function not allowed" } }
        : { result: workerList() };
    }
    called.push(functionId);
    // The engine's other functions answer nothing.
    return { result: null };
  };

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
    } else if (functionId === "engine::workers::register") {
      workerName = Option.getOrUndefined(decodeRegister(message.data))?.name;
    } else if (type === "invokefunction" && typeof invocationId === "string") {
      send(worker, {
        invocation_id: invocationId,
        ...answer(Option.getOrElse(decodeId(functionId), () => "")),
        type: "invocationresult",
      });
    } else if (
      type === "invocationresult" &&
      typeof invocationId === "string"
    ) {
      answers.get(invocationId)?.(message.result ?? { error: message.error });
    }
  };

  server.on("connection", (socket, request) => {
    // Telemetry arrives on its own socket and is kept as sent, the spans once more by themselves.
    if (request.url?.startsWith("/otel") === true) {
      socket.on("message", (raw: Buffer) => {
        const frame = raw.toString();
        telemetry.push(frame);
        if (frame.startsWith(SPANS)) {
          spans.push(frame.slice(SPANS.length));
          handled.dispatchEvent(new Event("message"));
        }
      });
      return;
    }
    worker = socket;
    connections += 1;
    released = options.withholdName !== true;
    send(socket, {
      features: [
        "observe.v1",
        "observe.v2",
        "observe.capture",
        "local-dispatch.v1",
      ],
      type: "workerregistered",
      worker_id: WORKER_ID,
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
    /**
     * Invoke `functionId` on the worker, as the engine does, and wait for its result. `trace` is
     * the caller's trace context, which the engine passes on with the invocation.
     */
    invoke: async (functionId: string, data: unknown, trace?: CallerTrace) => {
      await when(() => registered.has(functionId));
      const invocationId = randomUUID();
      const result = Promise.withResolvers<unknown>();
      answers.set(invocationId, result.resolve);
      send(worker, {
        data,
        function_id: functionId,
        invocation_id: invocationId,
        type: "invokefunction",
        ...trace,
      });
      return await result.promise;
    },
    called,
    /** How many times the worker has connected. */
    connections: () => connections,
    /** Close the worker's connection, as an engine restart does; the SDK comes back. */
    drop: () => {
      worker?.terminate();
    },
    listed,
    logs,
    /** List the worker under its name from now on, on this connection. */
    releaseName: () => {
      released = true;
    },
    spans,
    telemetry,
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

/** A caller's trace context as the engine sends it with an invocation. */
export interface CallerTrace {
  readonly traceparent?: string;
  readonly baggage?: string;
}

/**
 * Run a worker on `layer()` against a fresh stand-in, invoke `stand-in::greet` once and return
 * its answer and the `engine::log::*` call its wide event became. `greeting` answers the call,
 * inside the running layer.
 */
export const greetThroughLayer = async (
  greeting: (name: string) => string = (name) => `Hi ${name}`
) => await answerThroughLayer((name) => Effect.sync(() => greeting(name)));

/** `greetThroughLayer`, answered by an Effect that runs in the handler, called with `trace`. */
export const answerThroughLayer = async (
  greeting: (
    name: string
  ) => Effect.Effect<string, never, HttpClient.HttpClient>,
  trace?: CallerTrace
) => {
  const engine = await engineStandIn();
  const served = serve(
    implement(greet, ({ name }) =>
      Effect.map(greeting(name), (text) => ({ greeting: text }))
    )
  ).pipe(
    // A worker builds its client as connect does; what it sends is up to the worker's layer.
    Layer.provide(FetchHttpClient.layer),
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
    const answer = await engine.invoke(greet.id, { name: "Ada" }, trace);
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
