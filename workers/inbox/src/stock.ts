import { Clock, Effect } from "effect";
import { call } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import type { Answer, Item } from "./contracts.ts";
import { InboxError } from "./contracts.ts";
import {
  askAnswer,
  askList,
  getPending,
  needsYouList,
} from "./stock-contracts.ts";
import type {
  AskEntry,
  NeedYouItem,
  PendingRecord,
} from "./stock-contracts.ts";
import { approvalItem, externalItem, questionItem } from "./stock-items.ts";

const failure = (reason: InboxError["reason"]) => new InboxError({ reason });

const read = <A>(effect: Effect.Effect<A, CallFailed, IIIWorker>) =>
  effect.pipe(Effect.mapError(() => failure("unavailable")));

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

const asksFor = (
  sessionId: string,
  state: "expired" | "open" = "open",
  cursor?: string
): Effect.Effect<readonly AskEntry[], InboxError, IIIWorker> =>
  read(
    call(
      askList,
      cursor === undefined
        ? { limit: 200, session_id: sessionId, state }
        : { cursor, limit: 200, session_id: sessionId, state }
    )
  ).pipe(
    Effect.flatMap((page) =>
      page.cursor === undefined
        ? Effect.succeed(page.entries)
        : asksFor(sessionId, state, page.cursor).pipe(
            Effect.map((rest) => [...page.entries, ...rest])
          )
    )
  );

const isSpecialAsk = (entry: AskEntry) =>
  entry.deliver_to !== undefined ||
  entry.permission !== undefined ||
  entry.trust !== undefined ||
  entry.terminal !== undefined ||
  entry.relay !== undefined ||
  entry.withdraw !== undefined;

const pendingFor = (
  source: NeedYouItem
): Effect.Effect<PendingRecord | undefined, InboxError, IIIWorker> => {
  const functionCallId = source.ref.function_call_id;
  if (functionCallId === undefined) {
    return Effect.succeed(undefined);
  }
  return read(
    call(getPending, {
      session_id: source.session_id,
      function_call_id: functionCallId,
    })
  ).pipe(Effect.map((result) => result?.pending));
};

/** Reads the stock harness index and turns its waiting records into Inbox items. */
export const stockItems = (): Effect.Effect<
  readonly Item[],
  InboxError,
  IIIWorker
> =>
  Effect.gen(function* readStockItems() {
    const { items } = yield* read(call(needsYouList, {}));
    const questionSources = items.filter((item) => item.kind === "question");
    const sessions = [
      ...new Set(questionSources.map((item) => item.session_id)),
    ];
    const asks = new Map<string, readonly AskEntry[]>();
    for (const sessionId of sessions) {
      asks.set(sessionId, [
        ...(yield* asksFor(sessionId)),
        ...(yield* asksFor(sessionId, "expired")),
      ]);
    }

    const now = yield* Clock.currentTimeMillis;
    const inboxItems: Item[] = [];
    for (const source of items) {
      if (source.kind === "approval") {
        const pending = yield* pendingFor(source);
        if (
          pending !== undefined &&
          pending.approved !== true &&
          pending.session_id === source.session_id &&
          pending.function_call_id === source.ref.function_call_id
        ) {
          inboxItems.push(approvalItem(source, pending));
        }
        continue;
      }
      if (source.kind !== "question") {
        inboxItems.push(externalItem(source));
        continue;
      }

      const questionId = source.ref.question_id;
      const entry = asks
        .get(source.session_id)
        ?.find(
          (candidate) =>
            candidate.session_id === source.session_id &&
            candidate.question_id === questionId
        );
      if (
        entry === undefined ||
        (entry.state !== "open" && entry.state !== "expired") ||
        isSpecialAsk(entry) ||
        entry.questions.length === 0
      ) {
        inboxItems.push(externalItem(source));
        continue;
      }
      inboxItems.push(questionItem(source, entry, now));
    }
    return inboxItems;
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
    const { items } = yield* read(call(needsYouList, {}));
    const source = items.find((item) => item.id === input.id);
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
