// Changing messages and conversations. Every change is a label change in Gmail (INBOX, UNREAD,
// STARRED and the person's own), except the trash, which has calls of its own.
// https://developers.google.com/workspace/gmail/api/guides/labels
import type { ServiceCall } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { AT_ONCE, ME } from "./google.ts";
import { labelsOf } from "./labels.ts";
import {
  ConflictingChanges,
  LabelNotFound,
  modifyMessages,
  modifyThreads,
} from "./modify-contracts.ts";
import { service } from "./service.ts";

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

// Reporting spam moves it to Spam and out of the inbox; not spam is the way back.
const spam = (value: boolean | undefined) => {
  if (value === undefined) {
    return { add: [], remove: [] };
  }
  return value
    ? { add: ["SPAM"], remove: ["INBOX"] }
    : { add: ["INBOX"], remove: ["SPAM"] };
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

/** The label ids to add and remove, the ones named by name resolved; unknown names fail first. */
export const labelChanges = (changes: Changes) =>
  Effect.gen(function* resolve() {
    const named = [
      ...(changes.add_labels ?? []),
      ...(changes.remove_labels ?? []),
    ];
    const known = named.length === 0 ? [] : yield* labelsOf(changes.account);
    const idOf = (wanted: string) =>
      known.find((each) => each.id === wanted)?.id ??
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

const post = (
  account: string | undefined,
  at: Pick<ServiceCall, "params" | "path">,
  body?: unknown
) =>
  service.send({
    account,
    method: "POST",
    ...at,
    ...(body === undefined ? {} : { body }),
  });

const modify =
  (kind: "messages" | "threads") =>
  (
    input: Changes & {
      readonly ids: readonly string[];
      readonly trash?: boolean;
    }
  ) =>
    Effect.gen(function* change() {
      const log = yield* EvlogLogger;
      const { add, remove } = yield* labelChanges(input);
      const changesLabels = add.length + remove.length > 0;
      const body = { addLabelIds: add, removeLabelIds: remove };
      if (changesLabels && kind === "messages") {
        // https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/batchModify
        yield* post(
          input.account,
          { path: `${ME}/messages/batchModify` },
          {
            ids: input.ids,
            ...body,
          }
        );
      } else if (changesLabels) {
        // https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.threads/modify
        yield* Effect.forEach(
          input.ids,
          (id) =>
            post(
              input.account,
              { params: { id }, path: `${ME}/threads/{id}/modify` },
              body
            ),
          { concurrency: AT_ONCE, discard: true }
        );
      }
      if (input.trash !== undefined) {
        const verb = input.trash ? "trash" : "untrash";
        yield* Effect.forEach(
          input.ids,
          (id) =>
            post(input.account, {
              params: { id, kind, verb },
              path: `${ME}/{kind}/{id}/{verb}`,
            }),
          { concurrency: AT_ONCE, discard: true }
        );
      }
      log.set({
        gmail: {
          added: add,
          changed: input.ids.length,
          removed: remove,
          trashed: input.trash ?? null,
        },
      });
      return {
        added_label_ids: add,
        ids: input.ids,
        removed_label_ids: remove,
        trashed: input.trash ?? null,
      };
    });

export const modifyMessagesLive = implement(modifyMessages, modify("messages"));
export const modifyThreadsLive = implement(modifyThreads, modify("threads"));
