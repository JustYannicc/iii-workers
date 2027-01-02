// A link exists before the person posts its form. Once posted it follows one sign-in, even
// when two links reach the same waiting code. Keep only what the page may read, separately
// from OAuth state, codes, browser tabs and the answers to a worker's steps.
import { Clock, Context, Effect, Layer, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { accountAttempt } from "./contracts.ts";
import type { SignInFailed } from "./contracts.ts";
import { fromSaid } from "./failures.ts";
import { keptAttempt } from "./kept-sign-ins.ts";
import type { PageResponse } from "./pages.ts";
import { say, sayingOf } from "./said.ts";
import type { Said } from "./said.ts";
import { StartedFrom } from "./sign-in-origin.ts";
import { webOpenings } from "./web-openings.ts";
import type { WebOpening } from "./web-openings.ts";

type Status = typeof accountAttempt.output.Type;
const TEN_MINUTES = 10 * 60_000;
/** mcp-client keeps a sign-in for ten minutes, then waits up to 30 seconds for the server. */
const MCP_SIGN_IN = 11 * 60_000;
const MOST = 2000;

/** How long a tab coming back waits for the page that started its sign-in to ask how it ended. */
const ASKS_WITHIN_MS = 2000;
const LOOK_EVERY_MS = 50;

interface Entry {
  until: number;
  status: Exclude<Status, { state: "gone" }>;
  timeout?: Said;
  link?: { account: string; declared: boolean };
  /** The listed console it was started in, where its tab goes back to (consoles.ts). */
  console?: string;
  /** A page read how it ended. */
  seen?: true;
  /** How often a page asked how it stands. */
  asked?: number;
  /** Started on its row, which shows its code: its tab goes back while it still waits too. */
  row?: true;
  /** Connect's own page for how it ended, shown when no console is known to go back to. */
  page?: PageResponse;
  /** What the same press asks the provider for next: the page that says so and goes there. */
  step?: PageResponse;
  /** A sign-in mcp-client runs: the account, by its label and its entry's full name there. */
  mcp?: {
    readonly label: string;
    readonly server: string;
    readonly manualFingerprint?: string;
  };
  /** The person ended it on Connections: no page says that it failed. */
  cancelled?: true;
  web?: {
    accountId: string;
    site: string;
    signIn: string | undefined;
    ambiguous?: boolean;
  };
}

export interface Progress {
  readonly id: string;
  /** The service whose row on Connections follows it. */
  readonly service: string;
  /**
   * The person approved: it waits for the save, however long, and no longer ends with its code,
   * not even when a read at the deadline had already said so. `done` or `failed` must follow.
   */
  readonly approved: Effect.Effect<void>;
  /** It waits until then: a press that goes on to another sign-in waits for that one. */
  readonly until: (until: number) => Effect.Effect<void>;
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
    service,
    approved: Effect.sync(() => {
      entry.status = { service, state: "waiting" };
      entry.until = Number.POSITIVE_INFINITY;
      delete entry.timeout;
      delete entry.seen;
      delete entry.page;
    }),
    until: (until) =>
      Effect.sync(() => {
        if (entry.status.state === "waiting") {
          entry.until = until;
        }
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
    extra: Pick<Entry, "link" | "mcp" | "web" | "timeout"> = {},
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

  const cameFrom = (id: string, console: string | undefined) => {
    const entry = entries.get(id)?.entry;
    if (entry !== undefined && console !== undefined) {
      // Two links can share one waiting code: the console it was asked for in first stays.
      entry.console ??= console;
    }
  };

  const seen = (id: string) => entries.get(id)?.entry.seen === true;
  const asked = (id: string) => entries.get(id)?.entry.asked ?? 0;

  return {
    start,
    link: (
      service: string,
      account: string,
      declaredId?: string,
      console?: string
    ) =>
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
        Effect.map(({ id }) => {
          cameFrom(id, console);
          return id;
        })
      ),
    /** Follows an attempt under another id too: that of the link it was started from. */
    alsoAs: (id: string, target: string) =>
      Effect.sync(() => {
        const found = entries.get(target);
        if (found !== undefined) {
          entries.set(id, found);
        }
      }),
    /** The listed console a sign-in was started in. Its tab goes back there and nowhere else. */
    cameFrom: (id: string, console: string | undefined) =>
      Effect.sync(() => {
        cameFrom(id, console);
      }),
    /** Forgets a sign-in that did not start. */
    forget: (id: string) =>
      Effect.sync(() => {
        entries.delete(id);
      }),
    /**
     * A sign-in mcp-client runs. It has no sentence for running out: a client that does not send
     * its tab back says nothing here, so the account may be connected by then.
     */
    mcp: (service: string, account: NonNullable<Entry["mcp"]>) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((at) =>
          start(service, at + MCP_SIGN_IN, undefined, { mcp: account })
        ),
        Effect.map(({ id }) => id)
      ),
    /** A sign-in mcp-client still runs, and how to end it: connected without a reason. */
    waitingMcp: (id = "") =>
      Clock.currentTimeMillis.pipe(
        Effect.map((at) => {
          const entry = entries.get(id)?.entry;
          if (
            entry?.mcp === undefined ||
            expired(entry, at) ||
            entry.status.state !== "waiting"
          ) {
            return Option.none();
          }
          const { label, server, manualFingerprint } = entry.mcp;
          const { service } = entry.status;
          return Option.some({
            manualFingerprint,
            end: (reason: Said | undefined) =>
              Effect.gen(function* endMcp() {
                finish(
                  entry,
                  reason === undefined
                    ? { account: label, service, state: "done" }
                    : { ...failure(service, reason), account: label },
                  yield* Clock.currentTimeMillis
                );
              }),
            server,
            service,
          });
        })
      ),
    /** A sign-in by code its row on Connections follows, and the listed console that row is in. */
    onRow: (id: string, console: string | undefined) =>
      Effect.sync(() => {
        const entry = entries.get(id)?.entry;
        if (entry !== undefined) {
          entry.row = true;
          // The same waiting code asked for again: the tab goes to where it was asked for last.
          if (console !== undefined) {
            entry.console = console;
          }
        }
      }),
    /** Keeps the first page made for a sign-in that ended; false for one no longer known. */
    keepPage: (id: string, page: PageResponse) =>
      Effect.sync(() => {
        const entry = entries.get(id)?.entry;
        if (entry === undefined || entry.status.state === "waiting") {
          return false;
        }
        entry.page ??= page;
        return true;
      }),
    /** The page that takes a sign-in's tab to the next one of the same press, or none any more. */
    setStep: (id: string, step: PageResponse | undefined) =>
      Effect.sync(() => {
        const entry = entries.get(id)?.entry;
        if (entry === undefined) {
          return;
        }
        if (step === undefined) {
          delete entry.step;
        } else {
          entry.step = step;
        }
      }),
    stepOf: (id = "") =>
      Clock.currentTimeMillis.pipe(
        Effect.map((at) => {
          const entry = entries.get(id)?.entry;
          return Option.fromNullishOr(
            entry === undefined ||
              expired(entry, at) ||
              entry.status.state !== "waiting"
              ? undefined
              : entry.step
          );
        })
      ),
    pageOf: (id = "") =>
      Clock.currentTimeMillis.pipe(
        Effect.map((at) => {
          const entry = entries.get(id)?.entry;
          return Option.fromNullishOr(
            entry === undefined || expired(entry, at) ? undefined : entry.page
          );
        })
      ),
    /**
     * Where the tab of a sign-in that finished goes, or of one its row follows: its console and
     * service, when the console is known.
     */
    backTo: (id = "") =>
      Clock.currentTimeMillis.pipe(
        Effect.map((at) =>
          Option.fromNullishOr(entries.get(id)).pipe(
            Option.filter(
              ({ entry }) =>
                !expired(entry, at) &&
                (entry.row === true || entry.status.state !== "waiting")
            ),
            Option.flatMap(({ entry, service }) =>
              Option.fromNullishOr(entry.console).pipe(
                Option.map((console) => ({ console, service }))
              )
            )
          )
        )
      ),
    /**
     * Whether an open page has the result of a sign-in that ended: it read it already, or reads
     * it as soon as `tell` says so. A page that was closed, or cannot ask, does not. For one that
     * still waits on its row, whether a page asks about it now.
     */
    followed: <E, R>(id: string, tell: Effect.Effect<unknown, E, R>) =>
      Effect.gen(function* followed() {
        if (seen(id)) {
          return true;
        }
        const before = asked(id);
        const from = yield* Clock.currentTimeMillis;
        const told = yield* tell.pipe(
          Effect.timeout(ASKS_WITHIN_MS),
          Effect.option
        );
        if (Option.isNone(told)) {
          return seen(id);
        }
        while (!seen(id) && asked(id) === before) {
          if ((yield* Clock.currentTimeMillis) - from >= ASKS_WITHIN_MS) {
            return false;
          }
          yield* Effect.sleep(LOOK_EVERY_MS);
        }
        return true;
      }),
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
          origin:
            entry.console === undefined
              ? { link: id }
              : { console: entry.console, link: id },
          forget: () => Effect.sync(() => entries.delete(id)),
          follow: (target: string) =>
            Effect.sync(() => {
              const started = entries.get(target)?.entry;
              if (started !== undefined && entries.get(id)?.entry === entry) {
                cameFrom(target, entry.console);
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
    /** The person ended this website sign-in: a page that still follows it stops, with nothing said. */
    webCancelled: (accountId: string, signIn: string) =>
      Effect.gen(function* webCancelled() {
        const at = yield* Clock.currentTimeMillis;
        for (const { entry } of entries.values()) {
          if (
            entry.web?.accountId === accountId &&
            entry.web.signIn === signIn
          ) {
            entry.cancelled = true;
            entry.until = at + TEN_MINUTES;
            delete entry.timeout;
            delete entry.web;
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
          if (found.entry.cancelled === true) {
            return { cancelled: true, service: "", state: "gone" };
          }
          found.entry.asked = (found.entry.asked ?? 0) + 1;
          if (found.entry.status.state !== "waiting") {
            found.entry.seen = true;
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
      Effect.provideService(StartedFrom, link.origin),
      Effect.tapError((error) => link.failed(fromSaid(error))),
      Effect.tap((started) => link.follow(idOf(started)))
    );
  });

/** How a sign-in stands that began before connect restarted, until its answer brings it back. */
const beforeRestart = Effect.fnUntraced(function* beforeRestart(id: string) {
  const at = yield* Clock.currentTimeMillis;
  return Option.match(yield* keptAttempt(id), {
    onNone: (): Status => ({ service: "", state: "gone" }),
    onSome: ({ expiresAt, follows }): Status =>
      expiresAt > at
        ? { service: follows, state: "waiting" }
        : failure(follows, say("sign-in.expired")),
  });
});

export const accountAttemptLive = implement(accountAttempt, ({ attempt }) =>
  Effect.gen(function* readAttempt() {
    const held = yield* (yield* Attempts).read(attempt);
    const status =
      held.state === "gone" && held.cancelled !== true
        ? yield* beforeRestart(attempt)
        : held;
    (yield* EvlogLogger).set({
      connect: { service: status.service, state: status.state },
    });
    return status;
  })
);
