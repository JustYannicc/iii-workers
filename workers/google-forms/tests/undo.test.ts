// What a draft lost comes back: each change that runs is made, what it answered as `before` is
// given back through the same function, and the form is again what it was. The fake loses a
// question's grading when what it asks changes, and leaves out zeros, as Google may.
import assert from "node:assert/strict";

import { Schema, Struct } from "effect";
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
import type { Asked } from "../src/contracts/requests.ts";
import { allowed, lineOf, linesOf, runs, untyped } from "./approvals.ts";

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
  choiceQuestion: { options: [{ value: "Basel" }], type: "RADIO" },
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
type Json = typeof Schema.Json.Type;
const asJson = Schema.decodeUnknownSync(Schema.Json);
const asObject = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Json)
);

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

const RULED = [
  ["short_answer", { textQuestion: {} }, "textQuestion"],
  ["paragraph", { textQuestion: { paragraph: true } }, "textQuestion"],
  [
    "checkboxes",
    { choiceQuestion: { options: [{ value: "a" }], type: "CHECKBOX" } },
    "choiceQuestion",
  ],
] as const;
for (const [kind, asked, field] of RULED) {
  test(`a draft's ${kind} given anew asks, since it may have an answer rule; its points do not`, async () => {
    const { now, on } = draft({
      items: [{ itemId: "a1", questionItem: { question: { ...asked } } }],
    });
    const first = now();
    const { failure } = await batch(on, [question(0, asked, field)]);
    assert.ok(failure instanceof AsksFirst);
    assert.equal(failure.reason, "answer_rule");
    assert.equal(failure.function_id, batchUpdateAny.id);
    assert.deepEqual(now(), first);
    const points = await batch(on, [
      question(
        0,
        { grading: { pointValue: 1 }, required: true },
        "grading,required"
      ),
    ]);
    assert.equal(points.failure, undefined, points.failure?.message);
    const line = await lineOf(describeBatchUpdateAny, {
      id: "quiz",
      published_now: false,
      requests: [
        {
          asks_now: kind,
          ...(field === "choiceQuestion" && { gone: {} }),
          item_id: "a1",
          item_kind_now: "question",
          item_title_now: null,
          updateItem: {
            item: { questionItem: { question: asked } },
            location: { index: 0 },
            updateMask: `questionItem.question.${field}`,
          },
        },
      ],
      title_now: "Capitals",
    });
    assert.match(line, /\(may lose its answer rule\)/u);
  });
}

const retitled = {
  updateItem: {
    item: { title: "City?" },
    location: { index: 0 },
    updateMask: "title",
  },
};
for (const [what, request] of [
  ["an item's title", retitled],
  [
    "the form's title",
    { updateFormInfo: { info: { title: "Cities" }, updateMask: "title" } },
  ],
  [
    "the form's description, taken off",
    { updateFormInfo: { info: {}, updateMask: "description" } },
  ],
] as const satisfies readonly (readonly [string, Request])[]) {
  test(`${what} asks on a draft too, since it may have formatting and links`, async () => {
    const { now, on } = draft();
    const first = now();
    const { failure } = await batch(on, [request]);
    assert.ok(failure instanceof AsksFirst);
    assert.equal(failure.reason, "text_format");
    assert.equal(failure.function_id, batchUpdateAny.id);
    assert.deepEqual(now(), first);
  });
}

test("a text where there was none is written without asking, and taken off once the person agreed", async () => {
  const { now, on } = draft();
  const first = now();
  const added = await batch(on, [
    {
      updateItem: {
        item: { description: "Think", title: "Say more" },
        location: { index: 2 },
        updateMask: "title,description",
      },
    },
  ]);
  assert.equal(added.failure, undefined, added.failure?.message);
  const [before = null] = added.success?.before ?? [];
  const request = givenBack(before);
  const alone = await batch(on, [request]);
  assert.ok(alone.failure instanceof AsksFirst);
  const back = await allowed(untyped(batchUpdateAny), {
    ...on,
    published_now: false,
    requests: [
      {
        ...asObject(asJson(request)),
        asks_now: "short_answer",
        item_id: "a3",
        item_kind_now: "question",
        item_title_now: "Say more",
      },
    ],
    title_now: "Capitals",
  });
  assert.equal(back.failure, undefined, back.failure?.message);
  assert.deepEqual(now(), first);
});

const describing = (description: string): Request => ({
  updateFormInfo: { info: { description }, updateMask: "description" },
});

test("what a batch wrote itself can be written again in it, and nothing else can", async () => {
  const checkboxes = {
    choiceQuestion: { options: [{ value: "a" }], type: "CHECKBOX" },
  } as const;
  const adding: Request = {
    createItem: {
      item: { questionItem: { question: checkboxes }, title: "City?" },
      location: { index: 0 },
    },
  };
  const rewriting = [
    retitled,
    question(0, checkboxes, "choiceQuestion"),
    question(0, { textQuestion: {} }, "textQuestion"),
  ];
  const { now, on } = draft({
    info: { documentTitle: "Capitals", title: "Capitals" },
  });
  const own = await batch(on, [
    describing("First"),
    describing("Second"),
    adding,
    ...rewriting,
  ]);
  assert.equal(own.failure, undefined, own.failure?.message);
  const first = now();
  // The item that was there moved one down, and is not the batch's own.
  const other = await batch(on, [
    adding,
    {
      ...retitled,
      updateItem: { ...retitled.updateItem, location: { index: 1 } },
    },
  ]);
  assert.ok(other.failure instanceof AsksFirst);
  assert.equal(other.failure.reason, "text_format");
  // What an earlier batch wrote is there now.
  const later = await batch(on, [describing("Third")]);
  assert.ok(later.failure instanceof AsksFirst);
  assert.deepEqual(now(), first);
});

/** What the person reads of another title for the form and for an item of it. */
const retitling = async (title_now: string, item_title_now: string | null) =>
  await lineOf(describeBatchUpdateAny, {
    account: "work",
    id: "quiz",
    published_now: false,
    requests: [
      {
        ...retitled,
        asks_now: "multiple_choice",
        item_id: "a1",
        item_kind_now: "question",
        item_title_now,
      },
      { updateFormInfo: { info: { title: "Cities" }, updateMask: "title" } },
    ],
    title_now,
  });

test("the line says that formatting and links may go, only where a text is there", async () => {
  const both = await retitling("Capitals", "Capital?");
  assert.equal(both.split("(may lose its formatting and links)").length, 3);
  assert.doesNotMatch(await retitling("", null), /may lose/u);
});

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
    {
      updateSettings: {
        settings: { emailCollectionType: "DO_NOT_COLLECT" },
        updateMask: "emailCollectionType",
      },
    },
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
  assert.ok(texts.failure instanceof AsksFirst);
  assert.equal(texts.failure.reason, "text_format");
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
  ["a question of another field", toText, "other_question", {}],
  [
    "checkboxes in place of multiple choice",
    question(
      0,
      { choiceQuestion: { ...choices.choiceQuestion, type: "CHECKBOX" } },
      "choiceQuestion"
    ),
    "other_question",
    {},
  ],
  [
    "a long text in place of a short one",
    question(2, { textQuestion: { paragraph: true } }, "textQuestion"),
    "other_question",
    {},
  ],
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
        asks_now: "multiple_choice",
        gone: { parts: ["choice_leads"] },
        item_id: "a1",
        item_kind_now: "question",
        item_title_now: "Capital?",
      },
    ],
    title_now: "Capitals",
  } as const;
  assert.equal(
    await lineOf(describeBatchUpdateAny, { ...input, account: "work" }),
    'Change the Google Form "Capitals" (…quiz) (not published): change no. 1 "Capital?" FROM multiple choice TO short answer: LOSES choice leads; now a short text (may lose its grading and answer rule; given answers may not fit). As account "work"'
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
});

/** One question of every kind that Google's API makes. */
const KINDS = {
  checkboxes: {
    choiceQuestion: { options: [{ value: "a" }], type: "CHECKBOX" },
  },
  date: { dateQuestion: { includeYear: true } },
  dropdown: {
    choiceQuestion: { options: [{ value: "a" }], type: "DROP_DOWN" },
  },
  duration: { timeQuestion: { duration: true } },
  linear_scale: { scaleQuestion: { high: 5, low: 0 } },
  multiple_choice: {
    choiceQuestion: { options: [{ value: "a" }], type: "RADIO" },
  },
  paragraph: { textQuestion: { paragraph: true } },
  rating: { ratingQuestion: { iconType: "STAR", ratingScaleLevel: 5 } },
  short_answer: { textQuestion: {} },
  time: { timeQuestion: {} },
} as const satisfies Record<Exclude<Asked, "file_upload">, Question>;
const PAIRS = Struct.keys(KINDS).flatMap((from) =>
  Struct.keys(KINDS)
    .filter((to) => to !== from)
    .map((to) => ({ from, to }))
);
const REPLACED_WHOLE =
  /"(?:choiceQuestion|dateQuestion|grading|scaleQuestion)":/u;
const OF_CHOICES: ReadonlySet<Asked> = new Set([
  "checkboxes",
  "dropdown",
  "multiple_choice",
]);
/** Whether an update of such a question says what goes. */
const saysGone = (asks_now: Asked, change: Json) =>
  REPLACED_WHOLE.test(JSON.stringify(change)) || OF_CHOICES.has(asks_now);
const LOST = { generalFeedback: { text: "Well" }, pointValue: 0 };

for (const { from, to } of PAIRS) {
  test(`${from} to ${to}: asks, is held to ${from}, and comes back whole`, async () => {
    const { now, on } = draft({
      items: [
        {
          itemId: "a1",
          questionItem: { question: { ...KINDS[from], grading: LOST } },
        },
      ],
    });
    const first = now();
    const request = question(0, KINDS[to], Object.keys(KINDS[to]).join(","));
    const alone = await runs(batchUpdate, { ...on, requests: [request] });
    assert.ok(alone.failure instanceof AsksFirst);
    assert.equal(alone.failure.reason, "other_question");

    /** The change once the person approved it, of a question they read to be `asks_now`. */
    const approved = async (asks_now: Asked, change: Json) =>
      await allowed(untyped(batchUpdateAny), {
        ...on,
        published_now: false,
        requests: [
          {
            ...asObject(change),
            ...(saysGone(asks_now, change) ? { gone: {} } : undefined),
            asks_now,
            item_id: "a1",
            item_kind_now: "question",
            item_title_now: null,
          },
        ],
        title_now: "Capitals",
      });
    const otherwise = await approved(to, asJson(request));
    assert.equal(otherwise.failure?._tag, "NotWhatWasApproved");
    assert.deepEqual(now(), first);

    const changed = await approved(from, asJson(request));
    assert.equal(changed.failure, undefined, changed.failure?.message);
    assert.notDeepEqual(now(), first);
    const [before = null] = changed.success?.before ?? [];
    const back = await approved(to, asJson(givenBack(before, ["a1"])));
    assert.equal(back.failure, undefined, back.failure?.message);
    assert.deepEqual(now(), first);
  });
}

test("a question of a kind nobody here knows is not half undone", async () => {
  const { now, on } = draft({
    items: [
      {
        itemId: "a1",
        questionItem: { question: { grading: GRADED, moodQuestion: {} } },
      },
    ],
  });
  const change = {
    asks_now: null,
    item_id: "a1",
    item_kind_now: "question" as const,
    item_title_now: null,
  };
  const input = { ...on, published_now: false, title_now: "Capitals" };
  const changed = await allowed(batchUpdateAny, {
    ...input,
    requests: [{ ...change, ...toText }],
  });
  assert.equal(changed.failure, undefined, changed.failure?.message);
  const after = now();
  const [before = null] = changed.success?.before ?? [];
  const back = await allowed(untyped(batchUpdateAny), {
    ...input,
    requests: [
      {
        ...asObject(givenBack(before, ["a1"])),
        ...change,
        asks_now: "short_answer",
        gone: {},
      },
    ],
  });
  assert.equal(back.failure?._tag, "CallFailed");
  assert.deepEqual(now(), after);
});

test("a short answer becomes checkboxes in one line, with ordinary choices", async () => {
  const line = await lineOf(describeBatchUpdateAny, {
    account: "work",
    id: "1FAIpQL_guests",
    published_now: true,
    requests: [
      {
        asks_now: "short_answer",
        gone: {},
        item_id: "a1",
        item_kind_now: "question",
        item_title_now: "How was your stay with us this year?",
        updateItem: {
          item: {
            questionItem: {
              question: {
                choiceQuestion: {
                  options: ["Good", "Fair", "Bad"].map((value) => ({ value })),
                  type: "CHECKBOX",
                },
              },
            },
          },
          location: { index: 0 },
          updateMask: "questionItem.question.choiceQuestion",
        },
      },
    ],
    title_now: "Guest feedback",
  });
  assert.equal(
    line,
    'Change the Google Form "Guest feedback" (…guests) (PUBLISHED): change no. 1 "How was your stay wit…" (36) FROM short answer TO checkboxes: any of "Good" / "Fair" / "Bad" (may lose its grading and answer rule; given answers may not fit). As account "work"'
  );
});

test("every change of kind says from what to what, and what may go", async () => {
  const lines = await linesOf(
    describeBatchUpdateAny,
    PAIRS.map(({ from, to }) => ({
      id: "quiz",
      published_now: true,
      requests: [
        {
          asks_now: from,
          ...(saysGone(from, asJson(KINDS[to])) ? { gone: {} } : undefined),
          item_id: "a1",
          item_kind_now: "question" as const,
          item_title_now: "Capital?",
          updateItem: {
            item: { questionItem: { question: KINDS[to] } },
            location: { index: 0 },
            updateMask: `questionItem.question.${Object.keys(KINDS[to]).join(",")}`,
          },
        },
      ],
      title_now: "Capitals",
    }))
  );
  for (const [at, { from, to }] of PAIRS.entries()) {
    const said = `FROM ${from} TO ${to}: `.replaceAll("_", " ");
    const line = lines[at] ?? "";
    assert.ok(line.includes(said), line);
    assert.match(line, /answer rule; given answers may not fit/u);
  }
});
