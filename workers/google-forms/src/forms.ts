// The handlers for a form itself: one request each through connect, decoded with the parts of
// Google's answer this worker reads, and shaped into the function's output.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import {
  batchUpdate,
  createForm,
  getForm,
  KINDS,
  setPublishSettings,
} from "./contracts.ts";
import type { Form } from "./contracts.ts";
import {
  BatchUpdateAnswer,
  GoogleForm,
  SetPublishSettingsAnswer,
} from "./google.ts";
import type { GoogleItem, PublishSettings } from "./google.ts";
import { service } from "./service.ts";

/** The question ids of an item: its question, or each question of a grid. */
const questionIdsOf = (item: GoogleItem) =>
  [
    item.questionItem?.question?.questionId,
    ...(item.questionGroupItem?.questions ?? []).map(
      (question) => question.questionId
    ),
  ].filter((id): id is string => id !== undefined);

const kindOf = (item: GoogleItem) =>
  KINDS.find(([field]) => item[field] !== undefined)?.[1] ?? "other";

// A form made before publishing existed (a legacy form) has no publishSettings. A form that has
// them but no publishState is a new form that was never published.
const stateOf = (settings: PublishSettings | undefined) =>
  settings === undefined
    ? null
    : {
        accepting_responses:
          settings.publishState?.isAcceptingResponses ?? false,
        published: settings.publishState?.isPublished ?? false,
      };

export const formPath = (id: string) => `/v1/forms/${encodeURIComponent(id)}`;

/** A form as the worker answers it. */
const formOf = (form: GoogleForm): Form => ({
  description: form.info.description ?? null,
  document_title: form.info.documentTitle ?? null,
  edit_link: `https://docs.google.com/forms/d/${encodeURIComponent(form.formId)}/edit`,
  id: form.formId,
  items: (form.items ?? []).map((item) => ({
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

export const getFormLive = implement(getForm, ({ account, id }) =>
  Effect.gen(function* getFormHandler() {
    const log = yield* EvlogLogger;
    const form = yield* service
      .send({ account, method: "GET", path: formPath(id) })
      .pipe(service.as(GoogleForm));
    log.set({
      "google-forms": { form: form.formId, items: form.items?.length ?? 0 },
    });
    return formOf(form);
  })
);

// Only the title and the Drive name are taken; everything else comes with batchUpdate.
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/create
export const createFormLive = implement(createForm, (input) =>
  Effect.gen(function* createFormHandler() {
    const log = yield* EvlogLogger;
    const form = yield* service
      .send({
        account: input.account,
        body: {
          info: given({
            documentTitle: input.document_title,
            title: input.title,
          }),
        },
        method: "POST",
        path: "/v1/forms",
        query: { unpublished: input.published === false ? true : undefined },
      })
      .pipe(service.as(GoogleForm));
    log.set({ "google-forms": { created: form.formId } });
    return formOf(form);
  })
);

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/request
const REQUEST_KINDS = new Set([
  "createItem",
  "deleteItem",
  "moveItem",
  "updateFormInfo",
  "updateItem",
  "updateSettings",
]);

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/batchUpdate
export const batchUpdateLive = implement(batchUpdate, (input) =>
  Effect.gen(function* batchUpdateHandler() {
    const log = yield* EvlogLogger;
    log.set({
      forms: {
        form: input.id,
        // The kinds of request Google knows, such as createItem, and how many: never their
        // content, nor a key the caller made up.
        requests: input.requests.length,
        kinds: [
          ...new Set(
            input.requests.flatMap((request) =>
              Object.keys(request).filter((key) => REQUEST_KINDS.has(key))
            )
          ),
        ],
      },
    });
    const answer = yield* service
      .send({
        account: input.account,
        body: {
          requests: input.requests,
          ...(input.include_form === true
            ? { includeFormInResponse: true }
            : {}),
          ...(input.required_revision_id === undefined
            ? {}
            : {
                writeControl: {
                  requiredRevisionId: input.required_revision_id,
                },
              }),
        },
        method: "POST",
        path: `${formPath(input.id)}:batchUpdate`,
      })
      .pipe(service.as(BatchUpdateAnswer));
    return {
      form: answer.form === undefined ? null : formOf(answer.form),
      id: input.id,
      replies: answer.replies ?? [],
      revision_id: answer.writeControl?.requiredRevisionId ?? null,
    };
  })
);

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/setPublishSettings
export const setPublishSettingsLive = implement(
  setPublishSettings,
  ({ account, accepting_responses, id, published }) =>
    Effect.gen(function* setPublishSettingsHandler() {
      const log = yield* EvlogLogger;
      // Google wants both, and refuses accepting answers while unpublished.
      const accepting = published && (accepting_responses ?? true);
      log.set({ "google-forms": { accepting, form: id, published } });
      const answer = yield* service
        .send({
          account,
          body: {
            publishSettings: {
              publishState: {
                isAcceptingResponses: accepting,
                isPublished: published,
              },
            },
            updateMask: "publishState",
          },
          method: "POST",
          path: `${formPath(id)}:setPublishSettings`,
        })
        .pipe(service.as(SetPublishSettingsAnswer));
      const state = stateOf(answer.publishSettings) ?? {
        accepting_responses: false,
        published: false,
      };
      return { id: answer.formId, ...state };
    })
);
