// The handlers for typed changes to a form. Moving and deleting address an item by its id, so the
// form is read first for its position, and the change applies only at that revision.
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/request
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import { apply, changed, readForm } from "./api.ts";
import {
  createQuestion,
  deleteItem,
  ItemNotFound,
  moveItem,
  setSettings,
  updateForm,
} from "./contracts.ts";
import { service } from "./service.ts";

export const updateFormLive = implement(updateForm, (input) =>
  apply({
    account: input.account,
    id: input.id,
    requests: [
      {
        updateFormInfo: {
          info: given({ description: input.description, title: input.title }),
          updateMask: [
            ...(input.title === undefined ? [] : ["title"]),
            ...(input.description === undefined ? [] : ["description"]),
          ].join(","),
        },
      },
    ],
  }).pipe(Effect.map((answer) => changed(input.id, answer)))
);

const COLLECTION = {
  none: "DO_NOT_COLLECT",
  responder_input: "RESPONDER_INPUT",
  verified: "VERIFIED",
} as const;

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#FormSettings
export const setSettingsLive = implement(setSettings, (input) =>
  apply({
    account: input.account,
    id: input.id,
    requests: [
      {
        updateSettings: {
          settings: given({
            emailCollectionType:
              input.email_collection === undefined
                ? undefined
                : COLLECTION[input.email_collection],
            quizSettings:
              input.is_quiz === undefined
                ? undefined
                : { isQuiz: input.is_quiz },
          }),
          updateMask: [
            ...(input.is_quiz === undefined ? [] : ["quizSettings.isQuiz"]),
            ...(input.email_collection === undefined
              ? []
              : ["emailCollectionType"]),
          ].join(","),
        },
      },
    ],
  }).pipe(Effect.map((answer) => changed(input.id, answer)))
);

type QuestionInput = typeof createQuestion.input.Type;

const choice = (input: QuestionInput, type: string) => ({
  choiceQuestion: {
    options: (input.options ?? []).map((value) => ({ value })),
    type,
  },
});

// One Question kind per type.
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#Question
const QUESTIONS: Record<
  QuestionInput["type"],
  (input: QuestionInput) => Record<string, unknown>
> = {
  checkboxes: (input) => choice(input, "CHECKBOX"),
  date: () => ({ dateQuestion: { includeYear: true } }),
  dropdown: (input) => choice(input, "DROP_DOWN"),
  linear_scale: (input) => ({
    scaleQuestion: given({
      high: input.scale?.high,
      highLabel: input.scale?.high_label,
      low: input.scale?.low,
      lowLabel: input.scale?.low_label,
    }),
  }),
  multiple_choice: (input) => choice(input, "RADIO"),
  paragraph: () => ({ textQuestion: { paragraph: true } }),
  rating: (input) => ({
    ratingQuestion: {
      iconType: (input.rating?.icon ?? "star").toUpperCase(),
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
    // At the end unless told: Google wants a position, so the items are counted first, and the
    // question goes in only at the revision they were counted at.
    const counted =
      input.index === undefined
        ? yield* readForm(input.account, input.id)
        : undefined;
    const index = input.index ?? (counted?.items ?? []).length;
    const answer = yield* apply({
      account: input.account,
      id: input.id,
      requests: [
        {
          createItem: {
            item: given({
              description: input.description,
              questionItem: {
                question: {
                  required: input.required ?? false,
                  ...QUESTIONS[input.type](input),
                },
              },
              title: input.title,
            }),
            location: { index },
          },
        },
      ],
      revision: counted?.revisionId,
    });
    // https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/response#createitemresponse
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

/** Where an item is, and the revision that was read, for a change that addresses it by id. */
const locate = Effect.fn("google-forms.locate")(function* locate(
  account: string | undefined,
  id: string,
  item: string
) {
  const form = yield* readForm(account, id);
  const index = (form.items ?? []).findIndex((each) => each.itemId === item);
  if (index === -1) {
    return yield* new ItemNotFound({ form_id: id, item_id: item });
  }
  return { index, revision: form.revisionId };
});

export const moveItemLive = implement(moveItem, (input) =>
  Effect.gen(function* moveItemHandler() {
    const at = yield* locate(input.account, input.id, input.item_id);
    const answer = yield* apply({
      account: input.account,
      id: input.id,
      requests: [
        {
          moveItem: {
            newLocation: { index: input.index },
            originalLocation: { index: at.index },
          },
        },
      ],
      revision: at.revision,
    });
    return changed(input.id, answer);
  })
);

export const deleteItemLive = implement(deleteItem, (input) =>
  Effect.gen(function* deleteItemHandler() {
    const at = yield* locate(input.account, input.id, input.item_id);
    const answer = yield* apply({
      account: input.account,
      id: input.id,
      requests: [{ deleteItem: { location: { index: at.index } } }],
      revision: at.revision,
    });
    return changed(input.id, answer);
  })
);
