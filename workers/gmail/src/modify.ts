// Changing messages and conversations. Every change is a label change in Gmail (INBOX, UNREAD,
// STARRED, TRASH and the person's own).
// https://developers.google.com/workspace/gmail/api/guides/labels
import { Effect, Option, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { leftTo } from "./asks.ts";
import { AT_ONCE, ME, Message } from "./google.ts";
import {
  ConflictingChanges,
  LabelNotFound,
  OnlyDrafts,
} from "./label-failures.ts";
import { labelsOf } from "./labels.ts";
import { modifyMessages, modifyThreads } from "./modify-contracts.ts";
import { outcomeOf, outcomesIn } from "./outcomes.ts";
import type { Outcome } from "./outcomes.ts";
import { service } from "./service.ts";
import { reportSpam } from "./spam-contracts.ts";
import { takesAll } from "./takes.ts";

type Category = "primary" | "social" | "promotions" | "updates" | "forums";

// The inbox tabs are system labels; Primary is CATEGORY_PERSONAL.
const TABS: Readonly<Record<Category, string>> = {
  forums: "CATEGORY_FORUMS",
  primary: "CATEGORY_PERSONAL",
  promotions: "CATEGORY_PROMOTIONS",
  social: "CATEGORY_SOCIAL",
  updates: "CATEGORY_UPDATES",
};

const tab = (category: Category | undefined) =>
  category === undefined
    ? { add: [], remove: [] }
    : {
        add: [TABS[category]],
        remove: Object.values(TABS).filter((each) => each !== TABS[category]),
      };

export const SPAM = "SPAM";
const TRASH = "TRASH";

/** Reporting spam moves it to Spam and out of the inbox; not spam is the way back. */
export const spam = (value: boolean | undefined) => {
  if (value === undefined) {
    return { add: [], remove: [] };
  }
  return value
    ? { add: [SPAM], remove: ["INBOX"] }
    : { add: ["INBOX"], remove: [SPAM] };
};

interface Changes {
  readonly account?: string | undefined;
  readonly add_labels?: readonly string[] | undefined;
  readonly archive?: boolean | undefined;
  readonly category?: Category | undefined;
  readonly important?: boolean | undefined;
  readonly read?: boolean | undefined;
  readonly spam?: boolean | undefined;
  readonly remove_labels?: readonly string[] | undefined;
  readonly starred?: boolean | undefined;
  readonly trash?: boolean | undefined;
}

const flag = (
  value: boolean | undefined,
  label: string,
  whenTrue: "add" | "remove"
): { add: string[]; remove: string[] } => {
  if (value === undefined) {
    return { add: [], remove: [] };
  }
  const adds = value === (whenTrue === "add");
  return adds ? { add: [label], remove: [] } : { add: [], remove: [label] };
};

/**
 * The label ids to add and remove, the ones named by name resolved; unknown names fail first.
 * `by` "name" takes no ids, for a call a person approves by reading it.
 */
export const labelChanges = (changes: Changes, by: "any" | "name" = "any") =>
  Effect.gen(function* resolve() {
    const named = [
      ...(changes.add_labels ?? []),
      ...(changes.remove_labels ?? []),
    ];
    const known = named.length === 0 ? [] : yield* labelsOf(changes.account);
    const idOf = (wanted: string) =>
      (by === "any"
        ? known.find((each) => each.id === wanted)?.id
        : undefined) ??
      known.find((each) => each.name.toLowerCase() === wanted.toLowerCase())
        ?.id;
    const resolveAll = (labels: readonly string[]) =>
      Effect.all(
        labels.map((wanted) => {
          const id = idOf(wanted);
          return id === undefined
            ? Effect.fail(new LabelNotFound({ label: wanted }))
            : Effect.succeed(id);
        })
      );
    const parts = [
      flag(changes.archive, "INBOX", "remove"),
      flag(changes.read, "UNREAD", "remove"),
      flag(changes.starred, "STARRED", "add"),
      flag(changes.important, "IMPORTANT", "add"),
      flag(changes.trash, TRASH, "add"),
      tab(changes.category),
      spam(changes.spam),
      { add: yield* resolveAll(changes.add_labels ?? []), remove: [] },
      { add: [], remove: yield* resolveAll(changes.remove_labels ?? []) },
    ];
    const add = [...new Set(parts.flatMap((each) => each.add))];
    const remove = [...new Set(parts.flatMap((each) => each.remove))];
    const both = add.filter((each) => remove.includes(each));
    if (both.length > 0) {
      return yield* new ConflictingChanges({ label_ids: both });
    }
    return { add, remove };
  });

/**
 * A conversation with its messages: without them nobody could say what labels they had, so such an
 * answer fails and nothing is changed.
 */
const WholeThread = Schema.Struct({
  messages: Schema.Array(Message).check(Schema.isMinLength(1)),
});

/** The messages meant by an id, with the labels they have. */
const messagesOf = (
  kind: "messages" | "threads",
  account: string | undefined,
  id: string
) => {
  const query = { format: "minimal" };
  return kind === "messages"
    ? service
        .send({
          account,
          method: "GET",
          params: { id },
          path: `${ME}/messages/{id}`,
          query,
        })
        .pipe(
          service.as(Message),
          Effect.map((message) => [message])
        )
    : service
        .send({
          account,
          method: "GET",
          params: { id },
          path: `${ME}/threads/{id}`,
          query,
        })
        .pipe(
          service.as(WholeThread),
          Effect.map(({ messages }) => messages)
        );
};

interface Relabelling {
  readonly add: string[];
  readonly remove: string[];
}

/** Adds and takes off labels, by id, on up to 1000 messages. */
export const relabelMessages = (
  account: string | undefined,
  ids: readonly string[],
  { add, remove }: Relabelling
) =>
  // https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/batchModify
  service.send({
    account,
    body: { addLabelIds: add, ids, removeLabelIds: remove },
    method: "POST",
    path: `${ME}/messages/batchModify`,
  });

/** Labels cannot be put on drafts: https://developers.google.com/workspace/gmail/api/guides/labels */
export const isNoDraft = ({ labelIds = [] }: Message) =>
  !labelIds.includes("DRAFT");

const having = (messages: readonly Message[], label: string) =>
  messages.flatMap(({ id, labelIds = [] }) =>
    labelIds.includes(label) ? [id] : []
  );

const labelsOn = (messages: readonly Message[]) =>
  messages.flatMap(({ labelIds = [] }) => labelIds);

/**
 * Which messages had each label the change was of, and each other one Gmail gave or took with it;
 * all they had when nobody can say which those are (`found` null).
 */
const labelledBefore = (
  was: readonly Message[],
  found: readonly Message[] | null,
  asked: readonly string[]
) => {
  const read = new Set(was.map(({ id }) => id));
  const now = found?.filter(({ id }) => read.has(id)) ?? null;
  const others = [
    ...new Set([...labelsOn(was), ...labelsOn(now ?? [])]),
  ].filter((label) => {
    const [had, has] = [having(was, label), having(now ?? [], label)];
    return (
      now === null ||
      had.length !== has.length ||
      had.some((id) => !has.includes(id))
    );
  });
  return [...new Set([...asked, ...others])].map((label_id) => ({
    label_id,
    message_ids: having(was, label_id),
  }));
};

type ServiceFailure = (typeof service.Failure)["Type"];
type ServiceNeeds = Effect.Services<ReturnType<typeof relabelMessages>>;

const modify =
  (kind: "messages" | "threads") =>
  (
    input: Changes & {
      readonly ids: readonly string[];
    }
  ) =>
    Effect.gen(function* modifyAll() {
      yield* takesAll(
        kind === "messages" ? modifyMessages : modifyThreads,
        input
      );
      const log = yield* EvlogLogger;
      const { add, remove } = yield* labelChanges(input);
      // By now a label named by its name, in any case, is its id.
      yield* leftTo(reportSpam, "spam", add.includes(SPAM));
      const { account, trash } = input;
      const ids = [...new Set(input.ids)];
      const look = Effect.forEach(
        ids,
        (id) =>
          messagesOf(kind, account, id).pipe(
            Effect.map((messages) => ({
              id,
              messages: messages.filter(isNoDraft),
            }))
          ),
        { concurrency: AT_ONCE }
      );
      const found = yield* look;
      const was = found.flatMap(({ messages }) => messages);
      // The messages just read and no others: one that came into a conversation since stays as it is.
      const change = (id: string, messages: readonly Message[]) =>
        outcomeOf(
          id,
          relabelMessages(
            account,
            messages.map((message) => message.id),
            { add, remove }
          )
        );
      // Messages go in one request, whose outcome is that of each; conversations one by one.
      const once =
        kind === "messages" && was.length > 0
          ? yield* change("", was)
          : undefined;
      const outcomes = yield* outcomesIn(
        yield* Effect.forEach(
          found,
          ({
            id,
            messages,
          }): Effect.Effect<
            Outcome<ServiceFailure | OnlyDrafts>,
            never,
            ServiceNeeds
          > => {
            if (messages.length === 0) {
              return Effect.succeed({
                id,
                result: "not_changed",
                why: new OnlyDrafts({ id }),
              });
            }
            return once === undefined
              ? change(id, messages)
              : Effect.succeed({ ...once, id });
          },
          { concurrency: AT_ONCE }
        )
      );
      const asked = [...add, ...remove];
      // Google does not say what else the trash does to labels, so it is looked at.
      const now = asked.includes(TRASH)
        ? yield* look.pipe(
            Effect.map((again) => again.flatMap(({ messages }) => messages)),
            Effect.option,
            Effect.map(Option.getOrNull)
          )
        : was;
      log.set({
        gmail: {
          added: add,
          changed: outcomes.changed.length,
          not_changed: outcomes.not_changed.length,
          removed: remove,
          trashed: trash ?? null,
          unknown: outcomes.unknown.length,
        },
      });
      return {
        added_label_ids: add,
        before: labelledBefore(was, now, asked),
        ...outcomes,
        removed_label_ids: remove,
        trashed: trash ?? null,
      };
    });

export const modifyMessagesLive = implement(modifyMessages, modify("messages"));
export const modifyThreadsLive = implement(modifyThreads, modify("threads"));
