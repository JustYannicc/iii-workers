// A link exists before the person posts its form. Once posted it follows one sign-in, even
// when two links reach the same waiting code. Keep only what the page may read, separately
// from OAuth state, codes, browser tabs and the answers to a worker's steps.
import { Clock, Context, Effect, Layer } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { accountAttempt } from "./contracts.ts";
import type { SignInFailed } from "./contracts.ts";
import { fromSaid } from "./failures.ts";
import { sayingOf } from "./said.ts";
import type { Said } from "./said.ts";

type Status = typeof accountAttempt.output.Type;
const TEN_MINUTES = 10 * 60_000;
const MOST = 2000;

interface Entry {
  until: number;
  status: Exclude<Status, { state: "gone" }>;
  link?: { account: string; declared: boolean };
  web?: { accountId: string; site: string };
}

export interface Progress {
  readonly id: string;
  readonly done: (account: string) => Effect.Effect<void>;
  readonly failed: (reason: Said) => Effect.Effect<void>;
}

const progress = (id: string, entry: Entry): Progress => {
  const { service } = entry.status;
  const end = (status: Entry["status"]) =>
    Effect.gen(function* ended() {
      const at = yield* Clock.currentTimeMillis;
      if (entry.status.state === "waiting") {
        entry.status = status;
        entry.until = at + TEN_MINUTES;
        delete entry.web;
      }
    });
  return {
    id,
    done: (account) => end({ account, service, state: "done" }),
    failed: (reason) =>
      end({
        reason: { key: sayingOf(reason).id, text: reason.text },
        service,
        state: "failed",
      }),
  };
};

const make = () => {
  // Two services in a suite can share a waiting PIN. Each link still names its own service.
  const entries = new Map<string, { service: string; entry: Entry }>();
  const tidy = (now: number) => {
    for (const [id, { entry }] of entries) {
      if (entry.until <= now) {
        entries.delete(id);
      }
    }
  };
  const start = (
    service: string,
    until: number,
    id: string = crypto.randomUUID(),
    extra: Pick<Entry, "link" | "web"> = {}
  ) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((at) => {
        tidy(at);
        const entry: Entry = {
          ...extra,
          status: { service, state: "waiting" },
          until,
        };
        entries.set(id, { service, entry });
        if (entries.size > MOST) {
          const oldest = entries.keys().next();
          if (oldest.done !== true) {
            entries.delete(oldest.value);
          }
        }
        return progress(id, entry);
      })
    );

  return {
    start,
    link: (service: string, account: string, declaredId?: string) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((at) =>
          start(
            service,
            at + (declaredId === undefined ? TEN_MINUTES : 300_000),
            declaredId,
            {
              link: { account, declared: declaredId !== undefined },
            }
          )
        ),
        Effect.map(({ id }) => id)
      ),
    // Claim only the original link. A reload, a changed account or a query naming a store's
    // own id cannot redirect a page already following another sign-in.
    claim: (
      id: string | undefined,
      service: string,
      account: string,
      declared: boolean
    ) =>
      Effect.gen(function* claimLink() {
        const at = yield* Clock.currentTimeMillis;
        if (id === undefined) {
          return;
        }
        const entry = entries.get(id)?.entry;
        if (
          entry === undefined ||
          entry.until <= at ||
          entry.status.service !== service ||
          entry.link?.account !== account ||
          entry.link.declared !== declared
        ) {
          return;
        }
        delete entry.link;
        return {
          ...progress(id, entry),
          follow: (target: string) =>
            Effect.sync(() => {
              const started = entries.get(target)?.entry;
              if (started !== undefined && entries.get(id)?.entry === entry) {
                entries.set(id, { service, entry: started });
              }
            }),
        };
      }),
    web: (service: string, site: string, accountId: string, expires?: string) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((at) => {
          const until = Date.parse(expires ?? "");
          return start(
            service,
            Number.isFinite(until) ? until : at + TEN_MINUTES,
            undefined,
            { web: { site, accountId } }
          );
        })
      ),
    // A later account under the same label cannot finish the old account's sign-in.
    webEnded: (
      site: string,
      record: { readonly account: string; readonly account_id?: string },
      reason?: Said
    ) =>
      Effect.gen(function* webEnded() {
        tidy(yield* Clock.currentTimeMillis);
        for (const [id, { entry }] of entries) {
          if (
            entry.web?.site === site &&
            entry.web.accountId === record.account_id
          ) {
            const waiting = progress(id, entry);
            yield* reason === undefined
              ? waiting.done(record.account)
              : waiting.failed(reason);
          }
        }
      }),
    read: (id: string) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((at): Status => {
          const found = entries.get(id);
          if (found === undefined || found.entry.until <= at) {
            entries.delete(id);
            return { service: "", state: "gone" };
          }
          return { ...found.entry.status, service: found.service };
        })
      ),
  };
};

export class Attempts extends Context.Service<
  Attempts,
  ReturnType<typeof make>
>()("connect/Attempts") {}
export const attemptsLive = Layer.sync(Attempts, make);

/** A refused form ends the link's wait even when the store never got as far as an id. */
export const followStart = <A, R>(
  start: Effect.Effect<A, SignInFailed, R>,
  query: Readonly<Record<string, string>>,
  service: string,
  account: string,
  idOf: (answer: A) => string
) =>
  Effect.gen(function* following() {
    const link = yield* (yield* Attempts).claim(
      query.attempt ?? query.track,
      service,
      account,
      query.attempt !== undefined
    );
    if (link === undefined) {
      return yield* start;
    }
    return yield* start.pipe(
      Effect.tapError((error) => link.failed(fromSaid(error))),
      Effect.tap((started) => link.follow(idOf(started)))
    );
  });

export const accountAttemptLive = implement(accountAttempt, ({ attempt }) =>
  Effect.gen(function* readAttempt() {
    const status = yield* (yield* Attempts).read(attempt);
    (yield* EvlogLogger).set({
      connect: { service: status.service, state: status.state },
    });
    return status;
  })
);
