// The worker's requests to Google Forms as an account, and a form shaped as the worker answers it.
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms
import { Effect, Predicate, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import { KINDS } from "./contracts.ts";
import type { Form } from "./contracts.ts";
import { ASKED } from "./contracts/requests.ts";
import type { Request } from "./contracts/requests.ts";
import { BatchUpdateAnswer, FormNow, GoogleForm } from "./google.ts";
import type { GoogleItem, ItemNow, PublishSettings } from "./google.ts";
import { service } from "./service.ts";

export const formPath = (id: string) => ({
  params: { form: id },
  path: `/v1/forms/{form}`,
});

/** The question ids of an item: its question, or each question of a grid. */
const questionIdsOf = (item: GoogleItem) =>
  [
    item.questionItem?.question?.questionId,
    ...(item.questionGroupItem?.questions ?? []).map(
      (question) => question.questionId
    ),
  ].filter((id): id is string => id !== undefined);

export const kindOf = (item: Partial<Record<string, unknown>>) =>
  KINDS.find(([field]) => item[field] !== undefined)?.[1] ?? "other";

/** What an item's question asks for, by Google's name for it. */
export const asksOf = (item: GoogleItem | ItemNow) => {
  const question =
    Predicate.hasProperty(item, "questionItem") &&
    Predicate.hasProperty(item.questionItem, "question")
      ? item.questionItem.question
      : undefined;
  return ASKED.find((each) => Predicate.hasProperty(question, each)) ?? null;
};

// A form made before publishing existed (a legacy form) has no publishSettings. A form that has
// them but no publishState is a new form that was never published.
export const stateOf = (settings: PublishSettings | undefined) =>
  settings === undefined
    ? null
    : {
        accepting_responses:
          settings.publishState?.isAcceptingResponses ?? false,
        published: settings.publishState?.isPublished ?? false,
      };

const COLLECTION = {
  DO_NOT_COLLECT: "none",
  RESPONDER_INPUT: "responder_input",
  VERIFIED: "verified",
} as const;

const collectionOf = (type: string | undefined) =>
  type === "DO_NOT_COLLECT" || type === "RESPONDER_INPUT" || type === "VERIFIED"
    ? COLLECTION[type]
    : null;

/** A form as the worker answers it. */
export const formOf = (form: GoogleForm): Form => ({
  description: form.info.description ?? null,
  document_title: form.info.documentTitle ?? null,
  edit_link: `https://docs.google.com/forms/d/${encodeURIComponent(form.formId)}/edit`,
  email_collection: collectionOf(form.settings?.emailCollectionType),
  embed_link:
    form.responderUri === undefined
      ? null
      : `${form.responderUri}${form.responderUri.includes("?") ? "&" : "?"}embedded=true`,
  id: form.formId,
  is_quiz: form.settings?.quizSettings?.isQuiz ?? false,
  items: (form.items ?? []).map((item) => ({
    asks: asksOf(item),
    id: item.itemId ?? null,
    kind: kindOf(item),
    question_ids: questionIdsOf(item),
    title: item.title ?? null,
  })),
  linked_sheet_id: form.linkedSheetId ?? null,
  publish_state: stateOf(form.publishSettings),
  responder_link: form.responderUri ?? null,
  revision_id: form.revisionId ?? null,
  title: form.info.title ?? "",
});

/** The form as forms.get answers it. */
export const readForm = (account: string | undefined, id: string) =>
  service
    .send({ account, method: "GET", ...formPath(id) })
    .pipe(service.as(GoogleForm));

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/batchUpdate#request
const REQUEST_KINDS = new Set([
  "createItem",
  "deleteItem",
  "moveItem",
  "updateFormInfo",
  "updateItem",
  "updateSettings",
]);

export interface Batch {
  readonly account: string | undefined;
  readonly id: string;
  readonly requests: readonly Request[];
  /** Apply only at this revision; Google refuses with 400 otherwise. */
  readonly revision?: string | undefined;
  readonly includeForm?: boolean | undefined;
}

/**
 * One forms.batchUpdate, applied whole or not at all.
 * https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/batchUpdate
 */
export const apply = Effect.fn("google-forms.apply")(function* apply(
  batch: Batch
) {
  const log = yield* EvlogLogger;
  log.set({
    "google-forms": {
      form: batch.id,
      // The kinds of request Google knows, such as createItem, and how many: never their
      // content, nor a key the caller made up.
      kinds: [
        ...new Set(
          batch.requests.flatMap((request) =>
            Object.keys(request).filter((key) => REQUEST_KINDS.has(key))
          )
        ),
      ],
      requests: batch.requests.length,
    },
  });
  return yield* service
    .send({
      account: batch.account,
      body: {
        requests: batch.requests,
        ...(batch.includeForm === true ? { includeFormInResponse: true } : {}),
        ...(batch.revision === undefined
          ? {}
          : { writeControl: { requiredRevisionId: batch.revision } }),
      },
      method: "POST",
      params: formPath(batch.id).params,
      path: `${formPath(batch.id).path}:batchUpdate`,
    })
    .pipe(service.as(BatchUpdateAnswer));
});

/**
 * The form as it is now, every field of its items, for a change that looks before it writes. Google
 * leaves out what is empty; a form without a revision is none it can be held to.
 */
export const readNow = (account: string | undefined, id: string) =>
  service
    .send({ account, method: "GET", ...formPath(id) })
    .pipe(
      service.as(
        Schema.Struct({ ...FormNow.fields, revisionId: Schema.String })
      )
    );

/**
 * Whether people can open the form to answer it. Google does not say so of a legacy form, which
 * counts as published. Of any other a published one says so: its JSON leaves out only what is
 * false (https://protobuf.dev/programming-guides/json/).
 */
export const isPublished = (form: Pick<GoogleForm, "publishSettings">) =>
  stateOf(form.publishSettings)?.published ?? true;

/** What a change answers: the form, and its revision after it. */
export const changed = (id: string, answer: typeof BatchUpdateAnswer.Type) => ({
  id,
  revision_id: answer.writeControl?.requiredRevisionId ?? null,
});
