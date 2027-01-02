// The front door: a listener of the worker's own that relays model traffic to the first
// instance, and records each turn as a call of gateway::turn. It listens while
// the worker runs, moves when the listen setting changes, and needs no key of its own: each
// caller's key passes through to the proxy, which checks it.
import type { Server, ServerResponse } from "node:http";

import { Effect, FiberSet, Layer, Option, Scope } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { BalanceTriggers } from "./balance-triggers.ts";
import { capDoor } from "./cap-door.ts";
import { cleanupDoor } from "./cleanup-door.ts";
import { modelReader } from "./cleanup-peek.ts";
import { DestinationNotAllowed } from "./destination-error.ts";
import {
  AllowedDestinations,
  checkTrafficOrigin,
  socketsOf,
} from "./destinations.ts";
import { doorKeys } from "./door-keys.ts";
import { listenUnix } from "./door-listener.ts";
import { LIMITS_TIMING, limitsDoor } from "./limits-door.ts";
import type { LimitsTiming } from "./limits-door.ts";
import { listenForChanges, SHUTDOWN_GRACE_MS } from "./listener.ts";
import { modelLists } from "./model-list.ts";
import {
  DOOR_LIMITS,
  isModelRoute,
  isReservedRoute,
  NOT_A_MODEL_ROUTE,
  NOT_A_WEBSOCKET,
  refuseSocket,
} from "./model-routes.ts";
import type { DoorLimits } from "./model-routes.ts";
import { hiderOf, NOT_FOR_CHAT } from "./not-for-chat.ts";
import { isWebSocketHandshake, relayUpgrade } from "./relay-upgrade.ts";
import { relayHttp } from "./relay.ts";
import type { Target } from "./relay.ts";
import { responseHistory } from "./response-history.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings, Instance } from "./settings.ts";
import { speechDoor } from "./speech-door.ts";
import { turn } from "./turn-contract.ts";
import type { SocketErrorFacts, TurnFacts } from "./turn-contract.ts";
import { turnDrain } from "./turn-drain.ts";
import {
  recordPreparation,
  recordSocketError,
  recordUncounted,
} from "./turns.ts";
import { framingOf } from "./upstream-request.ts";
import { HistoryStore } from "./usage/history-store.ts";
import { historySource } from "./usage/history-sync.ts";
import { startOwnWriter } from "./usage/own-writer.ts";
import type { Destination } from "./usage/own-writer.ts";

type Current = typeof settings.schema.Type;

/** A door stands in front of the proxy, and its key isn't there yet. */
class DoorKeyMissing {
  readonly message =
    "the key of the door in front of the proxy can't be read yet";
}
type Refusal = DestinationNotAllowed | DoorKeyMissing;
type Route = Target & { readonly history?: Destination };
type Aim = Route | Refusal | undefined;
const isRefusal = (aim: Aim): aim is Refusal | undefined =>
  aim === undefined ||
  aim instanceof DestinationNotAllowed ||
  aim instanceof DoorKeyMissing;

/** Where the first instance takes traffic, and the limits, from the current settings. */
const targetOf = (
  current: Current,
  allowed: Effect.Success<typeof AllowedDestinations>
): Aim => {
  const instance: Instance | undefined = current.instances[0];
  if (instance === undefined) {
    return undefined;
  }
  const url = checkTrafficOrigin(allowed, instance);
  if (url instanceof DestinationNotAllowed) {
    return url;
  }
  const path = allowed.get(instance.name)?.trafficSocket;
  return {
    ...(path !== undefined && { door: { key: undefined, path } }),
    ...(instance.history && {
      history: {
        source: historySource(instance.name, instance.history.url),
        zone: current.timeZone,
      },
    }),
    connectMs: current.connectSeconds * 1000,
    idleMs: current.streamIdleSeconds * 1000,
    instance: instance.name,
    totalMs: current.streamTotalMinutes * 60_000,
    url,
  };
};

const refusalBody = (failure: Refusal | undefined) =>
  JSON.stringify(
    failure === undefined || failure instanceof DoorKeyMissing
      ? {
          error: `front door: ${failure?.message ?? "no instance is configured"}`,
        }
      : {
          error: {
            _tag: failure._tag,
            field: failure.field,
            instance: failure.instance,
            message: failure.message,
          },
        }
  );

const refuse = (res: ServerResponse, failure: Refusal | undefined) => {
  res.writeHead(503, { "content-type": "application/json" });
  res.end(refusalBody(failure));
};

/**
 * The front door; `shutdownGraceMs` is how long open connections get when it stops, `limits`
 * what it holds a caller to, `timing` the pace of its own limits read (`GET /v1/iii/limits`).
 */
export const frontDoorWith = (
  shutdownGraceMs: number,
  limits: DoorLimits = DOOR_LIMITS,
  timing: LimitsTiming = LIMITS_TIMING
) =>
  Layer.effectDiscard(
    Effect.gen(function* frontDoor() {
      const context = yield* Effect.context<IIIWorker | CurrentSettings>();
      const runFork = Effect.runForkWith(context);
      const balancer = Option.getOrUndefined(
        yield* Effect.serviceOption(BalanceTriggers)
      );
      const allowed = yield* AllowedDestinations;
      const initial = yield* settings.get;
      let configured = targetOf(initial, allowed);
      const keys = yield* doorKeys(allowed);
      /** Where a request goes now: the configured target, with its door's key once that is there. */
      const aim = (): Aim => {
        if (isRefusal(configured) || configured.door === undefined) {
          return configured;
        }
        const { door, ...straight } = configured;
        const { instance } = straight;
        if (socketsOf(allowed, instance).traffic === undefined) {
          return straight;
        }
        return keys.waiting(instance)
          ? new DoorKeyMissing()
          : { ...configured, door: { ...door, key: keys.of(instance) } };
      };

      // A turn's record must never hold up or break the relay: it is sent after the answer, and a
      // failure to record is logged, not passed on. A model turn brings the account's new limit
      // figures, so the balancer works the shares out again (turns that come together, once).
      const records = yield* turnDrain("turn records");
      const sendRecord = yield* FiberSet.runtime(records)<IIIWorker>();
      const history = responseHistory();
      const prepare = (facts: TurnFacts) => {
        sendRecord(recordPreparation(facts));
      };
      const socketError = (facts: SocketErrorFacts) => {
        if (balancer && facts.status === 429) {
          runFork(balancer.nudge(facts.instance, "turn"));
        }
        sendRecord(recordSocketError(facts));
      };
      const record = (facts: TurnFacts) => {
        if (
          balancer !== undefined &&
          (facts.model !== undefined ||
            facts.status === 429 ||
            (facts.websocket &&
              facts.status === 101 &&
              facts.outcome === "completed"))
        ) {
          runFork(balancer.nudge(facts.instance, "turn"));
        }
        if (
          facts.responseKey !== undefined &&
          (facts.usageUnknown || facts.requestAttribution === "ambiguous")
        ) {
          sendRecord(recordUncounted(facts));
          return;
        }
        sendRecord(
          call(turn, facts).pipe(
            Effect.asVoid,
            Effect.catchCause((cause) =>
              Effect.logWarning("a turn was not recorded", cause)
            )
          )
        );
      };
      const store = yield* Effect.serviceOption(HistoryStore);
      const counting = () => {
        const live = aim();
        return isRefusal(live) || !live.door ? undefined : live.history;
      };
      const save = Option.isSome(store)
        ? yield* startOwnWriter(store.value, counting, records)
        : undefined;
      const forRoute = (live: Route) => {
        const { history: destination } = live;
        if (!save || !live.door || !destination) {
          return;
        }
        return (facts: TurnFacts, fallback?: string) => {
          save(
            destination,
            facts.model === undefined && fallback !== undefined
              ? { ...facts, model: fallback }
              : facts
          );
        };
      };
      const capped = yield* capDoor(record);
      const poolLimits = yield* limitsDoor(timing, capped.caps);
      const cleanup = yield* cleanupDoor(timing, capped);
      const speech = yield* speechDoor(timing, capped);
      let hider = hiderOf(initial.notForChat ?? NOT_FOR_CHAT);
      const lists = modelLists(undefined, cleanup.isOn, () => hider);
      // A request after a quiet spell: stale shares are worked out again, without holding it up.
      const arrived = (instance: string) => {
        if (balancer !== undefined) {
          runFork(balancer.request(instance));
        }
      };

      const attach = (next: Server) => {
        next.on("request", (req, res) => {
          // The gateway's own segment is answered here, before anything is relayed.
          if (isReservedRoute(req.url)) {
            const live = aim();
            poolLimits.answer(req, res, isRefusal(live) ? undefined : live);
            return;
          }
          if (!isModelRoute(req.url)) {
            res.writeHead(404, { "content-type": "application/json" });
            res.end(NOT_A_MODEL_ROUTE);
            return;
          }
          const live = aim();
          if (isRefusal(live)) {
            refuse(res, live);
            return;
          }
          const framing = framingOf(req);
          if ("refused" in framing) {
            res.writeHead(framing.status, {
              connection: "close",
              "content-type": "application/json",
            });
            res.end(
              JSON.stringify({ error: `front door: ${framing.refused}` })
            );
            return;
          }
          cleanup.route(req, res, live, () => {
            speech.route(req, res, live, () => {
              capped.relay(req, res, (done, body, models) => {
                arrived(live.instance);
                const list = lists.forKey(models);
                const write = forRoute(live);
                if (!write) {
                  relayHttp(req, res, live, framing, done, body, list);
                  return;
                }
                // An error reply can omit the model. Observe the same bytes as they go
                // upstream without holding the request or adding caller fields to a trace.
                const read = modelReader();
                let requested = body && read(body);
                if (!body && req.method === "POST") {
                  req.on("data", (chunk: Buffer) => {
                    requested ??= read(chunk);
                  });
                }
                relayHttp(
                  req,
                  res,
                  live,
                  framing,
                  (facts, reading) => {
                    done(facts, reading);
                    write(facts, requested);
                  },
                  body,
                  list
                );
              });
            });
          });
        });
        next.on("upgrade", (req, socket, head) => {
          // No upgrade under the gateway's own segment, and none of it reaches the proxy.
          if (isReservedRoute(req.url) || !isModelRoute(req.url)) {
            refuseSocket(socket, "404 Not Found", NOT_A_MODEL_ROUTE);
            return;
          }
          if (!isWebSocketHandshake(req)) {
            refuseSocket(socket, "400 Bad Request", NOT_A_WEBSOCKET);
            return;
          }
          const live = aim();
          if (isRefusal(live)) {
            refuseSocket(socket, "503 Service Unavailable", refusalBody(live));
            return;
          }
          capped.relay(req, socket, (done) => {
            arrived(live.instance);
            const write = forRoute(live);
            relayUpgrade(
              req,
              socket,
              head,
              live,
              (facts, earlierModel) => {
                done(facts);
                write?.(facts, earlierModel);
              },
              prepare,
              socketError,
              history
            );
          });
        });
      };
      // Drain both addresses in the same grace period before awaiting records.
      const listeners = yield* Scope.fork(yield* Scope.Scope, "parallel");
      const tcp = yield* Scope.fork(listeners, "sequential");
      const unix = process.env.GATEWAY_UNIX_LISTEN;
      if (unix !== undefined && unix !== "") {
        // The Unix listener can accept requests before the settings stream starts.
        capped.configure(initial.caps);
        cleanup.configure(initial.dictationCleanup === true);
        speech.configure(initial.readAloud === true);
        yield* listenUnix(unix, limits, shutdownGraceMs, attach).pipe(
          Scope.provide(listeners)
        );
      }
      yield* listenForChanges(
        limits,
        shutdownGraceMs,
        (next) => {
          configured = targetOf(next, allowed);
          capped.configure(next.caps);
          cleanup.configure(next.dictationCleanup === true);
          speech.configure(next.readAloud === true);
          hider = hiderOf(next.notForChat ?? NOT_FOR_CHAT);
        },
        attach
      ).pipe(Scope.provide(tcp));
    })
  );

export const frontDoorLayer = frontDoorWith(SHUTDOWN_GRACE_MS);
