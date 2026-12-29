// Home Assistant's WebSocket protocol over one wire: numbered requests and their results, and
// subscriptions whose events arrive under the request's number.
import { Data, Deferred, Effect, Queue, Schema } from "effect";
import type { Scope } from "effect";
import { MAY_HAVE_HAPPENED, Unavailable } from "smart-home/errors";

import { scrub } from "../model.ts";
import type { JsonValue, Message, Wire } from "./wire.ts";

/**
 * Home Assistant answered a request with an error: its code (`not_found`, `invalid_format`,
 * `unauthorized`, `service_validation_error`, …), its message, and the integration's own
 * translation key when it gave one. The handlers turn it into one of the layer's failures.
 */
export class HaError extends Data.TaggedError("HaError")<{
  readonly code: string;
  readonly reason: string;
  readonly translationKey: string | null;
}> {}

export interface Connection {
  readonly version: string;
  /** Sends a request and waits for its result; HaError carries Home Assistant's answer. */
  readonly request: (
    message: Message
  ) => Effect.Effect<JsonValue, HaError | Unavailable>;
  /** Subscribes, calling `onEvent` with each event until the connection closes. */
  readonly subscribe: (
    message: Message,
    onEvent: (event: JsonValue) => void
  ) => Effect.Effect<void, HaError | Unavailable>;
  /** Completes when the connection has closed, with why. */
  readonly closed: Effect.Effect<Unavailable>;
}

const textOf = (value: JsonValue) =>
  Schema.is(Schema.String)(value) ? value : null;

/** Home Assistant's error object as an HaError; anything else as one with no code. */
const errorOf = (error: JsonValue) => {
  const fields = Schema.is(Schema.JsonObject)(error) ? error : {};
  return new HaError({
    code: textOf(fields.code) ?? "unknown_error",
    // An integration's message can quote an address with a credential in it.
    reason: scrub(textOf(fields.message) ?? "no reason given"),
    translationKey: textOf(fields.translation_key),
  });
};

/** Why an action never left: it is safe to ask for it again. */
export const notSent = ({ reason }: Unavailable) =>
  new Unavailable({ reason: `${reason}; the action was not sent` });

export const makeConnection = (
  wire: Wire,
  timeout: number
): Effect.Effect<Connection, never, Scope.Scope> =>
  Effect.gen(function* connection() {
    let next = 1;
    const pending = new Map<
      number,
      Deferred.Deferred<JsonValue, HaError | Unavailable>
    >();
    const listeners = new Map<number, (event: JsonValue) => void>();
    const closed = yield* Deferred.make<Unavailable>();

    const dispatch = (message: Message) => {
      const id = Schema.is(Schema.Finite)(message.id) ? message.id : -1;
      // A ping is answered with a pong instead of a result.
      if (message.type === "pong") {
        const waiting = pending.get(id);
        if (waiting !== undefined) {
          pending.delete(id);
          Deferred.doneUnsafe(waiting, Effect.succeed(null));
        }
      } else if (message.type === "result") {
        const waiting = pending.get(id);
        if (waiting !== undefined) {
          pending.delete(id);
          Deferred.doneUnsafe(
            waiting,
            message.success === true
              ? Effect.succeed(message.result)
              : Effect.fail(errorOf(message.error))
          );
        }
      } else if (message.type === "event") {
        listeners.get(id)?.(message.event);
      }
    };

    const failAll = (error: Unavailable) =>
      Effect.sync(() => {
        for (const waiting of pending.values()) {
          Deferred.doneUnsafe(waiting, Effect.fail(error));
        }
        pending.clear();
        listeners.clear();
        Deferred.doneUnsafe(closed, Effect.succeed(error));
      });

    // Closed by us (a reconnect, a new setting): nobody waits out a timeout for an answer.
    yield* Effect.addFinalizer(() =>
      failAll(
        new Unavailable({
          reason: "the connection was closed to open a new one",
        })
      )
    );

    // Reads until the wire fails, then fails everything still waiting with the same reason.
    yield* Queue.take(wire.incoming).pipe(
      Effect.tap((message) =>
        Effect.sync(() => {
          dispatch(message);
        })
      ),
      Effect.forever,
      Effect.catch(failAll),
      Effect.forkScoped
    );

    // The id is taken by the caller before anything yields, so a listener is in place before
    // its first event can arrive.
    const sendAs = (id: number, message: Message) =>
      Effect.gen(function* send() {
        const isAction = message.type === "call_service";
        if (yield* Deferred.isDone(closed)) {
          const why = yield* Deferred.await(closed);
          return yield* isAction ? notSent(why) : why;
        }
        const answer = Deferred.makeUnsafe<JsonValue, HaError | Unavailable>();
        pending.set(id, answer);
        const fields = new Map(Object.entries(message));
        fields.set("id", id);
        yield* wire
          .send(
            Schema.decodeUnknownSync(Schema.JsonObject)(
              Object.fromEntries(fields)
            )
          )
          .pipe(Effect.mapError((why) => (isAction ? notSent(why) : why)));
        const requestType = Schema.is(Schema.String)(message.type)
          ? message.type
          : "unknown";
        return yield* Deferred.await(answer).pipe(
          Effect.timeoutOrElse({
            duration: `${timeout} seconds`,
            orElse: () =>
              Effect.fail(
                new Unavailable({
                  reason: `Home Assistant did not answer ${requestType} in ${timeout}s`,
                })
              ),
          }),
          // An action that was sent and not answered may have run all the same.
          Effect.mapError((failure) =>
            failure instanceof Unavailable && isAction
              ? new Unavailable({
                  reason: `${failure.reason}; ${MAY_HAVE_HAPPENED}`,
                })
              : failure
          )
        );
      }).pipe(Effect.ensuring(Effect.sync(() => pending.delete(id))));

    const request = (message: Message) =>
      Effect.suspend(() => {
        const id = next;
        next += 1;
        return sendAs(id, message);
      });

    const subscribe = (message: Message, onEvent: (event: JsonValue) => void) =>
      Effect.suspend(() => {
        const id = next;
        next += 1;
        listeners.set(id, onEvent);
        return sendAs(id, message).pipe(
          Effect.asVoid,
          Effect.tapError(() => Effect.sync(() => listeners.delete(id)))
        );
      });

    return {
      closed: Deferred.await(closed),
      request,
      subscribe,
      version: wire.version,
    } satisfies Connection;
  });
