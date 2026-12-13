// The handlers for a form's answers. The wide event counts them and names the form; it never
// carries an answer or an address.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { formPath } from "./api.ts";
import { getResponse, listResponses } from "./contracts.ts";
import { GoogleResponse, ResponseList } from "./google.ts";
import type { GoogleAnswer } from "./google.ts";
import { service } from "./service.ts";

// Google leaves out a false or a 0, so a grade that is there but empty is a wrong answer worth
// nothing; no grade at all is an answer that was not graded.
const answerOf = (questionId: string, answer: GoogleAnswer) => ({
  correct: answer.grade === undefined ? null : (answer.grade.correct ?? false),
  files: (answer.fileUploadAnswers?.answers ?? []).map((file) => ({
    file_id: file.fileId,
    file_name: file.fileName ?? "",
    mime_type: file.mimeType ?? "",
  })),
  question_id: answer.questionId ?? questionId,
  score: answer.grade === undefined ? null : (answer.grade.score ?? 0),
  text: (answer.textAnswers?.answers ?? []).flatMap((each) =>
    each.value === undefined ? [] : [each.value]
  ),
});

/** One response as the worker answers it; Google keys answers by question id. */
const responseOf = (response: GoogleResponse) => ({
  answers: Object.entries(response.answers ?? {}).map(([question, answer]) =>
    answerOf(question, answer)
  ),
  created_at: response.createTime,
  id: response.responseId,
  respondent_email: response.respondentEmail ?? null,
  submitted_at: response.lastSubmittedTime,
  total_score: response.totalScore ?? null,
});

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms.responses/list
export const listResponsesLive = implement(listResponses, (input) =>
  Effect.gen(function* listResponsesHandler() {
    const log = yield* EvlogLogger;
    const list = yield* service
      .send({
        account: input.account,
        method: "GET",
        params: formPath(input.form_id).params,
        path: `${formPath(input.form_id).path}/responses`,
        query: {
          filter:
            input.submitted_after === undefined
              ? undefined
              : `timestamp > ${input.submitted_after}`,
          pageSize: input.limit,
          pageToken: input.page_token,
        },
      })
      .pipe(service.as(ResponseList));
    const responses = list.responses ?? [];
    log.set({
      "google-forms": { form: input.form_id, responses: responses.length },
    });
    return {
      next_page_token: list.nextPageToken ?? null,
      responses: responses.map(responseOf),
    };
  })
);

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms.responses/get
export const getResponseLive = implement(
  getResponse,
  ({ account, form_id, id }) =>
    Effect.gen(function* getResponseHandler() {
      const log = yield* EvlogLogger;
      log.set({ "google-forms": { form: form_id, response: id } });
      const response = yield* service
        .send({
          account,
          method: "GET",
          params: { ...formPath(form_id).params, id },
          path: `${formPath(form_id).path}/responses/{id}`,
        })
        .pipe(service.as(GoogleResponse));
      return responseOf(response);
    })
);
