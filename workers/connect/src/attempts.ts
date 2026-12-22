// A link exists before the person posts its form. Once posted it follows one sign-in, even
// when two links reach the same waiting code. Keep only what the page may read, separately
// from OAuth state, codes, browser tabs and the answers to a worker's steps.
import { Clock, Context, Effect, Layer } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { accountAttempt } from "./contracts.ts";
import type { SignInFailed } from "./contracts.ts";
import { fromSaid } from "./failures.ts";
import { say, sayingOf } from "./said.ts";
import type { Said } from "./said.ts";
import { webOpenings } from "./web-openings.ts";
import type { WebOpening } from "./web-openings.ts";

type Status = typeof accountAttempt.output.Type;
const TEN_MINUTES = 10 * 60_000;
const MOST = 2000;

interface Entry {
  until: number;
  status: Exclude<Status, { state: "gone" }>;
  timeout?: Said;
  link?: { account: string; declared: boolean };
  web?: {
    accountId: string;
    site: string;
    signIn: string | undefined;
    ambiguous?: boolean;
  };
}

export interface Progress {
  readonly id: string;
  /**
   * The person approved: it waits for the save, however long, and no longer ends with its code,
   * not even when a read at the deadline had already said so. `done` or `failed` must follow.
   */
  readonly approved: Effect.Effect<void>;
  readonly done: (account: string) => Effect.Effect<void>;
  readonly failed: (reason: Said, redirectUri?: string) => Effect.Effect<void>;
}

const failure = (service: string, reason: Said) => ({
  reason: { key: sayingOf(reason).id, text: reason.text },
  service,
  state: "failed" as const,
});

const finish = (entry: Entry, status: Entry["status"], at: number) => {
  if (entry.status.state === "waiting") {
    // A delayed timeout cannot restart the ten minutes the page has to read it.
    const ended = entry.timeout === undefined ? at : Math.min(at, entry.until);
    entry.status = status;
    entry.until = ended + TEN_MINUTES;
    delete entry.timeout;
    delete entry.web;
  }
};

// A read or cleanup can reach the deadline before the poller reports the timeout.
const expired = (entry: Entry, now: number) => {
  if (entry.timeout !== undefined && entry.until <= now) {
    finish(entry, failure(entry.status.service, entry.timeout), entry.until);
  }
  return entry.until <= now;
};

const finishWeb = (
  entry: Entry,
  account: string,
  reason: Said | undefined,
  at: number
) => {
  const { service } = entry.status;
  finish(
    entry,
    reason === undefined
      ? { account, service, state: "done" }
      : failure(service, reason),
    at
  );
};

const progress = (id: string, entry: Entry): Progress => {
  const { service } = entry.status;
  const end = (status: Entry["status"]) =>
    Effect.gen(function* ended() {
      finish(entry, status, yield* Clock.currentTimeMillis);
    });
  return {
    id,
    approved: Effect.sync(() => {
      entry.status = { service, state: "waiting" };
      entry.until = Number.POSITIVE_INFINITY;
      delete entry.timeout;
    }),
    done: (account) => end({ account, service, state: "done" }),
    failed: (reason, redirectUri) => {
      const status = failure(service, reason);
      return end(
        redirectUri === undefined
          ? status
          : { ...status, redirect_uri: redirectUri }
      );
    },
  };
};

const make = () => {
  const openings = webOpenings();
  // Two services in a suite can share a waiting PIN. Each link still names its own service.
  const entries = new Map<string, { service: string; entry: Entry }>();
  const tidy = (now: number) => {
    for (const [id, { entry }] of entries) {
      if (expired(entry, now)) {
        entries.delete(id);
      }
    }
  };
  const start = (
    service: string,
    until: number,
    id: string = crypto.randomUUID(),
    extra: Pick<Entry, "link" | "web" | "timeout"> = {},
    opening?: WebOpening
  ) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((at) => {
        tidy(at);
        const entry: Entry = {
          ...extra,
          status: { service, state: "waiting" },
          until,
        };
        // Older keepers answer only by account. Once two waits overlap, even
        // the first one's timeout cannot make a late answer safe to assign.
        const { web } = entry;
        if (web !== undefined && web.signIn === undefined) {
          for (const { entry: other } of entries.values()) {
            if (
              other.web?.site === web.site &&
              other.web.accountId === web.accountId &&
              other.web.signIn === undefined
            ) {
              other.web.ambiguous = true;
              web.ambiguous = true;
            }
          }
        }
        if (web?.signIn !== undefined) {
          const early = opening?.results.get(web.signIn);
          if (early !== undefined && early.at < until) {
            finishWeb(entry, early.account, early.reason, early.at);
          }
        }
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
          forget: () => Effect.sync(() => entries.delete(id)),
          follow: (target: string) =>
            Effect.sync(() => {
              const started = entries.get(target)?.entry;
              if (started !== undefined && entries.get(id)?.entry === entry) {
                entries.set(id, { service, entry: started });
              }
            }),
        };
      }),
    opening: openings.begin,
    withWebResult: openings.withResult,
    web: (
      service: string,
      opening: WebOpening,
      signIn?: string,
      expires?: string,
      attempt?: string
    ) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((at) => {
          const { site, accountId } = opening;
          const until = Date.parse(expires ?? "");
          return start(
            service,
            Number.isFinite(until) ? until : at + TEN_MINUTES,
            attempt,
            {
              timeout: say("sign-in.expired"),
              web: { site, accountId, signIn },
            },
            opening
          );
        })
      ),
    // A later account under the same label cannot finish the old account's sign-in.
    webEnded: (
      site: string,
      record: { readonly account: string; readonly account_id?: string },
      results: ReadonlyMap<string | undefined, Said | undefined>
    ) =>
      Effect.gen(function* webEnded() {
        const at = yield* Clock.currentTimeMillis;
        tidy(at);
        if (openings.note(site, record, results, at)) {
          return;
        }
        for (const { entry } of entries.values()) {
          const { web } = entry;
          if (
            web?.site === site &&
            web.accountId === record.account_id &&
            web.ambiguous !== true &&
            results.has(web.signIn)
          ) {
            finishWeb(entry, record.account, results.get(web.signIn), at);
          }
        }
      }),
    read: (id: string) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((at): Status => {
          const found = entries.get(id);
          if (found === undefined || expired(found.entry, at)) {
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
