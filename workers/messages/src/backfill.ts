// The backfill: every 10 minutes, on iii's cron, the hub pages history from the backends into the
// store, a bounded number of backend pages a run (backfillPages), resuming from the cursors the
// store keeps. Each run first records the accounts every running backend reports, so a new
// account's chats are listed; then pages the chat lists of accounts not listed to the end; then
// pages back the history of chats not read to the end, newest activity first, one page per chat
// a run, until a chat has no more or reaches backfillDays. A backend that cannot answer is passed
// over until the next run.
import { Clock, Effect, Result } from "effect";
import { sayingChanges } from "iii-effect";
import { cronForInterval, schedule } from "iii-effect-adapters/schedule";

import manifest from "../package.json" with { type: "json" };
import { ask, gather } from "./backends.ts";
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
  storeFailed,
} from "./store.ts";

const DAY = 86_400_000;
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
  yield* recordAccounts(accounts).pipe(Effect.mapError(storeFailed));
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
    yield* recordChats(answer.chats.map(tag(backend).chat)).pipe(
      Effect.mapError(storeFailed)
    );
    const more = answer.has_more && answer.older !== undefined;
    yield* moveAccount(account.id, {
      cursor: more ? answer.older : undefined,
      done: !more,
    }).pipe(Effect.mapError(storeFailed));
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
      yield* moveHistory(chat.id, undefined, read.to, {
        cursor: read.to.cursor,
        history: "reached",
      }).pipe(Effect.mapError(storeFailed));
    }
    return read.messages.length;
  });

/** One run of the backfill, within backfillPages backend pages. */
export const backfillHistory = Effect.gen(function* backfilling() {
  const { backfillDays, backfillPages } = yield* settings.get;
  if (backfillPages === 0) {
    yield* note({ backfill: false });
    return;
  }
  const accounts = yield* recordReportedAccounts;
  const tally = { chat_pages: 0, failed: 0, history_pages: 0, kept: 0 };
  let budget = backfillPages;
  for (const account of yield* accountsToBackfill(budget).pipe(
    Effect.mapError(storeFailed)
  )) {
    budget -= 1;
    const paged = yield* Effect.result(pageChats(account));
    tally[Result.isSuccess(paged) ? "chat_pages" : "failed"] += 1;
  }
  const oldest = (yield* Clock.currentTimeMillis) - backfillDays * DAY;
  const chats =
    budget > 0
      ? yield* chatsToBackfill(budget).pipe(Effect.mapError(storeFailed))
      : [];
  for (const chat of chats) {
    const paged = yield* Effect.result(pageHistory(chat, oldest));
    if (Result.isSuccess(paged)) {
      tally.history_pages += 1;
      tally.kept += paged.success;
    } else {
      tally.failed += 1;
    }
  }
  yield* note({ ...tally, accounts, backfill: true });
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
