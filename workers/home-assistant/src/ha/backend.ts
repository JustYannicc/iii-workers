// Home Assistant as a backend of the home layer: one connection, from the Connector, kept open for
// as long as the worker runs and opened again after it drops; the registries cached until Home
// Assistant says they changed; valid state changes queued in a bounded stream. While the Connector
// has no account to connect with, every call fails with needs_connect_account.
import {
  Context,
  Effect,
  Filter,
  FiberHandle,
  Layer,
  Option,
  Queue,
  Ref,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import { BackendFailed, NotFound, Unavailable } from "home/errors";
import { sayOnChange, failureName } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { BACKEND } from "../contracts.ts";
import { isEntityId } from "../ids.ts";
import { settings } from "../settings.ts";
import type { Settings } from "../settings.ts";
import { Connector, NEEDS_ACCOUNT } from "./connect.ts";
import { makeConnection } from "./connection.ts";
import type { Connection, HaError } from "./connection.ts";
import {
  decode,
  RawAreaSchema,
  RawDeviceSchema,
  RawEntitySchema,
  RawFloorSchema,
  RawStateChangedSchema,
} from "./raw.ts";
import type {
  RawArea,
  RawDevice,
  RawEntity,
  RawFloor,
  RawStateChanged as StateChanged,
} from "./raw.ts";
import type { JsonValue, Message, Opened } from "./wire.ts";

export interface Registry {
  readonly floors: readonly RawFloor[];
  readonly areas: readonly RawArea[];
  readonly devices: readonly RawDevice[];
  /** The same devices by id, for the lookups every state needs. */
  readonly devicesById: ReadonlyMap<string, RawDevice>;
  /** Each device's entities, for the siblings a reached entity has. */
  readonly entitiesByDevice: ReadonlyMap<string, readonly RawEntity[]>;
  readonly entities: ReadonlyMap<string, RawEntity>;
  /** The unit Home Assistant keeps temperatures in (°C or °F), or null when it does not say. */
  readonly temperatureUnit: string | null;
}

export interface Status {
  readonly connected: boolean;
  readonly version: string | null;
  readonly reason: string | null;
}

export interface HomeAssistantApi {
  /** A request on the open connection, waiting for one up to the timeout setting. */
  readonly request: (
    message: Message
  ) => Effect.Effect<JsonValue, HaError | Unavailable | BackendFailed>;
  /**
   * An action on the open connection, waiting a second at most for one: whoever asked may have given up
   * by the time a connection is back, and a lock would open for nobody.
   */
  readonly act: (
    message: Message
  ) => Effect.Effect<JsonValue, HaError | Unavailable | BackendFailed>;
  readonly registry: Effect.Effect<Registry, Unavailable | BackendFailed>;
  readonly status: Effect.Effect<Status>;
  /** Every state change while connected. */
  readonly changes: Stream.Stream<StateChanged>;
  /** A camera's or an image entity's current picture, by an authenticated GET of its proxy. */
  readonly picture: (
    kind: PictureKind,
    entity: string
  ) => Effect.Effect<
    { bytes: Uint8Array; mimeType: string },
    Unavailable | NotFound | BackendFailed
  >;
}

export type PictureKind = "camera" | "image";

export class HomeAssistant extends Context.Service<
  HomeAssistant,
  HomeAssistantApi
>()("home-assistant/HomeAssistant") {}

/** The longest an action waits for a connection, in seconds. */
const ACT_WAITS_SECONDS = 1;

interface Live {
  readonly connection: Connection;
  readonly opened: Opened;
  readonly registry: Effect.Effect<Registry, Unavailable>;
}

interface DropCounts {
  dropped_bad_change: number;
  dropped_overflow: number;
  dropped_unreadable_message: number;
}

const emptyDrops = (): DropCounts => ({
  dropped_bad_change: 0,
  dropped_overflow: 0,
  dropped_unreadable_message: 0,
});

const REGISTRY_EVENTS = [
  "area_registry_updated",
  "device_registry_updated",
  "entity_registry_updated",
  "floor_registry_updated",
  "core_config_updated",
];

const list = <S extends Parameters<typeof decode>[0]>(
  schema: S,
  what: string
) => decode(Schema.Array(schema), what);

const isEnabled = (record: { readonly disabled_by?: string | null }) =>
  record.disabled_by === undefined || record.disabled_by === null;

/** Each device's entities, for the siblings of what a call reaches. */
const byDevice = (entities: readonly RawEntity[]) => {
  const grouped = new Map<string, RawEntity[]>();
  for (const entity of entities) {
    if (entity.device_id !== undefined && entity.device_id !== null) {
      const group = grouped.get(entity.device_id);
      if (group === undefined) {
        grouped.set(entity.device_id, [entity]);
      } else {
        group.push(entity);
      }
    }
  }
  return grouped;
};

// Home Assistant's configuration, as far as the unit its temperatures are in.
const unitSystemOf = Schema.decodeUnknownOption(
  Schema.Struct({
    unit_system: Schema.Struct({ temperature: Schema.String }),
  })
);

const fetchRegistry = (connection: Connection) =>
  Effect.gen(function* registry() {
    const [floors, areas, devices, entities, config] = yield* Effect.all(
      [
        connection.request({ type: "config/floor_registry/list" }),
        connection.request({ type: "config/area_registry/list" }),
        connection.request({ type: "config/device_registry/list" }),
        connection.request({ type: "config/entity_registry/list" }),
        connection.request({ type: "get_config" }),
      ],
      { concurrency: "unbounded" }
    );
    const entityList = yield* list(
      RawEntitySchema,
      "the entity registry"
    )(entities);
    const enabledDevices = (yield* list(
      RawDeviceSchema,
      "the device registry"
    )(devices)).filter(isEnabled);
    return {
      areas: yield* list(RawAreaSchema, "the area registry")(areas),
      devices: enabledDevices,
      devicesById: new Map(enabledDevices.map((device) => [device.id, device])),
      entities: new Map(
        entityList.filter(isEnabled).map((entity) => [entity.entity_id, entity])
      ),
      entitiesByDevice: byDevice(entityList.filter(isEnabled)),
      floors: yield* list(RawFloorSchema, "the floor registry")(floors),
      temperatureUnit: Option.getOrNull(
        Option.map(
          unitSystemOf(config),
          (found) => found.unit_system.temperature
        )
      ),
    } satisfies Registry;
  }).pipe(
    Effect.catchTag("HaError", (refused) =>
      Effect.fail(
        new Unavailable({
          reason: `reading the registries: ${refused.code}: ${refused.reason}`,
        })
      )
    )
  );

const MAX_BACKOFF_SECONDS = 60;

/** What the repeating connection says, each once per change (sayOnChange). */
const ACCOUNT = "reading the Home Assistant account from Connect";
const CONNECTING = "connecting to Home Assistant";
const HEARTBEAT_SECONDS = 30;

/** Why the connection is given up when a ping goes unanswered. */
const unansweredPing = (failure: HaError | Unavailable) =>
  Effect.succeed(
    new Unavailable({ reason: `no answer to a ping: ${failure.reason}` })
  );

const connectionKey = (config: Settings) => `${config.timeoutSeconds}`;

/** What an authenticated GET answered, as the image or the failure it means. */
const imageOf = (
  answer: { bytes: Uint8Array; mimeType: string; status: number },
  entity: string
): Effect.Effect<
  { bytes: Uint8Array; mimeType: string },
  Unavailable | NotFound
> => {
  if (answer.status === 404) {
    return Effect.fail(new NotFound({ id: entity, kind: "entity" }));
  }
  if (answer.status >= 400) {
    return Effect.fail(
      new Unavailable({
        reason: `Home Assistant answered ${answer.status} for ${entity}`,
      })
    );
  }
  return Effect.succeed({ bytes: answer.bytes, mimeType: answer.mimeType });
};

/** How many state changes wait for the reporter before the oldest go: a burst past it is counted. */
const CHANGE_BUFFER = 10_000;

export const homeAssistantLayer = ({
  buffer = CHANGE_BUFFER,
}: { readonly buffer?: number } = {}): Layer.Layer<
  HomeAssistant,
  never,
  Connector | IIIWorker | Effect.Services<typeof settings.get>
> =>
  Layer.effect(
    HomeAssistant,
    Effect.gen(function* homeAssistant() {
      const connector = yield* Connector;
      // Set once the Connector says it has no account: nothing retries, every call fails with it.
      const noAccount = yield* SubscriptionRef.make(Option.none<string>());
      const services = yield* Effect.context<
        IIIWorker | Effect.Services<typeof settings.get>
      >();
      const current = yield* SubscriptionRef.make(Option.none<Live>());
      const reason = yield* Ref.make<string>("connecting");
      // The buffer keeps the newest changes by displacing its oldest item when full.
      const changes = yield* Queue.bounded<StateChanged>(buffer);
      const pendingDrops = emptyDrops();
      const handle = yield* FiberHandle.make();
      const toChange = Schema.decodeUnknownOption(RawStateChangedSchema);

      const reportDrops = Effect.gen(function* reportDropped() {
        const counts = { ...pendingDrops };
        pendingDrops.dropped_bad_change = 0;
        pendingDrops.dropped_overflow = 0;
        pendingDrops.dropped_unreadable_message = 0;
        if (counts.dropped_unreadable_message > 0) {
          yield* Effect.logWarning(
            `${counts.dropped_unreadable_message} dropped_unreadable_message`
          );
        }
        if (counts.dropped_bad_change > 0) {
          yield* Effect.logWarning(
            `${counts.dropped_bad_change} dropped_bad_change`
          );
        }
        if (counts.dropped_overflow > 0) {
          yield* Effect.logWarning(
            `${counts.dropped_overflow} dropped_overflow`
          );
        }
      });

      const recordUnreadableMessage = () => {
        pendingDrops.dropped_unreadable_message += 1;
      };

      const connectOnce = (config: Settings, reset: Effect.Effect<void>) =>
        Effect.scoped(
          Effect.gen(function* connect() {
            const endpoint = yield* connector.account;
            yield* sayOnChange(ACCOUNT, undefined);
            // Connect has an account: calls wait for the connection from here, not fail for want of one.
            yield* SubscriptionRef.set(noAccount, Option.none());
            const opened = yield* connector.open(
              endpoint,
              config.timeoutSeconds,
              recordUnreadableMessage
            );
            const connection = yield* makeConnection(
              opened.wire,
              config.timeoutSeconds
            );
            // The registry is read once and kept until Home Assistant says it changed. One read at a
            // time: callers arriving during it wait for it instead of reading it again. The
            // subscriptions come first, so a change during the first read is not lost.
            let cached: Registry | undefined;
            let generation = 0;
            const onRegistryEvent = () => {
              cached = undefined;
              generation += 1;
            };
            for (const eventType of REGISTRY_EVENTS) {
              yield* connection.subscribe(
                { event_type: eventType, type: "subscribe_events" },
                onRegistryEvent
              );
            }
            const lock = yield* Semaphore.make(1);
            const registry = lock.withPermit(
              Effect.suspend(() => {
                if (cached !== undefined) {
                  return Effect.succeed(cached);
                }
                const asked = generation;
                return fetchRegistry(connection).pipe(
                  Effect.tap((fresh) =>
                    Effect.sync(() => {
                      if (asked === generation) {
                        cached = fresh;
                      }
                    })
                  )
                );
              })
            );
            yield* registry;
            yield* connection.subscribe(
              { event_type: "state_changed", type: "subscribe_events" },
              (event) => {
                const change = toChange(event);
                if (Option.isSome(change)) {
                  if (!Queue.offerUnsafe(changes, change.value)) {
                    Queue.takeUnsafe(changes);
                    Queue.offerUnsafe(changes, change.value);
                    pendingDrops.dropped_overflow += 1;
                  }
                } else {
                  pendingDrops.dropped_bad_change += 1;
                }
              }
            );
            yield* Ref.set(reason, "");
            yield* SubscriptionRef.set(
              current,
              Option.some({ connection, opened, registry })
            );
            yield* reset;
            yield* Effect.logInfo(
              `connected to Home Assistant ${opened.wire.version}`
            );
            // A link that went half-open (a host powered off, a path changed) closes nothing:
            // a ping that goes unanswered ends the connection, and the loop opens a new one.
            const heartbeat = Effect.sleep(`${HEARTBEAT_SECONDS} seconds`).pipe(
              Effect.andThen(connection.request({ type: "ping" })),
              Effect.forever,
              Effect.catch(unansweredPing)
            );
            return yield* Effect.raceFirst(connection.closed, heartbeat);
          })
        ).pipe(
          Effect.flatMap((closed) => Effect.fail(closed)),
          Effect.catchTag("HaError", (refused) =>
            Effect.fail(
              new Unavailable({ reason: `${refused.code}: ${refused.reason}` })
            )
          ),
          Effect.ensuring(SubscriptionRef.set(current, Option.none()))
        );

      // Connects, and connects again after each drop: from 1 second, doubling, to once a minute,
      // starting over after each connection that succeeded.
      const keepConnected = (config: Settings) =>
        Effect.gen(function* keep() {
          const wait = yield* Ref.make(1);
          // Connected: the backoff starts over, and a failure said before is said to be over.
          const reset = Effect.andThen(
            Ref.set(wait, 1),
            sayOnChange(CONNECTING, undefined)
          );
          return yield* connectOnce(config, reset).pipe(
            // No account yet: calls fail at once, and Connect is asked again on the same backoff,
            // since a person may link one at any time.
            Effect.catchTag("NeedsAccount", (missing) =>
              Effect.gen(function* noAccountYet() {
                yield* SubscriptionRef.set(
                  noAccount,
                  Option.some(missing.reason)
                );
                yield* Ref.set(reason, `${NEEDS_ACCOUNT}: ${missing.reason}`);
                const seconds = yield* Ref.getAndUpdate(wait, (s) =>
                  Math.min(s * 2, MAX_BACKOFF_SECONDS)
                );
                // Said once, not at every ask: an engine with no account linked stays quiet.
                yield* sayOnChange(ACCOUNT, NEEDS_ACCOUNT);
                yield* Effect.sleep(`${seconds} seconds`);
              })
            ),
            Effect.catch((error: Unavailable) =>
              Effect.gen(function* retry() {
                yield* Ref.set(reason, error.reason);
                const seconds = yield* Ref.getAndUpdate(wait, (s) =>
                  Math.min(s * 2, MAX_BACKOFF_SECONDS)
                );
                // Said when it starts failing, not at every attempt; the worker's status gives the reason.
                yield* sayOnChange(CONNECTING, failureName(error));
                yield* Effect.sleep(`${seconds} seconds`);
              })
            ),
            Effect.forever
          );
        }).pipe(Effect.provide(services));

      const started = yield* Ref.make("");
      const start = (config: Settings) =>
        Effect.gen(function* restart() {
          const key = connectionKey(config);
          if ((yield* Ref.getAndSet(started, key)) === key) {
            return;
          }
          yield* Ref.set(reason, "connecting");
          yield* FiberHandle.run(handle, keepConnected(config));
        });

      yield* start(yield* settings.get);
      yield* settings.changes.pipe(Stream.runForEach(start), Effect.forkScoped);

      const connected = SubscriptionRef.changes(current).pipe(
        Stream.filterMap(Filter.fromPredicateOption((found) => found)),
        Stream.runHead,
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.never,
            onSome: Effect.succeed,
          })
        )
      );
      const missingAccount = SubscriptionRef.changes(noAccount).pipe(
        Stream.filterMap(Filter.fromPredicateOption((missing) => missing)),
        Stream.runHead,
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.never,
            onSome: (missing) =>
              Effect.fail(
                new BackendFailed({
                  backend: BACKEND,
                  code: NEEDS_ACCOUNT,
                  reason: missing,
                })
              ),
          })
        )
      );

      const liveWithin = (most: number) =>
        Effect.gen(function* waitForConnection() {
          const { timeoutSeconds } = yield* settings.get;
          const seconds = Math.min(timeoutSeconds, most);
          const found = yield* Effect.raceFirst(connected, missingAccount).pipe(
            Effect.timeoutOrElse({
              duration: `${seconds} seconds`,
              orElse: () =>
                Effect.gen(function* timeout() {
                  return yield* new Unavailable({
                    reason: yield* Ref.get(reason),
                  });
                }),
            }),
            Effect.ensuring(reportDrops)
          );
          return found;
        }).pipe(Effect.provide(services));

      const live = liveWithin(Number.POSITIVE_INFINITY);

      const request = (message: Message) =>
        live.pipe(
          Effect.flatMap(({ connection }) => connection.request(message))
        );

      const act = (message: Message) =>
        liveWithin(ACT_WAITS_SECONDS).pipe(
          Effect.mapError((failure) =>
            failure instanceof Unavailable
              ? new Unavailable({
                  reason: `${failure.reason}; the action was not sent`,
                })
              : failure
          ),
          Effect.flatMap(({ connection }) => connection.request(message))
        );

      const registry = live.pipe(Effect.flatMap((found) => found.registry));

      const status = Effect.gen(function* status() {
        const found = yield* SubscriptionRef.get(current);
        const why = yield* Ref.get(reason);
        return Option.isSome(found)
          ? {
              connected: true,
              reason: null,
              version: found.value.connection.version,
            }
          : { connected: false, reason: why, version: null };
      });

      // The path is built here, from a kind of two and an id of Home Assistant's shape only; the
      // transport fetches no other path than the one built.
      const picture = (
        kind: PictureKind,
        entity: string
      ): Effect.Effect<
        { bytes: Uint8Array; mimeType: string },
        Unavailable | NotFound | BackendFailed
      > =>
        isEntityId(entity) && entity.startsWith(`${kind}.`)
          ? live.pipe(
              Effect.flatMap(({ opened }) =>
                opened.fetch(`/api/${kind}_proxy/${entity}`)
              ),
              Effect.flatMap((answer) => imageOf(answer, entity))
            )
          : Effect.fail(new NotFound({ id: entity, kind: "entity" }));

      return HomeAssistant.of({
        act,
        changes: Stream.fromQueue(changes),
        picture,
        registry,
        request,
        status,
      });
    })
  );

export const homeAssistantLive = homeAssistantLayer();
