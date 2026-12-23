// T3 Code, kept connected: one connection for the whole worker, opened again whenever it is lost,
// with the token as it is at that moment. Everything this worker does with T3 goes through here.
import {
  Clock,
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Ref,
  Stream,
  SubscriptionRef,
} from "effect";
import type { Redacted } from "effect";
import { sayOnChange } from "iii-effect";

import { T3Away } from "./failures.ts";
import { openLink } from "./link.ts";
import type { T3Link } from "./link.ts";
import { applyItem, EMPTY_LIST } from "./list.ts";
import type { T3List } from "./list.ts";

/** The connection now: `since` when it became so. */
export type T3State =
  | { readonly _tag: "Away"; readonly away: T3Away; readonly since: string }
  | {
      readonly _tag: "Connected";
      readonly link: T3Link;
      readonly list: T3List;
      readonly since: string;
    };

export interface T3Service {
  /** The open connection; fails with `T3Away` while there is none. */
  readonly link: Effect.Effect<T3Link, T3Away>;
  /** T3's projects and threads now; fails with `T3Away` while there is no connection. */
  readonly list: Effect.Effect<T3List, T3Away>;
  /** The list now and after every change, across reconnects. */
  readonly lists: Stream.Stream<T3List>;
  readonly state: Effect.Effect<T3State>;
  /**
   * Runs `follow` on each connection from the moment T3's list is there until the connection is
   * lost, then again on the next one. Nothing T3 did in between is repeated: `follow` starts from
   * what T3 says now.
   */
  readonly whileConnected: <E, R>(
    follow: (link: T3Link, list: T3List) => Effect.Effect<void, E, R>
  ) => Effect.Effect<never, never, R>;
}

export class T3 extends Context.Service<T3, T3Service>()("t3-code/T3") {}

/** Where T3 is and how to sign in; `address` undefined leaves the worker without T3. */
export interface T3Place<R> {
  readonly address: string | undefined;
  readonly token: Effect.Effect<Redacted.Redacted, unknown, R>;
}

// Half a second between tries, doubling, at most 15 seconds: T3's restart is over in a few.
const FIRST_WAIT = 500;
const LONGEST_WAIT = 15_000;
const HELD = 10_000;

/** What the log calls it. */
const CONNECTION = "the connection to T3 Code";

const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

const away = (reason: T3Away["reason"]) =>
  now.pipe(
    Effect.map((since): T3State => ({
      _tag: "Away",
      away: new T3Away({ reason }),
      since,
    }))
  );

/** The service itself, for `layer` and for tests that bring a place of their own. */
export const makeT3 = <R>({ address, token }: T3Place<R>) =>
  Effect.gen(function* keepConnected() {
    const state = yield* SubscriptionRef.make(
      yield* away(address === undefined ? "off" : "unreachable")
    );

    // One connection from its opening to its end, the list kept as T3 changes it. Answers whether
    // T3 took it.
    const once = (at: string) =>
      Effect.gen(function* oneConnection() {
        const worked = yield* Ref.make(false);
        const ended = yield* Effect.scoped(
          Effect.gen(function* open() {
            const secret = yield* token.pipe(
              Effect.mapError(() => new T3Away({ reason: "no_token" }))
            );
            const link = yield* openLink(at, secret);
            const since = yield* now;
            const keepList = link.list.pipe(
              // Nothing is known before T3's own snapshot.
              Stream.dropWhile(({ kind }) => kind !== "whole"),
              Stream.scan(() => EMPTY_LIST, applyItem),
              // `scan` starts with the empty list.
              Stream.drop(1),
              Stream.runForEach((list) =>
                Effect.gen(function* took() {
                  yield* Ref.set(worked, true);
                  yield* SubscriptionRef.set(state, {
                    _tag: "Connected",
                    link,
                    list,
                    since,
                  });
                  yield* sayOnChange(CONNECTION, undefined);
                })
              )
            );
            yield* Effect.raceFirst(keepList, link.lost);
            return new T3Away({ reason: "unreachable" });
          })
        ).pipe(
          Effect.catchTags({
            T3Away: (failure) => Effect.succeed(failure),
            // T3 took the token and then could not go on: it says so by itself, no person can help.
            T3Refused: () => Effect.succeed(new T3Away({ reason: "failing" })),
          })
        );
        const before = yield* SubscriptionRef.get(state);
        if (
          before._tag === "Connected" ||
          before.away.reason !== ended.reason
        ) {
          yield* SubscriptionRef.set(state, yield* away(ended.reason));
        }
        yield* sayOnChange(CONNECTION, ended.message);
        return yield* Ref.get(worked);
      });

    if (address !== undefined) {
      yield* Effect.gen(function* keep() {
        let wait = FIRST_WAIT;
        while (true) {
          const began = yield* Clock.currentTimeMillis;
          const worked = yield* once(address);
          // A connection that held starts the waits over; one that breaks at once does not.
          if (worked && (yield* Clock.currentTimeMillis) - began > HELD) {
            wait = FIRST_WAIT;
          }
          yield* Effect.sleep(wait);
          wait = Math.min(wait * 2, LONGEST_WAIT);
        }
      }).pipe(Effect.forkScoped);
    }

    const connected = SubscriptionRef.get(state).pipe(
      Effect.flatMap((current) =>
        current._tag === "Connected"
          ? Effect.succeed(current)
          : Effect.fail(current.away)
      )
    );
    const service: T3Service = {
      link: connected.pipe(Effect.map(({ link }) => link)),
      list: connected.pipe(Effect.map(({ list }) => list)),
      lists: SubscriptionRef.changes(state).pipe(
        Stream.filter((current) => current._tag === "Connected"),
        Stream.map(({ list }) => list)
      ),
      state: SubscriptionRef.get(state),
      whileConnected: (follow) =>
        SubscriptionRef.changes(state).pipe(
          Stream.map((current) =>
            current._tag === "Connected" ? Option.some(current) : Option.none()
          ),
          Stream.changesWith(
            (one, other) =>
              Option.getOrUndefined(one)?.link ===
              Option.getOrUndefined(other)?.link
          ),
          Stream.switchMap((current) =>
            Option.match(current, {
              onNone: () => Stream.empty,
              onSome: ({ link, list }) =>
                Stream.fromEffect(
                  follow(link, list).pipe(
                    Effect.catchCause((cause) =>
                      Effect.logWarning(
                        "following T3 Code stopped until the next connection",
                        cause
                      )
                    )
                  )
                ),
            })
          ),
          Stream.runDrain,
          Effect.andThen(Effect.never)
        ),
    };
    return service;
  });

/** T3 for the worker's functions, connected while the layer lives. */
export const t3Layer = <R>(place: T3Place<R>) =>
  Layer.effect(T3, makeT3(place));
