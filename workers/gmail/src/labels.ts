import { given } from "connect/service";
// Labels: each account's, with counts when asked, and a label named by id or by name resolved to
// its id for changing messages.
import { Effect, Schema } from "effect";
import { everyAccount } from "google-suite";
import { EvlogLogger, implement } from "iii-effect";

import { listLabels } from "./contracts.ts";
import { AT_ONCE, Label, LabelList, ME } from "./google.ts";
import { createLabel, updateLabel } from "./label-contracts.ts";
import { LabelNotFound } from "./label-failures.ts";
import { service } from "./service.ts";
import { replacing, thinWrite } from "./thin.ts";

/** The labels of one account, as labels.list answers: no counts. */
export const labelsOf = (account: string | undefined) =>
  service.send({ account, method: "GET", path: `${ME}/labels` }).pipe(
    service.as(LabelList),
    Effect.map((list) => list.labels ?? [])
  );

/** The id of the label with that name, in any case. */
export const labelNamed = (known: readonly Label[], name: string) => {
  const found = known.find(
    (each) => each.name.toLowerCase() === name.toLowerCase()
  );
  return found === undefined
    ? Effect.fail(new LabelNotFound({ label: name }))
    : Effect.succeed(found.id);
};

// Counts come only from labels.get, one label at a time.
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.labels/get
const counted = (account: string | undefined, id: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { id },
      path: `${ME}/labels/{id}`,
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

/** A label with how it shows. */
export const LooksNow = Schema.Struct({
  color: Schema.optionalKey(
    Schema.Struct({
      backgroundColor: Schema.optionalKey(Schema.String),
      textColor: Schema.optionalKey(Schema.String),
    })
  ),
  labelListVisibility: Schema.optionalKey(Schema.String),
  messageListVisibility: Schema.optionalKey(Schema.String),
  name: Schema.String,
});

/**
 * Both colours where a call gives one: Google calls each "required in order to set the color of a
 * label", so the other is sent as it is now.
 */
const bothColors = (
  { background_color, text_color }: Looks,
  color: (typeof LooksNow.Type)["color"]
) =>
  background_color === undefined && text_color === undefined
    ? {}
    : {
        background_color: background_color ?? color?.backgroundColor,
        text_color: text_color ?? color?.textColor,
      };

/** How a label looks, in the words of a change. */
export const looksOf = (now: typeof LooksNow.Type) => ({
  background_color: now.color?.backgroundColor ?? null,
  label_list_visibility: now.labelListVisibility ?? null,
  message_list_visibility: now.messageListVisibility ?? null,
  name: now.name,
  text_color: now.color?.textColor ?? null,
});

const made = (label: typeof Label.Type) => ({
  id: label.id,
  name: label.name,
  type: label.type ?? "user",
});

export const labelFunctions = [
  thinWrite(
    createLabel,
    (input) => ({
      body: labelBody(input),
      method: "POST",
      path: `${ME}/labels`,
    }),
    Label,
    made
  ),
  replacing(
    updateLabel,
    ({ id }) => ({
      method: "GET",
      params: { id },
      path: `${ME}/labels/{id}`,
    }),
    LooksNow,
    (input, { color }) => ({
      body: labelBody({ ...input, ...bothColors(input, color) }),
      method: "PATCH",
      params: { id: input.id },
      path: `${ME}/labels/{id}`,
    }),
    Label,
    (label, before) => ({
      ...made(label),
      before: looksOf(before),
    })
  ),
] as const;
