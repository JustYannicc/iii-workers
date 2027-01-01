// The backfill: every 10 minutes, on iii's cron, the hub pages history from the backends into the
// store, a bounded number of backend pages a run (backfillPages), resuming from the cursors the
// store keeps. Each run first records the accounts every running backend reports, so a new
// account's chats are listed; then pages the chat lists of accounts not listed to the end; then
// pages back the history of chats not read to the end, newest activity first, one page per chat
// a run, until a chat has no more or reaches backfillDays. A backend that cannot answer is passed
// over until the next run. Before all that it reads again the gaps left while the history was
// away (gaps.ts), newest first down to each gap's time, and clears each it got through. While the
// history is away, the backfill pauses. While it is off, none of this is served (hub.ts).
import { Clock, Effect, Result } from "effect";
import { call, sayingChanges } from "iii-effect";
import { cronForInterval, schedule } from "iii-effect-adapters/schedule";

import manifest from "../package.json" with { type: "json" };
import { ask, gather } from "./backends.ts";
import { gapsWaiting, settleGap } from "./gaps.ts";
import type { Gap } from "./gaps.ts";
import { stored, whenUsable } from "./history-state.ts";
import { readThrough } from "./history.ts";
import { split, tag } from "./ids.ts";
import { BackendUnavailable } from "./model.ts";
import { note } from "./route.ts";
import { settings } from "./settings.ts";
import {
  accountsToBackfill,
  chatsToBackfill,
  moveAccount,
  moveHistory,
  recordAccounts,
  recordChats,
  forget,
  keepMessages,
} from "./store.ts";

const DAY = 86_400_000;
/** How often the backfill runs. */
const EVERY_MS = 600_000;
/** Chats asked for in one page of an account's chat list: the most a backend gives. */
const CHATS_PAGE = 100;

/** Records the accounts every running backend reports now; one that cannot answer is left out. */
export const recordReportedAccounts = Effect.gen(function* reporting() {
  const gathered = yield* gather((backend) =>
    ask(backend, (b) => b.accounts, {})
  ).pipe(
    sayingChanges("the backends' accounts, for the backfill"),
    Effect.orElseSucceed(() => ({ answers: [], unanswered: [] }))
  );
  const accounts = gathered.answers.flatMap(({ answer, backend }) =>
    answer.accounts.map(tag(backend).account)
  );
  yield* stored(recordAccounts(accounts));
  return accounts.length;
});

/** One page of an account's chats, recorded, and the account moved on. */
const pageChats = (account: {
  readonly chats_cursor: string | null;
  readonly id: string;
}) =>
  Effect.gen(function* paging() {
    const { backend, native } = yield* split(account.id);
    const asked = { account: native, limit: CHATS_PAGE };
    const answer = yield* ask(
      backend,
      (b) => b.chats,
      account.chats_cursor === null
        ? asked
        : { ...asked, cursor: account.chats_cursor }
    );
    yield* stored(recordChats(answer.chats.map(tag(backend).chat)));
    const more = answer.has_more && answer.older !== undefined;
    yield* stored(
      moveAccount(account.id, {
        cursor: more ? answer.older : undefined,
        done: !more,
      })
    );
  });

/** One page back of a chat's history, kept; past backfillDays the chat waits for a reader. */
const pageHistory = (
  chat: { readonly history_cursor: string | null; readonly id: string },
  oldest: number
) =>
  Effect.gen(function* paging() {
    const from = { cursor: chat.history_cursor ?? undefined };
    const read = yield* readThrough(chat.id, from);
    const times = read.messages.map((each) => Date.parse(each.sent_at));
    if (read.to.history === "paging" && Math.min(...times) < oldest) {
      yield* stored(
        moveHistory(chat.id, undefined, read.to, {
          cursor: read.to.cursor,
          history: "reached",
        })
      );
    }
    return read.messages.length;
  });

/**
 * Reads one gap again, newest first, within `budget` backend pages: down to its time (or
 * backfillDays, whichever is later), then takes the deleted messages' content out and clears it.
 * Short of that it keeps where it got. Answers the pages it read.
 */
const fillGap = (gap: Gap, budget: number, oldest: number) =>
  Effect.gen(function* filling() {
    const { backend, native } = yield* split(gap.chat);
    const until = Math.max(gap.from_ms, oldest);
    let { cursor } = gap;
    let pages = 0;
    while (pages < budget) {
      pages += 1;
      const answer = yield* ask(
        backend,
        (b) => b.list,
        cursor === undefined ? { chat: native } : { chat: native, cursor }
      );
      yield* stored(
        keepMessages(backend, answer.messages.map(tag(backend).message))
      );
      const times = answer.messages.map((each) => Date.parse(each.sent_at));
      const more =
        answer.has_more &&
        answer.older !== undefined &&
        // A page of reactions or edits alone has no message: what was missed is further back.
        Math.min(...times) >= until;
      if (!more) {
        for (const id of gap.deleted) {
          yield* stored(forget(backend, gap.chat, id));
        }
        yield* settleGap(gap, undefined);
        return { done: true, pages };
      }
      ({ older: cursor } = answer);
    }
    const { cursor: _was, ...rest } = gap;
    yield* settleGap(gap, cursor === undefined ? rest : { ...rest, cursor });
    return { done: false, pages };
  });

/**
 * How a run of the backfill goes at its gaps: how many may fail before it leaves the rest, half its
 * pages rounded up, and which comes first, further on at each run so that every one is tried in time. A run of
 * one page cannot be halved: every second one leaves the gaps alone.
 */
export const gapTurn = (pages: number, waiting: number, now: number) => {
  const run = Math.floor(now / EVERY_MS);
  const mayFail = pages === 1 ? run % 2 : Math.ceil(pages / 2);
  const turn = pages === 1 ? Math.floor(run / 2) : run * mayFail;
  return { first: waiting === 0 ? 0 : turn % waiting, mayFail };
};

/** One run of the backfill, within backfillPages backend pages; paused while the history is away. */
export const backfillHistory = Effect.gen(function* backfilling() {
  const { backfillDays, backfillPages } = yield* settings.get;
  if (backfillPages === 0) {
    yield* note({ backfill: false });
    return;
  }
  const usable = yield* Effect.result(whenUsable);
  if (usable._tag === "Failure") {
    yield* note({ backfill: false, history_away: true });
    return;
  }
  const oldest = (yield* Clock.currentTimeMillis) - backfillDays * DAY;
  const tally = {
    chat_pages: 0,
    failed: 0,
    gap_pages: 0,
    gaps_filled: 0,
    history_pages: 0,
    kept: 0,
  };
  let budget = backfillPages;
  const gaps = yield* gapsWaiting.pipe(
    sayingChanges("the history's gaps, for the backfill", { say: "kind" }),
    Effect.orElseSucceed((): Gap[] => [])
  );
  // Gaps of a network that stays silent keep neither the other gaps nor the rest waiting.
  const now = yield* Clock.currentTimeMillis;
  const { first, mayFail } = gapTurn(backfillPages, gaps.length, now);
  for (const gap of [...gaps.slice(first), ...gaps.slice(0, first)]) {
    if (budget === 0 || tally.failed === mayFail) {
      break;
    }
    const filled = yield* Effect.result(fillGap(gap, budget, oldest));
    if (Result.isSuccess(filled)) {
      budget -= filled.success.pages;
      tally.gap_pages += filled.success.pages;
      tally.gaps_filled += filled.success.done ? 1 : 0;
    } else {
      budget -= 1;
      tally.failed += 1;
    }
  }
  const accounts = yield* recordReportedAccounts;
  for (const account of yield* stored(accountsToBackfill(budget))) {
    budget -= 1;
    const paged = yield* Effect.result(pageChats(account));
    tally[Result.isSuccess(paged) ? "chat_pages" : "failed"] += 1;
  }
  const chats = budget > 0 ? yield* stored(chatsToBackfill(budget)) : [];
  for (const chat of chats) {
    const paged = yield* Effect.result(pageHistory(chat, oldest));
    if (Result.isSuccess(paged)) {
      tally.history_pages += 1;
      tally.kept += paged.success;
    } else {
      tally.failed += 1;
    }
  }
  yield* note({ ...tally, accounts, backfill: true, gaps: gaps.length });
});

/** The backfill, every 10 minutes on iii's cron; calling its function with `{}` runs it now. */
export const backfill = schedule(
  {
    cron: Result.getOrThrow(cronForInterval("10 minutes")),
    description:
      "Pages message history from the backends into the hub's store, within the backfillPages setting, from where the last run stopped.",
    error: BackendUnavailable,
    id: `${manifest.name}::history::backfill`,
    // A run by hand only runs early what the schedule would run anyway.
    manual: "allow",
  },
  () => backfillHistory
);

/**
 * Once the history's tables exist: when gaps wait, the backfill runs now (through its function, so
 * it never runs beside a scheduled run), not at the next tick.
 */
export const fillGapsNow = gapsWaiting.pipe(
  Effect.flatMap((gaps) =>
    gaps.length === 0 ? Effect.void : call(backfill.spec, {})
  )
);
