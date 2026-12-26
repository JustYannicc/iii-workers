// An update takes the place of choices, a grading, a scale, a date or a video whole. What it leaves
// out of what is there is named in the call, read by the person before what comes in its place, and
// looked at again once they approved it.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { batchUpdateAny, describeBatchUpdateAny } from "../src/contracts.ts";
import type { NamedRequest } from "../src/contracts.ts";
import type { Gone, LongList } from "../src/contracts/gone.ts";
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
const rightly = (value: string) => ({
  correctAnswers: { answers: [{ value }] },
  pointValue: 2,
});
const asking = (question: Has) => ({ questionItem: { question } });
const radioNow = (...values: readonly string[]) => ({
  choiceQuestion: {
    options: values.map((value) => ({ value })),
    type: "RADIO",
  },
});
const QUIZ = {
  ...radioNow("Brn", "Basel", "Zug"),
  grading: {
    correctAnswers: { answers: [{ value: "Brn" }, { value: "Zug" }] },
    pointValue: 2,
  },
};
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
      grading: { ...rightly("Bern"), whenRight: { text: "Yes" } },
      textQuestion: {},
    }),
    "short_answer",
    {},
    {
      parts: ["automatic_scoring", "feedback_when_right"],
      right_answers: ["Bern"],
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
    "where choices lead that make place for a text",
    asking(CHOICES),
    "multiple_choice",
    question({ textQuestion: {} }),
    { parts: ["choice_leads"] },
  ],
  [
    "nothing of choices that lead nowhere and make place for a text",
    asking(radioNow("Bern", "Zug")),
    "multiple_choice",
    question({ textQuestion: {} }),
    {},
  ],
  [
    "a right answer whose choice goes",
    asking(QUIZ),
    "multiple_choice",
    radio([{ value: "Basel" }, { value: "Zug" }]),
    { choices: ["Brn"], right_answers: ["Brn"] },
  ],
  [
    "the only right answer, whose choice is reworded, and with it the scoring",
    asking({ ...QUIZ, grading: rightly("Brn") }),
    "multiple_choice",
    radio([{ value: "Bern" }, { value: "Basel" }, { value: "Zug" }]),
    {
      choices: ["Brn"],
      parts: ["automatic_scoring"],
      right_answers: ["Brn"],
    },
  ],
  [
    "both right answers, and with them the scoring",
    asking(QUIZ),
    "multiple_choice",
    radio([{ value: "Basel" }]),
    {
      choices: ["Brn", "Zug"],
      parts: ["automatic_scoring"],
      right_answers: ["Brn", "Zug"],
    },
  ],
  [
    "one of two equal choices",
    asking(radioNow("Bern", "Bern", "Zug")),
    "multiple_choice",
    radio([{ value: "Bern" }, { value: "Zug" }]),
    { choices: ["Bern"] },
  ],
  [
    "a wrong choice, and no right answer",
    asking({ ...QUIZ, grading: rightly("Brn") }),
    "multiple_choice",
    radio([{ value: "Brn" }, { value: "Zug" }]),
    { choices: ["Basel"] },
  ],
  [
    "a choice that is reworded together with the right answer",
    asking({ ...QUIZ, grading: rightly("Brn") }),
    "multiple_choice",
    question({
      choiceQuestion: {
        options: [{ value: "Bern" }, { value: "Basel" }, { value: "Zug" }],
        type: "RADIO",
      },
      grading: rightly("Bern"),
    }),
    { choices: ["Brn"], right_answers: ["Brn"] },
  ],
  [
    "a feedback and a label that are given empty",
    asking({
      grading: { pointValue: 2, whenWrong: { text: "Look again" } },
      scaleQuestion: { high: 5, highLabel: "Good", low: 1 },
    }),
    "linear_scale",
    question({
      grading: { pointValue: 2, whenWrong: { text: "" } },
      scaleQuestion: { high: 5, highLabel: "", low: 1 },
    }),
    { parts: ["high_label", "feedback_when_wrong"] },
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
      assert.equal(failure.request, 0);
      assert.equal(failure.said_otherwise?.length, 1);
      assert.match(failure.message, /\(request 0: [a-z_]+\)/u);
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

const TEN = Array.from({ length: 10 }, (_, at) => `Answer ${at + 1}`);
const LINED = {
  account: "work",
  id: "1FAIpQL_guests",
  published_now: true,
  title_now: "Guest feedback",
};
/** A change of the ten choices of a question, by what is new in the list. */
const listing = (
  options: Parameters<typeof radio>[0],
  gone: Gone,
  long_list: LongList
) => ({
  ...LINED,
  requests: updating(radio(options), gone, "multiple_choice").requests.map(
    (request) => ({
      ...request,
      item_title_now: "How was your stay with us this year?",
      long_list,
    })
  ),
});
const valued = (values: readonly string[]) =>
  values.map((value) => ({ value }));
const stay = (item: Has): There => ({
  answer: ({ method }) => ({
    body:
      method === "GET"
        ? {
            formId: "1FAIpQL_guests",
            info: { title: "Guest feedback" },
            items: [
              {
                itemId: "a1",
                title: "How was your stay with us this year?",
                ...item,
              },
            ],
            publishSettings: { publishState: { isPublished: true } },
            revisionId: "r1",
          }
        : { replies: [{}] },
    status: 200,
  }),
});

test("one of ten choices is corrected by what goes, what is new and how many stay", async () => {
  const corrected = listing(
    valued(TEN.with(2, "Reply 3")),
    {
      choices: ["Answer 3"],
      parts: ["automatic_scoring"],
      right_answers: ["Answer 3"],
    },
    { new: [2], reordered: false }
  );
  const [second = "", ...others] = TEN.slice(1);
  const moved = listing(
    [
      ...valued(others),
      { value: second },
      { goToAction: "SUBMIT_FORM", value: "Answer 1" },
    ],
    {},
    { new: [9], reordered: true }
  );
  const said = [
    await lineOf(describeBatchUpdateAny, corrected),
    await lineOf(describeBatchUpdateAny, moved),
  ];
  assert.deepEqual(said, [
    'Change the Google Form "Guest feedback" ("…guests") (PUBLISHED): change multiple choice question no. 1 "How was your …": LOSES choice "Answer 3" (right answer), automatic scoring; now one of 10: no. 3 "Reply 3" / 9 stay, in their order. As account "work"',
    'Change the Google Form "Guest feedback" ("…guests") (PUBLISHED): change multiple choice question no. 1 "How was your stay with us this year?" to: one of 10: no. 10 "Answer 1" (submits the form) / 9 stay, IN ANOTHER ORDER. As account "work"',
  ]);
  const there = stay(
    asking({ ...radioNow(...TEN), grading: rightly("Answer 3") })
  );
  for (const input of [corrected, moved]) {
    // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all of them
    const { changes, failure } = await allowed(batchUpdateAny, input, there);
    assert.equal(failure, undefined, failure?.message);
    assert.equal(changes.length, 1);
  }
  for (const long_list of [
    { new: [], reordered: false },
    { new: [2, 3], reordered: false },
    { new: [3], reordered: false },
    { new: [2], reordered: true },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all of them
    const { changes, failure } = await allowed(
      batchUpdateAny,
      listing(
        valued(TEN.with(2, "Reply 3")),
        { choices: ["Answer 3"] },
        long_list
      ),
      stay(asking(radioNow(...TEN)))
    );
    assert.ok(failure?._tag === "NotWhatWasApproved");
    assert.deepEqual(
      [failure.request, failure.said_otherwise],
      [0, ["long_list"]]
    );
    assert.deepEqual(changes, []);
  }
});

test("a lost lead is among what goes, and a new image among what is new", async () => {
  const [first = "", second = "", ...others] = TEN;
  const now = {
    choiceQuestion: {
      options: [
        { goToAction: "SUBMIT_FORM", value: first },
        ...valued([second, ...others]),
      ],
      type: "RADIO",
    },
  };
  const unled = [valued(TEN), { leads: [first] }] as const;
  const pictured = [
    [
      { goToAction: "SUBMIT_FORM", value: first },
      { image: { sourceUri: "https://example.com/a.png" }, value: second },
      ...valued(others),
    ],
    {},
  ] as const;
  for (const [[options, gone], places, isTaken] of [
    [unled, [], true],
    [unled, [0], false],
    [pictured, [1], true],
    [pictured, [], false],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all of them
    const { failure } = await allowed(
      batchUpdateAny,
      listing(options, gone, { new: places, reordered: false }),
      stay(asking(now))
    );
    assert.equal(failure === undefined, isTaken, failure?.message);
  }
});

test("another order is said where the whole list would cut its choices", async () => {
  const alike = [
    "I would like a pizza with everything on it",
    "I would like a pizza with nothing on it",
    "I would like a pizza with something on it",
  ];
  const input = listing(
    valued(alike.toReversed()),
    {},
    { new: [], reordered: true }
  );
  assert.match(
    await lineOf(describeBatchUpdateAny, input),
    /to: one of 3: 3 stay, IN ANOTHER ORDER\./u
  );
});

test("choices that lead somewhere make place for a text in one ordinary call", async () => {
  const input = {
    ...LINED,
    requests: updating(
      question({ textQuestion: {} }),
      { parts: ["choice_leads"] },
      "multiple_choice"
    ).requests.map((request) => ({
      ...request,
      item_title_now: "How was your stay with us this year?",
    })),
  };
  assert.match(
    await lineOf(describeBatchUpdateAny, input),
    /TO short answer: LOSES choice leads; now a short text/u
  );
});

test("a list that fits is read whole, and long_list names places of a list there is", async () => {
  const input = listing(
    valued(["Good", "Bad"]),
    { choices: ["Fair"] },
    { new: [], reordered: false }
  );
  assert.match(
    await lineOf(describeBatchUpdateAny, input),
    /LOSES choice "Fair"; now one of "Good" \/ "Bad"\./u
  );
  const isTaken = Schema.is(batchUpdateAny.input);
  assert.ok(isTaken(input));
  const placed = (long_list: LongList) =>
    listing(valued(["Good", "Bad"]), {}, long_list);
  assert.ok(!isTaken(placed({ new: [2], reordered: false })));
  assert.ok(!isTaken(placed({ new: [1, 1], reordered: false })));
  assert.ok(
    !isTaken({
      ...input,
      requests: input.requests.map((request) => ({
        ...request,
        asks_now: "short_answer" as const,
      })),
    })
  );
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
      {
        parts: ["automatic_scoring", "feedback_when_right"],
        right_answers: ["Bern"],
      },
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
    'Change the Google Form "Quiz" ("…f1") (published: whoever answers it sees this): change the multiple choice question no. 1 "Capital?": LOSES choices "Zug" / "Chur", where "Bern" leads, Other; now one of "Bern" / "Basel". As account "work"',
    'Change the Google Form "Quiz" ("…f1") (published: whoever answers it sees this): change the short answer question no. 1 "Capital?": LOSES right answer "Bern", automatic scoring, feedback if right; now 3 points. As account "work"',
    `Change the Google Form "Quiz" ("…f1") (published: whoever answers it sees this): change the linear scale question no. 1 "Capital?": LOSES high end's label, low end's label; now a scale from 1 to 10. As account "work"`,
    'Change the Google Form "Quiz" ("…f1") (PUBLISHED): change no. 1 "Capital?" FROM multiple choice TO checkboxes: LOSES choice "Zug"; now any of "Bern" (may lose its grading and answer rule; given answers may not fit). As account "work"',
    'Change the Google Form "Guest feedback" ("…guests") (PUBLISHED): change multiple choice question no. 1 "How was your stay with us this year?": LOSES choice "Neither good nor bad", Other; now one of "Very good" / "Good" / "Bad". As account "work"',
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
