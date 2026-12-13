import { given } from "connect/service";
// The handlers for a form itself: one request each through connect, decoded with the parts of
// Google's answer this worker reads, and shaped into the function's output.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { apply, changed, formOf, formPath, readForm, stateOf } from "./api.ts";
import {
  batchUpdate,
  createForm,
  getForm,
  NeedsAnotherRoute,
  prefilledLink,
  QuestionNotFound,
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
          params: formPath(id).params,
          path: `${formPath(id).path}:setPublishSettings`,
        })
        .pipe(service.as(SetPublishSettingsAnswer));
      const state = stateOf(answer.publishSettings) ?? {
        accepting_responses: false,
        published: false,
      };
      return { id: answer.formId, ...state };
    })
);

// The form editor's "Get pre-filled link": the responder link with usp=pp_url and one
// entry.<n>=<value> per value, where <n> is the question id read as a hexadecimal number. Google
// does not document that numbering; a question id that is not hexadecimal falls back to the
// browser route.
export const prefilledLinkLive = implement(
  prefilledLink,
  ({ account, answers, id }) =>
    Effect.gen(function* prefilledLinkHandler() {
      const log = yield* EvlogLogger;
      const form = yield* readForm(account, id);
      const shaped = formOf(form);
      const known = new Set(shaped.items.flatMap((item) => item.question_ids));
      log.set({
        "google-forms": { answers: Object.keys(answers).length, form: id },
      });
      const unknown = Object.keys(answers).find((each) => !known.has(each));
      if (unknown !== undefined) {
        return yield* new QuestionNotFound({
          form_id: id,
          question_id: unknown,
        });
      }
      const notHex = Object.keys(answers).find(
        (each) => !/^[0-9a-f]+$/iu.test(each)
      );
      if (shaped.responder_link === null || notHex !== undefined) {
        return yield* new NeedsAnotherRoute({
          capability: "a pre-filled link for this form",
          route:
            "iii's browser worker on Google's own form editor, once the account is signed in in the browser worker's profile",
        });
      }
      const link = new URL(shaped.responder_link);
      link.searchParams.set("usp", "pp_url");
      for (const [question, value] of Object.entries(answers)) {
        for (const each of typeof value === "string" ? [value] : value) {
          link.searchParams.append(
            `entry.${BigInt(`0x${question}`).toString()}`,
            each
          );
        }
      }
      return { link: link.toString() };
    })
);
