import { given } from "connect/service";
// The handlers for a form itself: one request each through connect, decoded with the parts of
// Google's answer this worker reads, and shaped into the function's output.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { changed, formOf, formPath, readForm } from "./api.ts";
import { ASKING, heldTo, leftTo } from "./asks.ts";
import {
  batchUpdate,
  batchUpdateAny,
  createForm,
  describeBatchUpdateAny,
  describePublish,
  getForm,
  NeedsAnotherRoute,
  prefilledLink,
  QuestionNotFound,
  setPublishSettings,
} from "./contracts.ts";
import type { MayAnswer } from "./contracts.ts";
import { mayAnswer } from "./drive.ts";
import { publishLine } from "./form-lines.ts";
import { GoogleForm, SetPublishSettingsAnswer } from "./google.ts";
import { changeAsRead, changeDraft, draftNow, formAsRead } from "./on-form.ts";
import { changeLine } from "./request-lines.ts";
import { service } from "./service.ts";
import { describing, takesAll } from "./takes.ts";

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

// Only the title and the Drive name are taken; everything else comes with batchUpdate. Google's
// pages do not agree on whether a new form is published, so it is always asked not to be.
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/create
// https://developers.google.com/workspace/forms/api/guides/api-changes-to-google-forms
export const createFormLive = implement(createForm, (input) =>
  Effect.gen(function* createFormHandler() {
    yield* takesAll(createForm, input);
    yield* leftTo(ASKING.publish, "publishes", input.published === true);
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
        query: { unpublished: true },
      })
      .pipe(service.as(GoogleForm));
    log.set({ "google-forms": { created: form.formId } });
    return formOf(form);
  })
);

const answered = (
  id: string,
  { answer, before }: Effect.Success<ReturnType<typeof changeAsRead>>
) => ({
  before,
  ...changed(id, answer),
  replies: answer.replies ?? [],
});

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/batchUpdate
export const batchUpdateLive = implement(batchUpdate, (input) =>
  Effect.gen(function* batchUpdateHandler() {
    yield* takesAll(batchUpdate, input);
    const form = yield* draftNow(input);
    const done = yield* changeDraft(input, form, input.requests, {
      includeForm: input.include_form,
      revision: input.required_revision_id,
    });
    const after = done.answer.form;
    return {
      ...answered(input.id, done),
      form: after === undefined ? null : formOf(after),
    };
  })
);

export const batchUpdateAnyLive = implement(batchUpdateAny, (input) =>
  Effect.gen(function* batchUpdateAnyHandler() {
    yield* requirePersonApproval(batchUpdateAny);
    yield* takesAll(batchUpdateAny, input);
    const form = yield* formAsRead(input);
    return answered(input.id, yield* changeAsRead(input, form, input));
  })
);

export const describeBatchUpdateAnyLive = describing(
  describeBatchUpdateAny,
  changeLine
);

/** The publish settings Google answers a change with. */
export const publish = Effect.fnUntraced(function* publish(
  account: string | undefined,
  id: string,
  isPublished: boolean,
  isAccepting: boolean
) {
  const answer = yield* service
    .send({
      account,
      body: {
        publishSettings: {
          publishState: {
            isAcceptingResponses: isAccepting,
            isPublished,
          },
        },
        updateMask: "publishState",
      },
      method: "POST",
      params: formPath(id).params,
      path: `${formPath(id).path}:setPublishSettings`,
    })
    .pipe(service.as(SetPublishSettingsAnswer));
  const { isAcceptingResponses = false, isPublished: now = false } =
    answer.publishSettings.publishState ?? {};
  return {
    accepting_responses: isAcceptingResponses,
    id: answer.formId,
    published: now,
  };
});

/** Whether those who can answer are the ones the person read. */
const isSame = (one: MayAnswer, other: MayAnswer) => {
  if (one === null || other === null) {
    return one === other;
  }
  return (
    one.anyone === other.anyone &&
    one.named === other.named &&
    [...one.domains].toSorted().join(" ") ===
      [...other.domains].toSorted().join(" ")
  );
};

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/setPublishSettings
export const setPublishSettingsLive = implement(setPublishSettings, (input) =>
  Effect.gen(function* setPublishSettingsHandler() {
    yield* requirePersonApproval(setPublishSettings);
    yield* takesAll(setPublishSettings, input);
    const { account, accepting_responses, id, published } = input;
    // Google wants both, and refuses accepting answers while unpublished.
    const accepting = published && (accepting_responses ?? true);
    (yield* EvlogLogger).set({
      "google-forms": { accepting, form: id, published },
    });
    const form = yield* readForm(account, id);
    yield* heldTo("other_title", (form.info.title ?? "") === input.title_now);
    const now = yield* mayAnswer(input);
    yield* heldTo("other_responders", isSame(now, input.may_answer_now));
    return yield* publish(account, id, published, accepting);
  })
);

export const describePublishLive = describing(describePublish, publishLine);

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
