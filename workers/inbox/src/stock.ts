import { Clock, Effect, Result } from "effect";
import { call } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import { ACTION } from "./actions.ts";
import type { Answer, Item } from "./contracts.ts";
import { InboxError } from "./contracts.ts";
import { isOutside } from "./decide/gate.ts";
import { askAnswer } from "./stock-contracts.ts";
import type { AskEntry, NeedYouItem } from "./stock-contracts.ts";
import {
  approvalItem,
  expiredQuestionItem,
  externalItem,
  questionItem,
} from "./stock-items.ts";
import {
  asksFor,
  asksForSessions,
  isSpecialAsk,
  pendingFor,
  waiting,
} from "./stock-lookup.ts";
import type { AskLookup } from "./stock-lookup.ts";

const failure = (reason: InboxError["reason"]) => new InboxError({ reason });

const answerFailure = (error: CallFailed) => {
  const message = error.message.toLowerCase();
  if (message.includes("already answered") || message.includes("withdrawn")) {
    return failure("conflict");
  }
  if (message.includes("not found")) {
    return failure("missing");
  }
  if (message.includes("expired") || message.includes("deadline")) {
    return failure("expired");
  }
  return failure("unavailable");
};

interface RowResult {
  readonly item: Item | undefined;
  readonly stockAvailable: boolean;
}

const approvalRow = (
  source: NeedYouItem
): Effect.Effect<RowResult, never, IIIWorker> =>
  Effect.gen(function* readApprovalRow() {
    if (source.ref.function_call_id === undefined) {
      return { item: externalItem(source), stockAvailable: false };
    }
    const lookup = yield* Effect.result(pendingFor(source));
    if (Result.isFailure(lookup)) {
      return { item: externalItem(source), stockAvailable: false };
    }
    const pending = lookup.success;
    if (pending === undefined || pending.approved === true) {
      return { item: undefined, stockAvailable: true };
    }
    const matchesSource =
      pending.session_id === source.session_id &&
      pending.function_call_id === source.ref.function_call_id;
    return matchesSource
      ? { item: approvalItem(source, pending), stockAvailable: true }
      : { item: externalItem(source), stockAvailable: false };
  });

const questionRow = (
  source: NeedYouItem,
  asks: AskLookup | undefined,
  now: number
): RowResult => {
  const entry = asks?.entries.find(
    (candidate) =>
      candidate.session_id === source.session_id &&
      candidate.question_id === source.ref.question_id
  );
  if (
    entry === undefined ||
    isSpecialAsk(entry) ||
    entry.questions.length === 0
  ) {
    return {
      item: externalItem(source),
      stockAvailable: asks?.failed !== true,
    };
  }
  if (
    entry.state === "expired" ||
    (entry.state === "open" &&
      entry.expires_at !== undefined &&
      entry.expires_at <= now)
  ) {
    return { item: expiredQuestionItem(source, entry), stockAvailable: true };
  }
  if (entry.state !== "open") {
    return { item: externalItem(source), stockAvailable: true };
  }
  return { item: questionItem(source, entry, now), stockAvailable: true };
};

/**
 * What waits in a chat and is no held call: its chat is where the person deals with it. A card that
 * names a call may be a held one, whatever kind a later harness gives it.
 */
const isChatCard = (source: NeedYouItem) =>
  source.kind !== "approval" &&
  source.ref.function_call_id === undefined &&
  !isOutside(source);

/** Reads the stock harness index and turns its waiting records into Inbox items. */
export const stockItems = (): Effect.Effect<
  {
    /** What agents say only the person can do. Told of by conversation, not one by one. */
    readonly actions: readonly NeedYouItem[];
    /** The ids of the items that a chat's own notice could tell of. Never a held call's. */
    readonly chatCards: ReadonlySet<string>;
    /** The conversation each item waits in, by the item's id: a sub-agent's is the one it belongs to. */
    readonly chats: ReadonlyMap<string, string>;
    readonly items: readonly Item[];
    readonly stockAvailable: boolean;
    readonly unreadable: number;
  },
  InboxError,
  IIIWorker
> =>
  Effect.gen(function* readStockItems() {
    const { sources, unreadable } = yield* waiting;
    const { asks, stockAvailable: initialStockAvailable } =
      yield* asksForSessions(sources);
    let stockAvailable = initialStockAvailable && unreadable === 0;
    const now = yield* Clock.currentTimeMillis;
    const inboxItems: Item[] = [];
    for (const source of sources) {
      if (source.kind === "approval") {
        const row = yield* approvalRow(source);
        if (!row.stockAvailable) {
          stockAvailable = false;
        }
        if (row.item !== undefined) {
          inboxItems.push(row.item);
        }
        continue;
      }
      if (source.kind !== "question") {
        inboxItems.push(externalItem(source));
        continue;
      }

      const row = questionRow(source, asks.get(source.session_id), now);
      if (!row.stockAvailable) {
        stockAvailable = false;
      }
      if (row.item !== undefined) {
        inboxItems.push(row.item);
      }
    }
    const chatCards = new Set(
      sources.filter(isChatCard).map((source) => source.id)
    );
    const actions = sources.filter(
      (source) => source.kind === ACTION && chatCards.has(source.id)
    );
    return {
      actions,
      chats: new Map(
        sources.map(({ id, root_session_id: chat }) => [id, chat])
      ),
      chatCards,
      items: inboxItems,
      stockAvailable,
      unreadable,
    };
  });

type NativeReply = (typeof askAnswer.input.Type)["answers"][number];

const answerPayload = (
  entry: AskEntry,
  replies: Answer["replies"]
): Effect.Effect<readonly NativeReply[], InboxError> => {
  if (replies.length !== entry.questions.length) {
    return Effect.fail(failure("invalid"));
  }
  const answers: NativeReply[] = [];
  for (const [index, question] of entry.questions.entries()) {
    const reply = replies[index];
    if (reply === undefined) {
      return Effect.fail(failure("invalid"));
    }
    const { choices, text } = reply;
    if (text !== undefined) {
      if (text.trim().length === 0 || choices.length > 0) {
        return Effect.fail(failure("invalid"));
      }
      answers.push({ header: question.header, other: text });
      continue;
    }
    const unique = new Set(choices);
    if (
      choices.length === 0 ||
      unique.size !== choices.length ||
      (!question.multi_select && choices.length !== 1) ||
      choices.some(
        (choice) => !question.options.some((option) => option.label === choice)
      )
    ) {
      return Effect.fail(failure("invalid"));
    }
    if (question.multi_select) {
      answers.push({ header: question.header, choices });
    } else {
      const [choice] = choices;
      if (choice === undefined) {
        return Effect.fail(failure("invalid"));
      }
      answers.push({ header: question.header, choice });
    }
  }
  return Effect.succeed(answers);
};

/** Answers an ordinary open agent question through the harness's one-winner answer function. */
export const answerStock = (
  input: Answer
): Effect.Effect<Item, InboxError, IIIWorker> =>
  Effect.gen(function* answerStockCall() {
    const { sources } = yield* waiting;
    const source = sources.find((item) => item.id === input.id);
    if (source === undefined) {
      return yield* Effect.fail(failure("missing"));
    }
    if (source.kind !== "question" || source.ref.question_id === undefined) {
      return yield* Effect.fail(failure("invalid"));
    }

    const entries = yield* asksFor(source.session_id);
    const entry = entries.find(
      (candidate) =>
        candidate.session_id === source.session_id &&
        candidate.question_id === source.ref.question_id
    );
    if (entry === undefined) {
      const expiredEntries = yield* asksFor(source.session_id, "expired");
      if (
        expiredEntries.some(
          (candidate) =>
            candidate.session_id === source.session_id &&
            candidate.question_id === source.ref.question_id
        )
      ) {
        return yield* Effect.fail(failure("expired"));
      }
      return yield* Effect.fail(failure("missing"));
    }
    if (isSpecialAsk(entry) || entry.questions.length === 0) {
      return yield* Effect.fail(failure("invalid"));
    }
    if (entry.state === "expired") {
      return yield* Effect.fail(failure("expired"));
    }
    if (entry.state !== "open") {
      return yield* Effect.fail(failure("conflict"));
    }
    const now = yield* Clock.currentTimeMillis;
    if (entry.expires_at !== undefined && entry.expires_at <= now) {
      return yield* Effect.fail(failure("expired"));
    }

    const answers = yield* answerPayload(entry, input.replies);
    const settled = yield* call(askAnswer, {
      session_id: entry.session_id,
      question_id: entry.question_id,
      answers: [...answers],
      by: { channel: "control-plane" },
    }).pipe(Effect.mapError(answerFailure));
    if (settled.state !== "answered" || settled.outcome !== "answered") {
      return yield* Effect.fail(failure("external"));
    }

    return {
      ...questionItem(source, entry, now),
      status: "answered",
      replies: input.replies,
    };
  });
