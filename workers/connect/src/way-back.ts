// The way back after a sign-in. A sign-in started on Connections ends there: its tab is sent to the
// callback's own path again, naming only the attempt, so what the provider sent back (its code and
// state) is in no address the browser keeps. The path is the callback's because every front that
// lets a sign-in finish already lets it through. There connect says that the attempt ended: the
// page that started it, if still open, asks how at once, and this tab closes itself. When no page
// asks, this tab goes to that console instead. Connect's own page stays only when it does not know
// the console, or was not told it may send a browser there.
import { createHash } from "node:crypto";

import { Clock, Effect, Option } from "effect";
import { EvlogLogger, raise } from "iii-effect";

import { publicUrl } from "./accounts.ts";
import { Attempts } from "./attempts.ts";
import { attemptUri, callbackUri } from "./callback.ts";
import { connectionsAt } from "./consoles.ts";
import { attemptEnded } from "./contracts.ts";
import { endedAtMcpClient } from "./mcp-way-back.ts";
import { Operator } from "./operator.ts";
import * as pages from "./pages.ts";
import type { PageResponse } from "./pages.ts";
import { say } from "./said.ts";

/** Connections in the main console, for a page with no sign-in to go back to. */
const mainConnections = Effect.gen(function* mainConnections() {
  const [main] = (yield* Operator).consoles;
  return main === undefined ? undefined : connectionsAt(main);
});

/** One of connect's own pages, with a button to Connections when a console is listed. */
export const ownPage = Effect.fnUntraced(function* ownPage(page: PageResponse) {
  return pages.withConsole(page, yield* mainConnections);
});

/** The outcome of a sign-in connect does not know, or no longer: it ran out, or connect restarted. */
const EXPIRED = "expired";

/** How long an answer waits before its page says that something is wrong. */
const LONG_MS = 30_000;
/** Since when each answer waits, by a digest of its state; as many as connect lets wait at once. */
const waitingSince = new Map<string, number>();
const MOST_WAITING = 200;

const digestOf = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** The page of an answer that waits, which says after a while what to do. */
export const waitingPage = Effect.fnUntraced(function* waitingPage(
  state: string | undefined
) {
  const now = yield* Clock.currentTimeMillis;
  const key = digestOf(state ?? "");
  const since = waitingSince.get(key) ?? now;
  // Set again last, so the ones nobody asks about any more go first.
  waitingSince.delete(key);
  waitingSince.set(key, since);
  const [oldest] = waitingSince.keys();
  if (waitingSince.size > MOST_WAITING && oldest !== undefined) {
    waitingSince.delete(oldest);
  }
  const long = now - since >= LONG_MS;
  return pages.finishingPage(
    {
      long,
      text: say(long ? "sign-in-here.finishing-long" : "sign-in-here.finishing")
        .text,
    },
    yield* mainConnections
  );
});

/** Says that a sign-in ran out, with Connections, where it is started again, one press away. */
export const expiredPage = Effect.gen(function* expiredPage() {
  return pages.expiredPage(say("sign-in.expired").text, yield* mainConnections);
});

/**
 * Says that a sign-in ended, and whether the page that started it is still open: an open one asks
 * how it ended at once.
 */
export const tellPage = Effect.fnUntraced(function* tellPage(attempt: string) {
  return yield* (yield* Attempts).followed(
    attempt,
    raise(attemptEnded, { attempt }).pipe(
      Effect.tapError(() =>
        Effect.logWarning("the page was not told the sign-in ended")
      )
    )
  );
});

/** An empty fragment at the end keeps a browser from carrying over what a provider put after a #. */
const withoutFragment = (address: string) => `${address}#`;

const toBack = Effect.fnUntraced(function* toBack(attempt: string) {
  return pages.redirect(withoutFragment(attemptUri(yield* publicUrl, attempt)));
});

/** The way back for a sign-in that ended, or `page` when connect knows none. */
export const backOr = Effect.fnUntraced(function* backOr(
  attempt: string | undefined,
  page: PageResponse
) {
  const back = yield* (yield* Attempts).backTo(attempt);
  return attempt === undefined || Option.isNone(back)
    ? yield* ownPage(page)
    : yield* toBack(attempt);
});

/**
 * The way back from the callback, whose address holds the provider's code and state: whatever is
 * shown, the tab leaves that address first. Connect's own page is kept to be shown there.
 */
export const leaveCallback = Effect.fnUntraced(function* leaveCallback(
  attempt: string | undefined,
  page: PageResponse
) {
  if (
    attempt !== undefined &&
    (yield* (yield* Attempts).keepPage(attempt, page))
  ) {
    return yield* toBack(attempt);
  }
  // No attempt keeps the page: a word says which one to show.
  const url = new URL(callbackUri(yield* publicUrl));
  url.searchParams.set(
    "outcome",
    page.status_code < 400 ? "connected" : EXPIRED
  );
  return pages.redirect(withoutFragment(url.href));
});

/** The tab leaves the callback for the page that takes it to the next sign-in of the same press. */
export const toStep = Effect.fnUntraced(function* toStep(
  attempt: string,
  page: PageResponse
) {
  yield* (yield* Attempts).setStep(attempt, page);
  return yield* toBack(attempt);
});

/** Whether a request to the callback carries a provider's answer, which no page may stay at. */
export const fromProvider = (query: Readonly<Record<string, string>>) =>
  query.state !== undefined ||
  query.code !== undefined ||
  query.error !== undefined;

/**
 * Whether a request to the callback is a sign-in's tab coming back, not a provider's answer: it
 * names an attempt, or only an outcome when whoever sent it no longer knows which. The bare address
 * is neither. It stays a refusal, by which a deployment's checks tell that connect answers there.
 */
export const comesBack = (query: Readonly<Record<string, string>>) =>
  !fromProvider(query) &&
  (query.attempt !== undefined || query.outcome !== undefined);

/** Closes the tab of a sign-in that ended, or sends it to its console, or shows how it ended. */
export const comeBack = Effect.fnUntraced(function* comeBack({
  attempt,
  outcome,
}: Readonly<Record<string, string>>) {
  const log = yield* EvlogLogger;
  const attempts = yield* Attempts;
  // Not over yet: the same press goes on to its next sign-in.
  const step = yield* attempts.stepOf(attempt);
  if (Option.isSome(step)) {
    log.set({ connect: { back: "next" } });
    return step.value;
  }
  yield* endedAtMcpClient(attempt, outcome);
  const back = yield* attempts.backTo(attempt);
  if (attempt === undefined || Option.isNone(back)) {
    const kept = yield* attempts.pageOf(attempt);
    if (Option.isSome(kept)) {
      log.set({ connect: { back: "own_page" } });
      return yield* ownPage(kept.value);
    }
    if (attempt === undefined && outcome === EXPIRED) {
      log.set({ connect: { back: "expired" } });
      return yield* expiredPage;
    }
    // Which sign-in it was is not known any more: Connections shows where each account stands.
    log.set({ connect: { back: "unknown" } });
    const main = yield* mainConnections;
    return main === undefined
      ? pages.donePage(
          "You can close this tab",
          "Connections shows whether the account is connected."
        )
      : pages.redirect(main);
  }
  const connections = connectionsAt(back.value.console, {
    attempt,
    service: back.value.service,
  });
  const followed = yield* tellPage(attempt);
  log.set({ connect: { back: followed ? "closed" : "console" } });
  return followed
    ? pages.closingPage(connections)
    : pages.redirect(connections);
});
