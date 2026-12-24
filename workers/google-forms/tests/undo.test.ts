// What a draft lost comes back: each change that runs is made, what it answered as `before` is
// given back through the same function, and the form is again what it was. The fake loses a
// question's grading when what it asks changes, and leaves out zeros, as Google may.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { blankForm, formJson, formsOf } from "../live/store.ts";
import type { Before, Request } from "../src/contracts.ts";
import {
  AsksFirst,
  batchUpdate,
  batchUpdateAny,
  describeBatchUpdateAny,
  moveItem,
  setSettings,
  updateForm,
} from "../src/contracts.ts";
import { allowed, lineOf, runs, untyped } from "./approvals.ts";

const link = { link: { displayText: "Why", uri: "https://example.com/why" } };
const GRADED = {
  correctAnswers: { answers: [{ value: "Bern" }] },
  pointValue: 2,
  whenRight: { material: [link], text: "Well done" },
  whenWrong: { text: "Look again" },
};
const ITEMS = [
  {
    itemId: "a1",
    questionItem: {
      question: {
        choiceQuestion: {
          options: [
            { goToSectionId: "a4", value: "Bern" },
            { goToAction: "SUBMIT_FORM", value: "Basel" },
            { isOther: true },
          ],
          shuffle: true,
          type: "RADIO",
        },
        grading: GRADED,
        questionId: "b1",
        required: true,
      },
    },
    title: "Capital?",
  },
  {
    itemId: "a2",
    questionItem: {
      question: {
        grading: { correctAnswers: { answers: [] }, pointValue: 0 },
        questionId: "b2",
        scaleQuestion: { high: 10, highLabel: "Very", low: 0 },
      },
    },
    title: "How likely?",
  },
  {
    itemId: "a3",
    questionItem: {
      question: {
        grading: { generalFeedback: { text: "" }, pointValue: 0 },
        questionId: "b3",
        textQuestion: {},
      },
    },
  },
  { itemId: "a4", pageBreakItem: {}, title: "About you" },
  {
    itemId: "a5",
    title: "Watch",
    videoItem: {
      caption: "Us",
      video: {
        properties: { alignment: "LEFT", width: 320 },
        youtubeUri: "https://www.youtube.com/watch?v=abc",
      },
    },
  },
  { itemId: "a6", textItem: {}, title: "Thanks" },
];

let made = 0;
/** A draft of its own for each test, and what it looks like now. */
const draft = (extra: Partial<ReturnType<typeof blankForm>> = {}) => {
  made += 1;
  const account = `undo-${made}`;
  const form = blankForm(
    "quiz",
    { description: "All of it", documentTitle: "Quiz", title: "Capitals" },
    {
      items: structuredClone(ITEMS),
      settings: {
        emailCollectionType: "VERIFIED",
        quizSettings: { isQuiz: true },
      },
      ...extra,
    }
  );
  formsOf(account).set("quiz", form);
  return {
    now: () => {
      const { revisionId: _changes, ...rest } = formJson(
        formsOf(account).get("quiz") ?? form
      );
      return rest;
    },
    on: { account, id: "quiz" },
  };
};

type Updated = Extract<Request, { readonly updateItem: object }>["updateItem"];
type Question = NonNullable<Updated["item"]["questionItem"]>["question"];

const question = (index: number, asked: Question, mask: string): Request => ({
  updateItem: {
    item: { questionItem: { question: asked } },
    location: { index },
    updateMask: mask
      .split(",")
      .map((field) => `questionItem.question.${field}`)
      .join(","),
  },
});
const choices = {
  choiceQuestion: { options: [{ value: "Basel" }], type: "CHECKBOX" },
} as const;

const CHANGES: readonly (readonly [string, Request])[] = [
  [
    "other choices, without the right one",
    question(0, choices, "choiceQuestion"),
  ],
  [
    "other choices and points",
    question(
      0,
      { ...choices, grading: { pointValue: 5 } },
      "choiceQuestion,grading"
    ),
  ],
  ["no grading", question(0, {}, "grading")],
  ["an optional question", question(0, { required: false }, "required")],
  ["a required question", question(1, { required: true }, "required")],
  [
    "another scale, where it began at 0",
    question(1, { scaleQuestion: { high: 5, low: 1 } }, "scaleQuestion"),
  ],
  [
    "points where there were 0",
    question(1, { grading: { pointValue: 3 } }, "grading"),
  ],
  [
    "a long text",
    question(2, { textQuestion: { paragraph: true } }, "textQuestion"),
  ],
  [
    "a title and a description",
    {
      updateItem: {
        item: { description: "Think", title: "City?" },
        location: { index: 0 },
        updateMask: "title,description",
      },
    },
  ],
  [
    "a title where there was none",
    {
      updateItem: {
        item: { title: "Say more" },
        location: { index: 2 },
        updateMask: "title",
      },
    },
  ],
  [
    "another video and no caption",
    {
      updateItem: {
        item: { videoItem: { video: { youtubeUri: "https://youtu.be/x" } } },
        location: { index: 4 },
        updateMask: "videoItem.video,videoItem.caption",
      },
    },
  ],
  [
    "no description of the form",
    { updateFormInfo: { info: {}, updateMask: "description" } },
  ],
  [
    "other addresses",
    {
      updateSettings: {
        settings: { emailCollectionType: "DO_NOT_COLLECT" },
        updateMask: "emailCollectionType",
      },
    },
  ],
];

const IDS = ITEMS.map(({ itemId }) => itemId);
const asJson = Schema.decodeUnknownSync(Schema.Json);

/** What was replaced, as a request that puts it back at the place its item has now. */
const givenBack = (before: Before, ids: readonly string[] = IDS) => {
  const { index, info, item, item_id, settings, updateMask } = before ?? {};
  const location = { index: ids.indexOf(item_id ?? "") };
  if (info !== undefined) {
    return { updateFormInfo: { info, updateMask } };
  }
  if (settings !== undefined) {
    return { updateSettings: { settings, updateMask } };
  }
  return item === undefined
    ? { moveItem: { newLocation: { index }, originalLocation: location } }
    : { updateItem: { item, location, updateMask } };
};

/** A batch as a caller without its types sends it, such as one that gives `before` back. */
const batch = async (
  on: { account: string; id: string },
  requests: readonly object[]
) => await runs(untyped(batchUpdate), { ...on, requests: asJson(requests) });

for (const [what, request] of CHANGES) {
  test(`${what}: given back, the form is what it was`, async () => {
    const { now, on } = draft();
    const first = now();
    const changed = await batch(on, [request]);
    assert.equal(changed.failure, undefined, changed.failure?.message);
    assert.notDeepEqual(now(), first);
    const back = await batch(
      on,
      (changed.success?.before ?? []).map((each) => givenBack(each))
    );
    assert.equal(back.failure, undefined, back.failure?.message);
    assert.deepEqual(now(), first);
  });
}

test("a batch given back from the last to the first undoes all of it", async () => {
  const { now, on } = draft();
  const first = now();
  const changed = await batch(on, [
    question(0, choices, "choiceQuestion"),
    question(
      0,
      { ...choices, grading: { pointValue: 9 } },
      "grading,choiceQuestion"
    ),
    { moveItem: { newLocation: { index: 4 }, originalLocation: { index: 1 } } },
    { updateFormInfo: { info: { title: "Cities" }, updateMask: "title" } },
  ]);
  assert.equal(changed.failure, undefined, changed.failure?.message);
  const moved = ["a1", "a3", "a4", "a5", "a2", "a6"];
  const [one = null, two = null, move = null, info = null] =
    changed.success?.before ?? [];
  const back = await batch(on, [
    givenBack(info, moved),
    givenBack(move, moved),
    givenBack(two),
    givenBack(one),
  ]);
  assert.equal(back.failure, undefined, back.failure?.message);
  assert.deepEqual(now(), first);
});

test("the functions for one change are undone by what they answer too", async () => {
  const { now, on } = draft();
  const first = now();
  const texts = await runs(updateForm, { ...on, description: "x", title: "y" });
  await runs(updateForm, { ...on, ...texts.success?.before });
  assert.deepEqual(now(), first);
  const settings = await runs(setSettings, { ...on, email_collection: "none" });
  await runs(setSettings, { ...on, ...settings.success?.before });
  assert.deepEqual(now(), first);
  const moved = await runs(moveItem, { ...on, index: 5, item_id: "a1" });
  assert.deepEqual(moved.success?.before, { index: 0 });
  await runs(moveItem, { ...on, ...moved.success?.before, item_id: "a1" });
  assert.deepEqual(now(), first);
});

const toText = {
  updateItem: {
    item: { questionItem: { question: { textQuestion: {} } } },
    location: { index: 0 },
    updateMask: "questionItem.question.textQuestion",
  },
};
const intoSection = {
  moveItem: { newLocation: { index: 0 }, originalLocation: { index: 3 } },
};
const odd = (youtubeUri: string) => ({
  items: [
    { itemId: "a1", title: "Watch", videoItem: { video: { youtubeUri } } },
  ],
});
const newVideo: Request = {
  updateItem: {
    item: { videoItem: { video: { youtubeUri: "https://youtu.be/x" } } },
    location: { index: 0 },
    updateMask: "videoItem.video",
  },
};

for (const [what, request, reason, extra] of [
  ["a question that asks for something else", toText, "other_question", {}],
  ["a section that choices lead to", intoSection, "leads_there", {}],
  [
    "a video at an address this worker does not send",
    newVideo,
    "no_way_back",
    odd("https://video.example.com/x"),
  ],
  [
    "a setting Google does not say",
    CHANGES.at(-1)?.[1] ?? toText,
    "no_way_back",
    { settings: {} },
  ],
] as const) {
  test(`${what} asks on a draft too, and nothing changes`, async () => {
    const { now, on } = draft(extra);
    const first = now();
    const { failure } = await runs(batchUpdate, { ...on, requests: [request] });
    assert.ok(failure instanceof AsksFirst);
    assert.equal(failure.reason, reason);
    assert.equal(failure.function_id, batchUpdateAny.id);
    assert.deepEqual(now(), first);
  });
}

test("a section no choice leads to moves, and so does a question that leads to one", async () => {
  const { on } = draft({ items: structuredClone(ITEMS.slice(1)) });
  const section = await runs(moveItem, { ...on, index: 0, item_id: "a4" });
  assert.deepEqual(section.success?.before, { index: 2 });
  const { on: whole } = draft();
  const led = await runs(moveItem, { ...whole, index: 0, item_id: "a4" });
  assert.ok(led.failure instanceof AsksFirst);
  const leading = await runs(moveItem, { ...whole, index: 2, item_id: "a1" });
  assert.deepEqual(leading.success?.before, { index: 0 });
});

test("a question becomes another once the person read what it may lose", async () => {
  const { on } = draft();
  const input = {
    ...on,
    published_now: false,
    requests: [
      {
        ...toText,
        asks_now: "choiceQuestion",
        item_id: "a1",
        item_kind_now: "question",
        item_title_now: "Capital?",
      },
    ],
    title_now: "Capitals",
  } as const;
  assert.equal(
    await lineOf(describeBatchUpdateAny, { ...input, account: "work" }),
    'Change the Google Form "Capitals" (…quiz) (not published): change the question with choices no. 1 "Capital?" to: a short text (ANOTHER KIND: may lose its points, right answers, feedback and answer rule; given answers may not fit). As account "work"'
  );
  const { failure, success } = await allowed(batchUpdateAny, input);
  assert.equal(failure, undefined);
  assert.deepEqual(success?.before[0]?.item, {
    questionItem: {
      question: {
        choiceQuestion: ITEMS[0]?.questionItem?.question.choiceQuestion,
        grading: GRADED,
      },
    },
  });
  const otherwise = await allowed(batchUpdateAny, {
    ...input,
    requests: [{ ...input.requests[0], asks_now: "scaleQuestion" }],
  });
  assert.equal(otherwise.failure?._tag, "NotWhatWasApproved");
});
