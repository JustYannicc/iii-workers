// The handlers for a form itself: one request each through connect, decoded with the parts of
// Google's answer this worker reads, and shaped into the function's output.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import { apply, changed, formOf, formPath, readForm, stateOf } from "./api.ts";
import {
  batchUpdate,
  createForm,
  getForm,
  setPublishSettings,
} from "./contracts.ts";
import { GoogleForm, SetPublishSettingsAnswer } from "./google.ts";
import { service } from "./service.ts";

export const getFormLive = implement(getForm, ({ account, id }) =>
  Effect.gen(function* getFormHandler() {
    const log = yield* EvlogLogger;
    const form = yield* readForm(account, id);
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

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/batchUpdate
export const batchUpdateLive = implement(batchUpdate, (input) =>
  apply({
    account: input.account,
    id: input.id,
    includeForm: input.include_form,
    requests: input.requests,
    revision: input.required_revision_id,
  }).pipe(
    Effect.map((answer) => ({
      ...changed(input.id, answer),
      form: answer.form === undefined ? null : formOf(answer.form),
      replies: answer.replies ?? [],
    }))
  )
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
