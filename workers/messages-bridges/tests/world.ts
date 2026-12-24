// The worker against stand-ins of everything around it: a homeserver and a WhatsApp bridge's
// provisioning API on loopback (homeserver.ts, bridge.ts), iii's secrets worker, iii's state in
// memory, and the hub's messages::backends::deliver. Each run builds the worker afresh over the
// same state, as a restart does; `caller` names the worker a call comes from.
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import { reportAccount } from "connect/contracts";
import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import {
  call,
  defineFunction,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import { stateGet, stateSet, stateSwap, stateTake } from "iii-effect/state";
import { deliver, NotRaised } from "messages/backend";
import type { BackendEvent } from "messages/backend";
import { onTestFinished } from "vitest";

import * as c from "../src/contracts.ts";
import type { MachineEnvironment } from "../src/environment.ts";
import { functions } from "../src/functions.ts";
import { Machine } from "../src/machine.ts";
import { KEY, SCOPE } from "../src/raising.ts";
import { Followed } from "../src/record.ts";
import { settings } from "../src/settings.ts";
import { bridge, LOGIN } from "./bridge.ts";
import { homeserver, USER } from "./homeserver.ts";
import type { Timer } from "./homeserver.ts";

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
  ["secret://SIGNAL", BRIDGE_SECRET],
]);
export const secrets = implement(resolve, ({ ref }) =>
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

/** A bridge that takes each request and never answers it: the request is kept, not served. */
const stalledRequests: ServerResponse[] = [];
const keepWaiting = (
  _request: IncomingMessage,
  _raw: Buffer,
  response: ServerResponse
) => {
  stalledRequests.push(response);
};

export const world = async (
  given: {
    /** A second bridge: true refuses connections, stalled never answers, or serve a handler. */
    readonly secondBridge?: boolean | "stalled" | Parameters<typeof serving>[0];
    /** The network the second bridge carries; Signal when not given. */
    readonly secondNetwork?: string;
    readonly raiseAttempts?: number;
    readonly hub?: "takes" | "refuses";
    /** How the homeserver's held syncs run out; its own timer when not given. */
    readonly timer?: Timer;
    /** Settings in place of the usual test ones. */
    readonly settings?: Partial<Parameters<typeof settings.of>[0]>;
    /** The environment is incomplete: why, as the machine says it. */
    readonly unset?: string;
    /** The token the homeserver takes, when not the one iii's secrets hand the worker. */
    readonly accepts?: string;
    /** The login the homeserver's own rooms name as their receiver: a bridge with split portals. */
    readonly receiver?: string;
    /** Leaves the bridge's invitations unanswered: the worker has not looked yet. */
    readonly invited?: boolean;
  } = {}
) => {
  const hs = homeserver(given.accepts ?? MATRIX_TOKEN, {
    receiver: given.receiver,
    timer: given.timer,
  });
  const wa = bridge(BRIDGE_SECRET);
  const whatsapp = {
    network: "whatsapp",
    secret: "secret://WA_PROVISIONING",
    url: await listen(serving(wa.handle)),
  };
  const handler =
    given.secondBridge === "stalled" ? keepWaiting : given.secondBridge;
  const second = {
    network: given.secondNetwork ?? "signal",
    secret: "secret://SIGNAL",
    url:
      handler === undefined || handler === false || handler === true
        ? "http://127.0.0.1:9"
        : await listen(serving(handler)),
  };
  const complete: MachineEnvironment = {
    bridges:
      given.secondBridge === undefined || given.secondBridge === false
        ? [whatsapp]
        : [whatsapp, second],
    homeserver: await listen(serving(hs.handle)),
    token: "secret://MATRIX_TOKEN",
    user: USER,
  };
  const machine: MachineEnvironment =
    given.unset === undefined ? complete : { ...complete, unset: given.unset };
  /** The machine as this process holds it: what the worker keeps in memory goes with it. */
  const running = { machine };
  const memory = memoryState();
  /** State functions that fail while named here, as iii's state worker not answering. */
  const stateDown = new Set<string>();
  /** While `on`, each compare-and-set waits until the test lets it go (`letSwapsGo`). */
  const holdSwaps = { on: false };
  /** While `on`, each take (a name forgotten) waits the same way, among `heldSwaps`. */
  const holdTakes = { on: false };
  const heldSwaps: (() => void)[] = [];
  const letSwapsGo = () => {
    for (const release of heldSwaps.splice(0)) {
      release();
    }
  };
  const state: typeof memory = (id, payload) =>
    stateDown.has(id) ? undefined : memory(id, payload);
  const events: WideEvent[] = [];
  const handed: Event[] = [];
  const hub = { answer: given.hub ?? "takes" };
  /** The tries the record held for each event as the hub was asked to take it. */
  const claimed: number[] = [];
  /** What connect was told of each account's health, in order. */
  const reports: (typeof reportAccount.input.Type)[] = [];
  /** What connect waits for before it answers a report it has taken. */
  const reportWait = { until: Promise.resolve(undefined) };
  const standInConnect = implement(reportAccount, (report) =>
    Effect.promise(async () => {
      reports.push(report);
      await reportWait.until;
      return {
        account: report.account,
        connected_at: "2026-12-01T10:00:00.000Z",
        default: false,
        identity: { id: LOGIN, name: "kept" },
        labels: [],
        scopes: [],
        service: report.service,
        services: [report.service],
        sign_in_url: `https://example.org/connect/start?service=${report.service}`,
        status: report.ok ? ("connected" as const) : ("needs_sign_in" as const),
      };
    })
  );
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
    serve(...functions, secrets, standInHub, standInConnect).pipe(
      // Settings and the machine are the effect's too, so a test can run the look loop itself.
      Layer.provideMerge(
        settings.of({
          events: false,
          foundSeconds: 1,
          healthMinutes: 5,
          logoutSeconds: 10,
          lookGapSeconds: 1,
          mostAttachmentMegabytes: 1,
          mostWaiting: 100,
          raiseAttempts: given.raiseAttempts ?? 3,
          raisesPerLook: 25,
          reportMinutes: 60,
          retrySeconds: 15,
          stepWaitSeconds: 1,
          ownSignInHours: 24,
          handOverHours: 24,
          sweepMinutes: 30,
          syncSeconds: 1,
          ...given.settings,
        })
      ),
      Layer.provideMerge(Layer.succeed(Machine, running.machine)),
      Layer.provideMerge(
        testLayer({
          caller: { worker: caller },
          intercept: (sent, proceed) =>
            (holdSwaps.on && sent.functionId === stateSwap.id) ||
            (holdTakes.on && sent.functionId === stateTake.id)
              ? Effect.promise(async () => {
                  const { promise, resolve: release } =
                    Promise.withResolvers<undefined>();
                  heldSwaps.push(() => {
                    release(undefined);
                  });
                  await promise;
                }).pipe(Effect.andThen(proceed))
              : proceed,
          onEvent: (event) => {
            events.push(event);
          },
          state,
        })
      )
    );
  /** Runs `effect` on a fresh worker, as a call from `caller` (the hub, unless said). */
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<ReturnType<typeof layerFor>>>,
    caller = "messages"
  ) =>
    await Effect.runPromise(
      Effect.result(effect.pipe(Effect.provide(layerFor(caller))))
    );
  /**
   * Keeps `login` for connect's name `account`, as a finished sign-in does, kept at `keptAt` (long
   * before the stand-in's messages, by default); `null` writes a record from before keep times
   * were recorded.
   */
  const keep = async (
    account: string,
    login = LOGIN,
    network = "whatsapp",
    keptAt: string | null = "2026-01-01T00:00:00.000Z"
  ) => {
    const kept = await run(
      call(stateSet, {
        key: `messages-bridges-${network}/${account}`,
        scope: "messages-bridges-accounts",
        value:
          keptAt === null
            ? { login, network }
            : { kept_at: keptAt, login, network },
      })
    );
    if (kept._tag !== "Success") {
      throw new Error("the stand-in state did not keep the account");
    }
  };
  /**
   * The worker accepts the bridge's invitations that wait, before any message here was sent (the
   * test clock starts at 0). What it took is left out of what the test then counts.
   */
  const acceptInvitations = async () => {
    const before = { events: events.length, recorded: hs.recorded.length };
    await Effect.runPromise(
      call(c.look, { only: "invitations" }).pipe(
        Effect.provide(
          Layer.provideMerge(layerFor("messages"), TestClock.layer())
        )
      )
    );
    events.length = before.events;
    hs.recorded.length = before.recorded;
  };
  if (given.invited !== true && given.unset === undefined) {
    await acceptInvitations();
  }
  return {
    acceptInvitations,
    claimed,
    /** The process starts again: what it kept in memory is gone, iii's state stays. */
    restart: () => {
      running.machine = { ...machine };
    },
    keep,
    /** The worker's layer, as `run` builds it, for a test that provides more around it. */
    layer: layerFor,
    reportWait,
    reports,
    events,
    handed,
    hs,
    hub,
    machine,
    heldSwaps,
    holdSwaps,
    holdTakes,
    letSwapsGo,
    run,
    state,
    stateDown,
    wa,
  };
};

export type World = Awaited<ReturnType<typeof world>>;
