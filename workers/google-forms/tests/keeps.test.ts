// An update takes the place of choices, a grading, a scale, a date or a video whole. What it leaves
// out of what is there is named in the call, read by the person before what comes in its place, and
// looked at again once they approved it.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { batchUpdateAny, describeBatchUpdateAny } from "../src/contracts.ts";
import type { NamedRequest } from "../src/contracts.ts";
import type { Gone } from "../src/contracts/gone.ts";
import { allowed, lineOf } from "./approvals.ts";
import type { There } from "./approvals.ts";

type Update = Extract<NamedRequest, { readonly updateItem: object }>;
type Item = Update["updateItem"]["item"];
type Has = Readonly<Record<string, Schema.Json>>;

const why = "https://example.org/a";
const film = "https://youtu.be/a1";
const CHOICES = {
  choiceQuestion: {
    options: [
      { goToSectionId: "s1", value: "Bern" },
      { goToAction: "SUBMIT_FORM", value: "Basel" },
      { value: "Zug" },
      { goToAction: "RESTART_FORM", isOther: true },
    ],
    shuffle: true,
    type: "RADIO",
  },
} as const;
const GRADING = {
  grading: {
    correctAnswers: { answers: [{ value: "Bern" }, { value: "Zug" }] },
    generalFeedback: { text: "Thanks" },
    pointValue: 2,
    whenRight: {
      material: [
        { link: { displayText: "Why", uri: why } },
        { video: { youtubeUri: film } },
      ],
      text: "Well done",
    },
    whenWrong: { text: "Look again" },
  },
} as const;
const asking = (question: Has) => ({ questionItem: { question } });
const radioNow = (...values: readonly string[]) => ({
  choiceQuestion: {
    options: values.map((value) => ({ value })),
    type: "RADIO",
  },
});
const watching = (video: Has) => ({ videoItem: { video } });

/** A published form with one item as Google has it, and what Google answers a change of it. */
const having = (item: Has): There => ({
  answer: ({ method }) => ({
    body:
      method === "GET"
        ? {
            formId: "f1",
            info: { title: "Quiz" },
            items: [{ itemId: "a1", title: "Capital?", ...item }],
            publishSettings: { publishState: { isPublished: true } },
            revisionId: "r1",
          }
        : { replies: [{}] },
    status: 200,
  }),
});

const updating = (
  item: Item,
  gone: Gone | undefined,
  asks_now: Update["asks_now"]
) => ({
  id: "f1",
  published_now: true,
  requests: [
    {
      asks_now,
      ...(gone && { gone }),
      item_id: "a1",
      item_kind_now: item.videoItem === undefined ? "question" : "video",
      item_title_now: "Capital?",
      updateItem: {
        item,
        location: { index: 0 },
        updateMask:
          item.videoItem === undefined
            ? Object.keys(item.questionItem?.question ?? { grading: null })
                .map((field) => `questionItem.question.${field}`)
                .join(",")
            : "videoItem.video",
      },
    } satisfies Update,
  ],
  title_now: "Quiz",
});

const question = (
  asked: NonNullable<Item["questionItem"]>["question"]
): Item => ({ questionItem: { question: asked } });
const radio = (
  options: NonNullable<
    NonNullable<Item["questionItem"]>["question"]["choiceQuestion"]
  >["options"],
  shuffle?: boolean
) =>
  question({
    choiceQuestion: {
      options,
      type: "RADIO",
      ...(shuffle !== undefined && { shuffle }),
    },
  });

const CASES: readonly (readonly [
  what: string,
  now: Has,
  asks_now: Update["asks_now"],
  change: Item,
  gone: Gone,
])[] = [
  [
    "choices left out, Other and the shuffling",
    asking(CHOICES),
    "multiple_choice",
    radio([{ goToAction: "SUBMIT_FORM", value: "Basel" }]),
    { choices: ["Zug", "Bern"], parts: ["shuffle", "other_choice"] },
  ],
  [
    "where choices lead that stay",
    asking(CHOICES),
    "multiple_choice",
    radio(
      [
        { value: "Bern" },
        { goToAction: "SUBMIT_FORM", value: "Basel" },
        { value: "Zug" },
        { isOther: true },
      ],
      true
    ),
    { leads: ["Bern"], parts: ["other_choice_lead"] },
  ],
  [
    "choices left out of another kind of choices",
    asking(radioNow("Bern", "Zug")),
    "multiple_choice",
    question({
      choiceQuestion: { options: [{ value: "Bern" }], type: "CHECKBOX" },
    }),
    { choices: ["Zug"] },
  ],
  [
    "right answers, feedback and its links",
    asking({
      grading: {
        ...GRADING.grading,
        whenRight: { material: [{ link: { uri: why } }], text: "Yes" },
      },
      textQuestion: {},
    }),
    "short_answer",
    question({
      grading: {
        correctAnswers: { answers: [{ value: "Bern" }] },
        pointValue: 3,
      },
    }),
    {
      links: [why],
      parts: ["feedback", "feedback_when_right", "feedback_when_wrong"],
      right_answers: ["Zug"],
    },
  ],
  [
    "a link of feedback that stays, and the name of another",
    asking({
      grading: { pointValue: 2, whenRight: GRADING.grading.whenRight },
      textQuestion: {},
    }),
    "short_answer",
    question({
      grading: {
        pointValue: 2,
        whenRight: { material: [{ link: { uri: why } }], text: "Yes" },
      },
    }),
    { links: [film], parts: ["link_name"] },
  ],
  [
    "the labels of a scale",
    asking({
      scaleQuestion: { high: 5, highLabel: "Good", low: 1, lowLabel: "Bad" },
    }),
    "linear_scale",
    question({ scaleQuestion: { high: 10, low: 1 } }),
    { parts: ["high_label", "low_label"] },
  ],
  [
    "the time and the year of a date",
    asking({ dateQuestion: { includeTime: true, includeYear: true } }),
    "date",
    question({ dateQuestion: {} }),
    { parts: ["time", "year"] },
  ],
  [
    "how a video is laid out",
    watching({
      properties: { alignment: "LEFT", width: 320 },
      youtubeUri: film,
    }),
    null,
    { videoItem: { video: { youtubeUri: "https://youtu.be/b2" } } },
    { parts: ["video_alignment", "video_width"] },
  ],
  [
    "what this worker has no field for",
    asking({ scaleQuestion: { high: 5, low: 1, mood: "calm" } }),
    "linear_scale",
    question({ scaleQuestion: { high: 6, low: 1 } }),
    { parts: ["something_else"] },
  ],
  [
    "nothing, when all of it is given again",
    asking(CHOICES),
    "multiple_choice",
    radio(
      [
        { goToAction: "SUBMIT_FORM", value: "Bern" },
        { goToAction: "SUBMIT_FORM", value: "Basel" },
        { value: "Zug" },
        { goToAction: "SUBMIT_FORM", isOther: true },
      ],
      true
    ),
    {},
  ],
  [
    "all of a grading that is taken off",
    asking({
      grading: {
        correctAnswers: { answers: [{ value: "Bern" }, { value: "Zug" }] },
        pointValue: 2,
        whenRight: { material: [{ link: { uri: why } }], text: "Yes" },
      },
      textQuestion: {},
    }),
    "short_answer",
    {},
    {
      links: [why],
      parts: ["feedback_when_right"],
      right_answers: ["Bern", "Zug"],
    },
  ],
  [
    "nothing of a grading that gets other words",
    asking({
      grading: {
        correctAnswers: { answers: [{ value: "Bern" }] },
        pointValue: 2,
        whenWrong: { text: "Look again" },
      },
      textQuestion: {},
    }),
    "short_answer",
    question({
      grading: {
        correctAnswers: { answers: [{ value: "Bern" }] },
        pointValue: 3,
        whenWrong: { text: "No" },
      },
    }),
    {},
  ],
  [
    "nothing of choices that a text takes the place of",
    asking(CHOICES),
    "multiple_choice",
    question({ grading: { pointValue: 1 }, textQuestion: {} }),
    {},
  ],
];

for (const [what, now, asks_now, change, gone] of CASES) {
  test(`an update names what goes: ${what}`, async () => {
    const named = await allowed(
      batchUpdateAny,
      updating(change, gone, asks_now),
      having(now)
    );
    assert.equal(named.failure, undefined, named.failure?.message);
    assert.deepEqual(named.changes[0]?.body, {
      requests: [
        {
          updateItem: updating(change, gone, asks_now).requests[0]?.updateItem,
        },
      ],
      writeControl: { requiredRevisionId: "r1" },
    });

    const others: readonly Gone[] = [
      { ...gone, choices: [...(gone.choices ?? []), "x"] },
      ...(
        ["choices", "leads", "links", "parts", "right_answers"] as const
      ).flatMap((list) =>
        (gone[list] ?? []).length === 0
          ? []
          : [{ ...gone, [list]: gone[list]?.slice(1) }]
      ),
    ];
    for (const other of others) {
      // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all of them
      const { changes, failure } = await allowed(
        batchUpdateAny,
        updating(change, other, asks_now),
        having(now)
      );
      assert.ok(failure?._tag === "NotWhatWasApproved", JSON.stringify(other));
      assert.equal(failure.reason, "other_loss");
      assert.deepEqual(changes, []);
    }
  });
}

test("a change earlier in the batch counts for what goes later", async () => {
  const first = updating(
    question({ dateQuestion: { includeYear: true } }),
    { parts: ["time"] },
    "date"
  );
  const second = updating(
    question({ dateQuestion: {} }),
    { parts: ["year"] },
    "date"
  );
  const { failure } = await allowed(
    batchUpdateAny,
    { ...first, requests: [...first.requests, ...second.requests] },
    having(asking({ dateQuestion: { includeTime: true, includeYear: true } }))
  );
  assert.equal(failure, undefined, failure?.message);
});

test("what goes is said exactly with an update that replaces something whole", () => {
  const isTaken = Schema.is(batchUpdateAny.input);
  const choices = radio([{ value: "Bern" }]);
  assert.ok(isTaken(updating(choices, {}, "multiple_choice")));
  assert.ok(!isTaken(updating(choices, undefined, "multiple_choice")));
  const required = question({ required: true });
  assert.ok(isTaken(updating(required, undefined, "multiple_choice")));
  assert.ok(!isTaken(updating(required, {}, "multiple_choice")));
  const video = { videoItem: { video: { youtubeUri: film } } };
  assert.ok(!isTaken(updating(video, undefined, null)));
});

test("the person reads what goes before what comes, in one line of ordinary length", async () => {
  const ordinary = updating(
    radio([{ value: "Very good" }, { value: "Good" }, { value: "Bad" }]),
    { choices: ["Neither good nor bad"], parts: ["other_choice"] },
    "multiple_choice"
  );
  const lines = [
    updating(
      radio([{ value: "Bern" }, { value: "Basel" }]),
      { choices: ["Zug", "Chur"], leads: ["Bern"], parts: ["other_choice"] },
      "multiple_choice"
    ),
    updating(
      question({ grading: { pointValue: 3 } }),
      { parts: ["feedback_when_right"], right_answers: ["Bern"] },
      "short_answer"
    ),
    updating(
      question({ scaleQuestion: { high: 10, low: 1 } }),
      { parts: ["high_label", "low_label"] },
      "linear_scale"
    ),
    updating(
      question({
        choiceQuestion: { options: [{ value: "Bern" }], type: "CHECKBOX" },
      }),
      { choices: ["Zug"] },
      "multiple_choice"
    ),
    {
      ...ordinary,
      id: "1FAIpQL_guests",
      requests: ordinary.requests.map((request) => ({
        ...request,
        item_title_now: "How was your stay with us this year?",
      })),
      title_now: "Guest feedback",
    },
  ];
  const said = await Promise.all(
    lines.map(
      async (input) =>
        await lineOf(describeBatchUpdateAny, { ...input, account: "work" })
    )
  );
  assert.deepEqual(said, [
    'Change the Google Form "Quiz" (…f1) (published: whoever answers it sees this): change the multiple choice question no. 1 "Capital?": LOSES choices "Zug" / "Chur", where "Bern" leads, Other; now one of "Bern" / "Basel". As account "work"',
    'Change the Google Form "Quiz" (…f1) (published: whoever answers it sees this): change the short answer question no. 1 "Capital?": LOSES right answer "Bern", automatic scoring, feedback if right; now 3 points. As account "work"',
    `Change the Google Form "Quiz" (…f1) (published: whoever answers it sees this): change the linear scale question no. 1 "Capital?": LOSES high end's label, low end's label; now a scale from 1 to 10. As account "work"`,
    'Change the Google Form "Quiz" (…f1) (PUBLISHED): change no. 1 "Capital?" FROM multiple choice TO checkboxes: LOSES choice "Zug"; now any of "Bern" (may lose its grading and answer rule; given answers may not fit). As account "work"',
    'Change the Google Form "Guest feedback" (…guests) (PUBLISHED): change the multiple choice question no. 1 "How was your stay with us this year?": LOSES choice "Neither good nor bad", Other; now one of "Very good" / "Good" / "Bad". As account "work"',
  ]);
});

test("a call whose line has no room for all that goes is refused", () => {
  const isTaken = Schema.is(batchUpdateAny.input);
  const choices = Array.from({ length: 30 }, (_, at) => `Choice ${at}`);
  assert.ok(
    !isTaken(
      updating(radio([{ value: "Bern" }]), { choices }, "multiple_choice")
    )
  );
});
