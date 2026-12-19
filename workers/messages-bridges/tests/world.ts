// The worker against stand-ins of everything around it: a homeserver and a WhatsApp bridge's
// provisioning API on loopback (homeserver.ts, bridge.ts), iii's secrets worker, iii's state in
// memory, and the hub's messages::backends::deliver. Each run builds the worker afresh over the
// same state, as a restart does; `caller` names the worker a call comes from.
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  call,
  defineFunction,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateGet } from "iii-effect/state";
import { deliver, NotRaised } from "messages/backend";
import type { BackendEvent } from "messages/backend";
import { onTestFinished } from "vitest";

import type { MachineEnvironment } from "../src/environment.ts";
import { functions } from "../src/functions.ts";
import { Machine } from "../src/machine.ts";
import { KEY, SCOPE } from "../src/raising.ts";
import { Followed } from "../src/record.ts";
import { settings } from "../src/settings.ts";
import { bridge } from "./bridge.ts";
import { homeserver, USER } from "./homeserver.ts";

export const MATRIX_TOKEN = "hs-token-never-logged";
export const BRIDGE_SECRET = "bridge-secret-never-logged";

const resolve = defineFunction({
  description: "Stand-in for iii's secrets worker.",
  id: "secrets::resolve",
  input: Schema.Struct({ ref: Schema.String }),
  output: Schema.Struct({ name: Schema.String, value: Schema.String }),
});
const VALUES = new Map([
  ["secret://MATRIX_TOKEN", MATRIX_TOKEN],
  ["secret://WA_PROVISIONING", BRIDGE_SECRET],
]);
const secrets = implement(resolve, ({ ref }) =>
  Effect.succeed({ name: ref, value: VALUES.get(ref) ?? "" })
);

const serving = (
  handle: (
    request: IncomingMessage,
    raw: Buffer,
    response: ServerResponse
  ) => Promise<void> | void
) =>
  createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      void handle(request, Buffer.concat(chunks), response);
    });
  });

const listen = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  onTestFinished(async () => {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  });
  return address !== null && address instanceof Object && "port" in address
    ? `http://127.0.0.1:${address.port}`
    : "";
};

type Event = typeof BackendEvent.Type;

export const world = async (
  given: {
    readonly secondBridge?: boolean;
    readonly raiseAttempts?: number;
    readonly hub?: "takes" | "refuses";
    /** The environment is incomplete: why, as the machine says it. */
    readonly unset?: string;
    /** The token the homeserver takes, when not the one iii's secrets hand the worker. */
    readonly accepts?: string;
  } = {}
) => {
  const hs = homeserver(given.accepts ?? MATRIX_TOKEN);
  const wa = bridge(BRIDGE_SECRET);
  const whatsapp = {
    network: "whatsapp",
    secret: "secret://WA_PROVISIONING",
    url: await listen(serving(wa.handle)),
  };
  // A second network's bridge, for a worker with more than one: nothing answers there.
  const second = {
    network: "signal",
    secret: "secret://SIGNAL",
    url: "http://127.0.0.1:9",
  };
  const complete: MachineEnvironment = {
    bridges: given.secondBridge === true ? [whatsapp, second] : [whatsapp],
    homeserver: await listen(serving(hs.handle)),
    token: "secret://MATRIX_TOKEN",
    user: USER,
  };
  const machine: MachineEnvironment =
    given.unset === undefined ? complete : { ...complete, unset: given.unset };
  const state = memoryState();
  const events: WideEvent[] = [];
  const handed: Event[] = [];
  const hub = { answer: given.hub ?? "takes" };
  /** The tries the record held for each event as the hub was asked to take it. */
  const claimed: number[] = [];
  const standInHub = implement(deliver, ({ event }) =>
    Effect.gen(function* answering() {
      const stored = yield* call(stateGet, { key: KEY, scope: SCOPE }).pipe(
        Effect.orDie
      );
      const now = Schema.decodeUnknownOption(Followed)(stored);
      if (now._tag === "Some") {
        claimed.push(
          ...now.value.waiting
            .filter((each) => each.event_id === event.event_id)
            .map((each) => each.attempts)
        );
      }
      return yield* answerAs(event);
    })
  );
  const answerAs = (event: Event) => {
    if (hub.answer === "refuses") {
      return Effect.fail(
        new NotRaised({
          code: "function_not_found",
          event_id: event.event_id,
          landed: "no",
          reason: "the engine has no messages::on-message",
        })
      );
    }
    handed.push(event);
    return Effect.succeed({ event_id: `bridges:${event.event_id}` });
  };
  const layerFor = (caller: string) =>
    serve(...functions, secrets, standInHub).pipe(
      Layer.provide(
        settings.of({
          events: false,
          mostAttachmentMegabytes: 1,
          mostWaiting: 100,
          raiseAttempts: given.raiseAttempts ?? 3,
          raisesPerLook: 25,
          retrySeconds: 15,
          stepWaitSeconds: 1,
          syncSeconds: 1,
        })
      ),
      Layer.provide(Layer.succeed(Machine, machine)),
      Layer.provideMerge(
        testLayer({
          caller: { worker: caller },
          onEvent: (event) => {
            events.push(event);
          },
          state,
        })
      )
    );
  /** Runs `effect` on a fresh worker, as a call from `caller` (the hub, unless said). */
  const run = async <A, E>(
    effect: Effect.Effect<A, E, IIIWorker>,
    caller = "messages"
  ) =>
    await Effect.runPromise(
      Effect.result(effect.pipe(Effect.provide(layerFor(caller))))
    );
  return { claimed, events, handed, hs, hub, machine, run, state, wa };
};

export type World = Awaited<ReturnType<typeof world>>;
