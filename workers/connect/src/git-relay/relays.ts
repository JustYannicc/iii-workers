// The relays that are open now, and what ends one: its close, silence, the account no longer connected,
// or connect's own end.
import { randomUUID } from "node:crypto";

import { Context, Effect, Layer, Option, Stream } from "effect";
import type { IIIWorker } from "iii-effect";

import type { AccountRecord, AccountsEnv } from "../accounts.ts";
import type { RequestRefused, Service } from "../contracts.ts";
import { Credentials } from "../credentials.ts";
import { requestRefused } from "../failures.ts";
import { say } from "../said.ts";
import type { CurrentSettings } from "../settings.ts";
import { TokenStore } from "../token-store.ts";
import { AccountNews } from "./account-news.ts";
import { openDoor } from "./door.ts";
import type { Door, Said } from "./door.ts";
import { loginOf } from "./login.ts";
import { reachHost } from "./reach.ts";
import type { Reach } from "./reach.ts";

/** A relay nothing was heard of for so long closes by itself. */
const SILENCE_MS = 120_000;
const MOST = 8;
const LOOK_EVERY = "5 seconds";
/** How often in a row connect may be unable to tell whether the account is still there. */
const MOST_UNKNOWN = 6;

interface Opening {
  readonly hash: Buffer;
  /** The account as it was read, its id included. */
  readonly record: AccountRecord;
  /** https://<host>/<path>.git */
  readonly repository: string;
  /** At the account's own address. */
  readonly service: Service;
  /** The name Git signs in with, from the service's description. */
  readonly user: string;
}

interface Relay {
  readonly door: Door;
  readonly opening: Opening;
  unknown: number;
}

export class GitRelays extends Context.Service<
  GitRelays,
  {
    /** False when none of this service's has the id. */
    readonly close: (service: string, id: string) => Effect.Effect<boolean>;
    readonly open: (
      opening: Opening
    ) => Effect.Effect<
      { readonly id: string; readonly port: number },
      RequestRefused
    >;
  }
>()("connect/GitRelays") {}

/** One line of the log: which relay by its id, never the account, the host or the repository. */
const logged = (relay: string, said: Said) => {
  switch (said._tag) {
    case "answered": {
      return Effect.logInfo("the Git host answered").pipe(
        Effect.annotateLogs({ relay, status: said.status, what: said.what })
      );
    }
    case "login_in_answer": {
      return Effect.logError(
        "an answer of the Git host had the account's login in it, and was not passed on"
      ).pipe(Effect.annotateLogs({ relay }));
    }
    case "not_reached": {
      return Effect.logWarning("the Git host could not be reached").pipe(
        Effect.annotateLogs({ relay, what: said.what })
      );
    }
    case "turned_away": {
      return Effect.logWarning(
        "somebody who may not use this relay was turned away"
      ).pipe(Effect.annotateLogs({ relay }));
    }
    default: {
      return said satisfies never;
    }
  }
};

const asksToLook = <A>(news: Stream.Stream<A>) =>
  news.pipe(Stream.map(() => "look" as const));

interface Given {
  /** A server of this machine in the host's place, for a test alone: no setting and no call leads here. */
  readonly reach?: Reach;
  readonly silenceMs?: number;
}

export const gitRelaysLayer = ({
  reach = reachHost,
  silenceMs = SILENCE_MS,
}: Given = {}) =>
  Layer.effect(
    GitRelays,
    Effect.gen(function* gitRelays() {
      const credentials = yield* Credentials;
      const { changes } = yield* TokenStore;
      const { heard } = yield* AccountNews;
      const run = Effect.runPromiseWith(
        yield* Effect.context<AccountsEnv | CurrentSettings | IIIWorker>()
      );
      const log = (line: Effect.Effect<void>) => {
        void run(line);
      };
      const relays = new Map<string, Relay>();

      /** The account's token as it is now, renewed when it has to be: of that very account, or none. */
      const tokenOf = ({ record, service }: Opening) =>
        credentials.token(service, record, undefined, true).pipe(
          Effect.asSome,
          Effect.catchTag("SignInRequired", () => Effect.succeedNone)
        );

      const look = Effect.suspend(() =>
        Effect.forEach(
          [...relays.values()],
          (relay) =>
            tokenOf(relay.opening).pipe(
              Effect.map((token) => {
                relay.unknown = 0;
                return Option.isSome(token);
              }),
              Effect.catchTag("ServiceUnavailable", () =>
                Effect.sync(() => {
                  relay.unknown += 1;
                  return relay.unknown < MOST_UNKNOWN;
                })
              ),
              Effect.flatMap((isThere) =>
                isThere
                  ? Effect.void
                  : Effect.promise(async () => {
                      await relay.door.close("account");
                    })
              ),
              // Each on its own: what is wrong with one account keeps no other relay open.
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "an open relay's account was not looked at",
                  cause
                )
              )
            ),
          { concurrency: "unbounded", discard: true }
        )
      );
      // What it was says nothing here: every open relay looks.
      yield* Stream.mergeAll(
        [
          asksToLook(changes),
          asksToLook(heard),
          asksToLook(Stream.tick(LOOK_EVERY)),
        ],
        { concurrency: "unbounded" }
      ).pipe(
        Stream.runForEach(() => look),
        Effect.forkScoped
      );
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          await Promise.all(
            [...relays.values()].map(async ({ door }) => {
              await door.close("closed");
            })
          );
        })
      );

      return {
        close: (service, id) =>
          Effect.suspend(() => {
            const relay = relays.get(id);
            return relay === undefined || relay.opening.service.id !== service
              ? Effect.succeed(false)
              : Effect.promise(async () => {
                  await relay.door.close("closed");
                  return true;
                });
          }),
        open: Effect.fnUntraced(function* open(opening) {
          const id = `relay-${randomUUID()}`;
          const door: Door = yield* Effect.tryPromise({
            catch: () => requestRefused(say("git-relay.no-port")),
            try: async () =>
              await openDoor({
                hash: opening.hash,
                login: async () => {
                  const token = await run(tokenOf(opening));
                  if (Option.isNone(token)) {
                    void relays.get(id)?.door.close("account");
                    return;
                  }
                  return Option.getOrUndefined(
                    loginOf(opening.user, token.value)
                  );
                },
                reach,
                repository: opening.repository,
                say: (said) => {
                  log(logged(id, said));
                },
                silenceMs,
              }),
          });
          if (relays.size >= MOST) {
            yield* Effect.promise(async () => {
              await door.close("closed");
            });
            return yield* requestRefused(say("git-relay.too-many"));
          }
          relays.set(id, { door, opening, unknown: 0 });
          const forgotten = async () => {
            const why = await door.ended;
            relays.delete(id);
            log(
              Effect.logInfo("a Git relay has ended").pipe(
                Effect.annotateLogs({ relay: id, why })
              )
            );
          };
          void forgotten();
          return { id, port: door.port };
        }),
      };
    })
  );
