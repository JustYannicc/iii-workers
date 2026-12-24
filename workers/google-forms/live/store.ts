// The fake's forms in memory, per account: a published form with two answers, a draft that was
// never published, and a legacy form, in the shapes Google documents. Made-up people only.
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms

import { Schema } from "effect";

import { withoutZeros } from "./masks.ts";

const jsonOf = Schema.decodeUnknownSync(Schema.Json);

export interface PublishSettings {
  publishState?: { isPublished: boolean; isAcceptingResponses: boolean };
}

export interface Watch {
  id: string;
  eventType: "SCHEMA" | "RESPONSES";
  target: { topic: { topicName: string } };
  createTime: string;
  expireTime: string;
  state: "ACTIVE" | "SUSPENDED";
}

export interface Form {
  formId: string;
  info: { title: string; documentTitle: string; description?: string };
  items: Record<string, unknown>[];
  publishSettings?: PublishSettings;
  responderUri: string;
  revisionId: string;
  settings: Record<string, unknown>;
  responses: Record<string, unknown>[];
  watches: Watch[];
}

let made = 0;
export const newId = (prefix: string) => {
  made += 1;
  return `${prefix}${String(made).padStart(4, "0")}`;
};

const ITEMS = [
  {
    itemId: "1a2b3c4d",
    questionItem: { question: { questionId: "0a1b2c01", textQuestion: {} } },
    title: "Which day suits you?",
  },
  { itemId: "2b3c4d5e", pageBreakItem: {}, title: "About you" },
  {
    itemId: "3c4d5e6f",
    questionItem: { question: { choiceQuestion: {}, questionId: "0a1b2c02" } },
    title: "How many people?",
  },
];

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms.responses#FormResponse
const RESPONSES = [
  {
    answers: {
      "0a1b2c01": {
        questionId: "0a1b2c01",
        textAnswers: { answers: [{ value: "Friday" }] },
      },
      "0a1b2c02": {
        questionId: "0a1b2c02",
        textAnswers: { answers: [{ value: "2" }] },
      },
    },
    createTime: "2026-12-01T09:00:00.000Z",
    lastSubmittedTime: "2026-12-01T09:00:00.000Z",
    responseId: "ACYDBNa1",
  },
  {
    answers: {
      "0a1b2c01": {
        questionId: "0a1b2c01",
        textAnswers: { answers: [{ value: "Saturday" }] },
      },
    },
    createTime: "2026-12-02T10:30:00.000Z",
    lastSubmittedTime: "2026-12-02T10:31:00.000Z",
    respondentEmail: "bo@example.com",
    responseId: "ACYDBNb2",
  },
];

/** A form as Google answers forms.get: without the fake's own responses and watches. */
export const formJson = ({ responses: _r, watches: _w, ...form }: Form) => ({
  ...form,
  items: withoutZeros(jsonOf(form.items)),
  settings: withoutZeros(jsonOf(form.settings)),
});

export const blankForm = (
  id: string,
  info: Form["info"],
  extra: Partial<Form> = {}
): Form => ({
  formId: id,
  info,
  items: [],
  publishSettings: {},
  responderUri: `https://docs.google.com/forms/d/e/${id}-r/viewform`,
  responses: [],
  revisionId: "00000001",
  settings: { emailCollectionType: "DO_NOT_COLLECT" },
  watches: [],
  ...extra,
});

const seed = (account: string): Map<string, Form> => {
  const form = (id: string, title: string, extra: Partial<Form>) =>
    blankForm(id, { documentTitle: title, title }, { items: ITEMS, ...extra });
  // A legacy form has no publishSettings at all.
  const { publishSettings: _none, ...legacy } = form(
    `${account}-legacy`,
    "Old sign-up",
    {}
  );
  return new Map(
    [
      form(`${account}-party`, "Summer party", {
        publishSettings: {
          publishState: { isAcceptingResponses: true, isPublished: true },
        },
        responses: RESPONSES,
      }),
      form(`${account}-draft`, "Draft survey", {}),
      legacy,
    ].map((each) => [each.formId, structuredClone(each)])
  );
};

const accounts = new Map<string, Map<string, Form>>();

/** The account's forms, seeded on first use. */
export const formsOf = (account: string) => {
  const known = accounts.get(account) ?? seed(account);
  accounts.set(account, known);
  return known;
};

/** The revision after a change: Google's are opaque strings. */
export const nextRevision = (form: Form) =>
  String(Math.trunc(Number(form.revisionId)) + 1).padStart(8, "0");
