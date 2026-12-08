// A fake of the Google Forms API for the stand-in (packages/google-suite/live): each account has a
// published form, a draft that was never published, and a legacy form, in memory, answered in the
// shapes Google documents. Only what this worker calls is here.
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms
import { Schema } from "effect";

import type { Fake } from "../../../packages/google-suite/live/fake.ts";

interface Form {
  formId: string;
  info: { title: string; documentTitle: string; description?: string };
  items: Record<string, unknown>[];
  publishSettings?: {
    publishState?: { isPublished: boolean; isAcceptingResponses: boolean };
  };
  responderUri: string;
  revisionId: string;
}

const seed = (account: string): Map<string, Form> => {
  const form = (id: string, title: string, extra: Partial<Form>): Form => ({
    formId: id,
    info: { documentTitle: title, title },
    items: [
      {
        itemId: "1a2b3c4d",
        questionItem: { question: { questionId: "q1", textQuestion: {} } },
        title: "Which day suits you?",
      },
      { itemId: "2b3c4d5e", pageBreakItem: {}, title: "About you" },
      {
        itemId: "3c4d5e6f",
        questionItem: { question: { choiceQuestion: {}, questionId: "q2" } },
        title: "How many people?",
      },
    ],
    responderUri: `https://docs.google.com/forms/d/e/${id}-r/viewform`,
    revisionId: "00000001",
    ...extra,
  });
  return new Map(
    [
      form(`${account}-party`, "Summer party", {
        publishSettings: {
          publishState: { isAcceptingResponses: true, isPublished: true },
        },
      }),
      form(`${account}-draft`, "Draft survey", { publishSettings: {} }),
      form(`${account}-legacy`, "Old sign-up", {}),
    ].map((each) => [each.formId, each])
  );
};

const accounts = new Map<string, Map<string, Form>>();
const formsOf = (account: string) => {
  const known = accounts.get(account) ?? seed(account);
  accounts.set(account, known);
  return known;
};

const refuse = (status: number, message: string) => ({
  body: { error: { code: status, message } },
  status,
});

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/setPublishSettings#request-body
const SetPublishSettings = Schema.Struct({
  publishSettings: Schema.Struct({
    publishState: Schema.Struct({
      isAcceptingResponses: Schema.Boolean,
      isPublished: Schema.Boolean,
    }),
  }),
  updateMask: Schema.optionalKey(Schema.Literals(["publishState", "*"])),
});

const noRoute = (method: string, path: string) =>
  refuse(404, `The stand-in has no route for ${method} ${path}.`);

const setPublishSettings = (form: Form, body: unknown) => {
  if (form.publishSettings === undefined) {
    return refuse(
      400,
      "Legacy forms aren't supported because they don't have the publishSettings field."
    );
  }
  const decoded = Schema.decodeUnknownResult(SetPublishSettings, {
    onExcessProperty: "error",
  })(body);
  if (decoded._tag === "Failure") {
    return refuse(400, `Invalid request: ${decoded.failure.message}`);
  }
  const state = decoded.success.publishSettings.publishState;
  if (state.isAcceptingResponses && !state.isPublished) {
    return refuse(400, "An unpublished form cannot accept responses.");
  }
  form.publishSettings = { publishState: { ...state } };
  return {
    body: { formId: form.formId, publishSettings: form.publishSettings },
    status: 200,
  };
};

const fake: Fake = {
  answer: ({ account, body, method, path }) => {
    const match =
      /^\/v1\/forms\/(?<form>[^/:]+)(?<publish>:setPublishSettings)?$/u.exec(
        path
      );
    if (match === null) {
      return noRoute(method, path);
    }
    const form = formsOf(account).get(
      decodeURIComponent(match.groups?.form ?? "")
    );
    if (form === undefined) {
      return refuse(404, "Requested entity was not found.");
    }
    if (method === "GET" && match.groups?.publish === undefined) {
      return { body: form, status: 200 };
    }
    return method === "POST" && match.groups?.publish !== undefined
      ? setPublishSettings(form, body)
      : noRoute(method, path);
  },
  service: "forms",
};

export default fake;
