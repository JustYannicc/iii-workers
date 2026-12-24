import { given } from "connect/service";
// The handlers for typed changes to a form. Each reads the form first, for whether it is published,
// what it replaces and where an item is, and the change applies only at that revision.
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/batchUpdate#request
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { apply, changed, formOf, kindOf } from "./api.ts";
import { ASKING, heldTo, leftTo } from "./asks.ts";
import {
  createQuestion,
  deleteItem,
  describeDeleteItem,
  ItemNotFound,
  moveItem,
  setSettings,
  updateForm,
} from "./contracts.ts";
import type { Choice, Question } from "./contracts/requests.ts";
import type { GoogleForm } from "./google.ts";
import { changeDraft, draftNow, formAsRead } from "./on-form.ts";
import { deleteItemLine } from "./request-lines.ts";
import { service } from "./service.ts";
import { describing, takesAll } from "./takes.ts";

export const updateFormLive = implement(updateForm, (input) =>
  Effect.gen(function* updateFormHandler() {
    yield* takesAll(updateForm, input);
    const form = yield* draftNow(input);
    const { description, title } = input;
    const { answer } = yield* changeDraft(input, form, [
      {
        updateFormInfo: {
          info: given({ description, title }),
          updateMask: [
            ...(title === undefined ? [] : ["title"]),
            ...(description === undefined ? [] : ["description"]),
          ].join(","),
        },
      },
    ]);
    return {
      before: given({
        description:
          description === undefined ? undefined : (form.info.description ?? ""),
        title: title === undefined ? undefined : (form.info.title ?? ""),
      }),
      ...changed(input.id, answer),
    };
  })
);

const COLLECTION = {
  none: "DO_NOT_COLLECT",
  responder_input: "RESPONDER_INPUT",
  verified: "VERIFIED",
} as const;

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#FormSettings
export const setSettingsLive = implement(setSettings, (input) =>
  Effect.gen(function* setSettingsHandler() {
    yield* takesAll(setSettings, input);
    const { email_collection, is_quiz } = input;
    yield* leftTo(ASKING.change, "quiz_off", is_quiz === false);
    const form = yield* draftNow(input);
    const { answer } = yield* changeDraft(input, form, [
      {
        updateSettings: {
          settings: given({
            emailCollectionType:
              email_collection === undefined
                ? undefined
                : COLLECTION[email_collection],
            quizSettings:
              is_quiz === undefined ? undefined : { isQuiz: is_quiz },
          }),
          updateMask: [
            ...(is_quiz === undefined ? [] : ["quizSettings.isQuiz"]),
            ...(email_collection === undefined ? [] : ["emailCollectionType"]),
          ].join(","),
        },
      },
    ]);
    const now = formOf(form);
    return {
      before: given({
        email_collection:
          email_collection === undefined
            ? undefined
            : (now.email_collection ?? undefined),
        is_quiz: is_quiz === undefined ? undefined : now.is_quiz,
      }),
      ...changed(input.id, answer),
    };
  })
);

type QuestionInput = typeof createQuestion.input.Type;

const choice = (input: QuestionInput, type: Choice["type"]) => ({
  choiceQuestion: {
    options: (input.options ?? []).map((value) => ({ value })),
    type,
  },
});

const ICONS = { heart: "HEART", star: "STAR", thumb_up: "THUMB_UP" } as const;

// One Question kind per type.
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#Question
const QUESTIONS: Record<
  QuestionInput["type"],
  (input: QuestionInput) => Question
> = {
  checkboxes: (input) => choice(input, "CHECKBOX"),
  date: () => ({ dateQuestion: { includeYear: true } }),
  dropdown: (input) => choice(input, "DROP_DOWN"),
  // The contract gives a scale to every linear_scale.
  linear_scale: ({ scale = { high: 5, low: 1 } }) => ({
    scaleQuestion: {
      high: scale.high,
      low: scale.low,
      ...given({ highLabel: scale.high_label, lowLabel: scale.low_label }),
    },
  }),
  multiple_choice: (input) => choice(input, "RADIO"),
  paragraph: () => ({ textQuestion: { paragraph: true } }),
  rating: (input) => ({
    ratingQuestion: {
      iconType: ICONS[input.rating?.icon ?? "star"],
      ratingScaleLevel: input.rating?.levels ?? 5,
    },
  }),
  short_answer: () => ({ textQuestion: { paragraph: false } }),
  time: () => ({ timeQuestion: { duration: false } }),
};

const CreateItemReply = Schema.Struct({
  createItem: Schema.Struct({
    itemId: Schema.String,
    questionId: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
});

export const createQuestionLive = implement(createQuestion, (input) =>
  Effect.gen(function* createQuestionHandler() {
    yield* takesAll(createQuestion, input);
    // At the end unless told: Google wants a position, so the question goes in only at the
    // revision the items were counted at.
    const form = yield* draftNow(input);
    const { answer } = yield* changeDraft(input, form, [
      {
        createItem: {
          item: {
            ...given({ description: input.description }),
            questionItem: {
              question: {
                required: input.required ?? false,
                ...QUESTIONS[input.type](input),
              },
            },
            title: input.title,
          },
          location: { index: input.index ?? (form.items ?? []).length },
        },
      },
    ]);
    // https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/batchUpdate#createitemresponse
    const reply = yield* Effect.succeed(answer.replies?.[0]).pipe(
      service.as(CreateItemReply)
    );
    const [questionId] = reply.createItem.questionId ?? [];
    return {
      ...changed(input.id, answer),
      item_id: reply.createItem.itemId,
      question_id: questionId ?? null,
    };
  })
);

/** Where an item is on a form that was read. */
const placeOf = (form: GoogleForm, item_id: string) => {
  const index = (form.items ?? []).findIndex((each) => each.itemId === item_id);
  return index === -1
    ? Effect.fail(new ItemNotFound({ form_id: form.formId, item_id }))
    : Effect.succeed(index);
};

export const moveItemLive = implement(moveItem, (input) =>
  Effect.gen(function* moveItemHandler() {
    yield* takesAll(moveItem, input);
    const form = yield* draftNow(input);
    const index = yield* placeOf(form, input.item_id);
    const { answer } = yield* changeDraft(input, form, [
      {
        moveItem: {
          newLocation: { index: input.index },
          originalLocation: { index },
        },
      },
    ]);
    return { before: { index }, ...changed(input.id, answer) };
  })
);

export const deleteItemLive = implement(deleteItem, (input) =>
  Effect.gen(function* deleteItemHandler() {
    yield* requirePersonApproval(deleteItem);
    yield* takesAll(deleteItem, input);
    const form = yield* formAsRead(input);
    const index = yield* placeOf(form, input.item_id);
    const item = form.items?.[index] ?? {};
    yield* heldTo(
      "other_item",
      index === input.index_now &&
        (item.title ?? null) === input.item_title_now &&
        kindOf(item) === input.item_kind
    );
    const answer = yield* apply({
      account: input.account,
      id: input.id,
      requests: [{ deleteItem: { location: { index } } }],
      revision: form.revisionId,
    });
    return changed(input.id, answer);
  })
);

export const describeDeleteItemLive = describing(
  describeDeleteItem,
  deleteItemLine
);
