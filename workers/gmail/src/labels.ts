// Labels: each account's, with counts when asked, and a label named by id or by name resolved to
// its id for changing messages.
import { Effect, Schema } from "effect";
import { everyAccount } from "google-suite";
import { EvlogLogger, implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import { listLabels } from "./contracts.ts";
import { AT_ONCE, Label, LabelList, ME } from "./google.ts";
import { createLabel, deleteLabel, updateLabel } from "./label-contracts.ts";
import { service } from "./service.ts";
import { thin } from "./thin.ts";

/** The labels of one account, as labels.list answers: no counts. */
export const labelsOf = (account: string | undefined) =>
  service.send({ account, method: "GET", path: `${ME}/labels` }).pipe(
    service.as(LabelList),
    Effect.map((list) => list.labels ?? [])
  );

// Counts come only from labels.get, one label at a time.
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.labels/get
const counted = (account: string | undefined, id: string) =>
  service
    .send({
      account,
      method: "GET",
      path: `${ME}/labels/${encodeURIComponent(id)}`,
    })
    .pipe(service.as(Label));

export const listLabelsLive = implement(listLabels, (input) =>
  Effect.gen(function* list() {
    const log = yield* EvlogLogger;
    const { missed, results } = yield* everyAccount(
      service.id,
      input.account,
      (account) =>
        labelsOf(account).pipe(
          Effect.flatMap((labels) =>
            input.counts === true
              ? Effect.forEach(labels, (each) => counted(account, each.id), {
                  concurrency: AT_ONCE,
                })
              : Effect.succeed(labels)
          )
        )
    );
    const labels = results.flatMap(({ account, value }) =>
      value.map((label) => ({
        account,
        id: label.id,
        name: label.name,
        type: label.type ?? "user",
        ...(label.messagesTotal === undefined
          ? {}
          : { messages_total: label.messagesTotal }),
        ...(label.messagesUnread === undefined
          ? {}
          : { messages_unread: label.messagesUnread }),
      }))
    );
    log.set({ gmail: { labels: labels.length } });
    return { labels, missed };
  })
);

interface Looks {
  readonly background_color?: string | undefined;
  readonly label_list_visibility?: string | undefined;
  readonly message_list_visibility?: string | undefined;
  readonly name?: string | undefined;
  readonly text_color?: string | undefined;
}

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.labels#Label
const labelBody = (input: Looks) => ({
  ...(input.name === undefined ? {} : { name: input.name }),
  ...(input.label_list_visibility === undefined
    ? {}
    : { labelListVisibility: input.label_list_visibility }),
  ...(input.message_list_visibility === undefined
    ? {}
    : { messageListVisibility: input.message_list_visibility }),
  ...(input.text_color === undefined && input.background_color === undefined
    ? {}
    : {
        color: given({
          backgroundColor: input.background_color,
          textColor: input.text_color,
        }),
      }),
});

const made = (label: typeof Label.Type) => ({
  id: label.id,
  name: label.name,
  type: label.type ?? "user",
});

export const labelFunctions = [
  thin(
    createLabel,
    (input) => ({
      body: labelBody(input),
      method: "POST",
      path: `${ME}/labels`,
    }),
    Label,
    made
  ),
  thin(
    updateLabel,
    (input) => ({
      body: labelBody(input),
      method: "PATCH",
      path: `${ME}/labels/${encodeURIComponent(input.id)}`,
    }),
    Label,
    made
  ),
  thin(
    deleteLabel,
    ({ id }) => ({
      method: "DELETE",
      path: `${ME}/labels/${encodeURIComponent(id)}`,
    }),
    Schema.Unknown,
    (_, { id }) => ({ id })
  ),
] as const;
