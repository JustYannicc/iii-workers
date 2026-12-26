// Every field a call that asks can give is in the line the person reads: each contract's input is
// gone through field by field, those inside its lists and objects too, so a new field fails here
// until the line says it.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { refusedWhenLong } from "google-suite/testing";
import type { FunctionSpec } from "iii-effect/contract";
import { unshownFields } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import type { NamedRequest } from "../src/contracts.ts";
import { PARTS } from "../src/contracts/gone.ts";
import { ASKED as KINDS, kindAsked } from "../src/contracts/requests.ts";
import { ANYONE_NOW, lineOf, linesOf } from "./approvals.ts";

type Describe<I> = FunctionSpec<
  { readonly arguments: I },
  { readonly summary: string },
  never
>;

/** Each sample, a change of `plain`, and a line of its own, beside long texts too; `held` are ids. */
const fields = <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: Describe<I>,
  plain: I,
  crowd: Partial<I>,
  samples: readonly Partial<I>[],
  held: readonly string[] = []
) => {
  test(`${contract.id}: every field is in its line`, async () => {
    const problems = await unshownFields({
      contract,
      crowd,
      held: Object.fromEntries(
        held.map((path) => [path, "held against Google"])
      ),
      lineOf: async (input) => await lineOf(describe, input),
      plain,
      samples,
    });
    assert.deepEqual(problems, []);
    assert.deepEqual(refusedWhenLong(contract, plain, crowd, samples), []);
  });
};

const LONG = "Road trip ".repeat(25);
const account = { account: "work" };
// Two forms can be called the same: the end of the id tells them apart.
const id = { id: "1FAIpQL_other-form" };

fields(
  contracts.setPublishSettings,
  contracts.describePublish,
  {
    id: "f1",
    may_answer_now: ANYONE_NOW,
    published: true,
    title_now: "Party",
  },
  { title_now: LONG },
  [
    account,
    id,
    { accepting_responses: false },
    { may_answer_now: null },
    { may_answer_now: { anyone: false, domains: [], named: 0 } },
    { may_answer_now: { anyone: false, domains: ["b.example"], named: 0 } },
    { may_answer_now: { anyone: false, domains: ["b.example"], named: 1 } },
    { may_answer_now: { anyone: false, domains: [], named: 2 } },
    { published: false },
    { title_now: "Trip" },
    { title_now: "" },
  ]
);

fields(
  contracts.trashAny,
  contracts.describeTrashAny,
  { id: "f1", name_now: "Party", published_now: true },
  { name_now: "Road trip ".repeat(8) },
  [
    account,
    id,
    { name_now: "Trip" },
    { published_now: null },
    { published_now: false },
    { restore: true },
  ]
);

test("a name in Drive is read whole, or the call is refused", () => {
  const isTaken = Schema.is(contracts.trashAny.input);
  const named = (name_now: string) =>
    isTaken({ id: "f1", name_now, published_now: true });
  assert.ok(named("Road trip ".repeat(9)));
  assert.ok(!named(LONG));
});

const item = {
  id: "f1",
  index_now: 1,
  item_id: "a1",
  item_kind: "question",
  item_title_now: "Food?",
  published_now: true,
  title_now: "Party",
} as const;
fields(
  contracts.deleteItem,
  contracts.describeDeleteItem,
  item,
  { item_title_now: LONG, title_now: LONG },
  [
    account,
    id,
    { index_now: 2 },
    { item_kind: "image" },
    { item_kind: "video" },
    { item_kind: "page_break" },
    { item_title_now: "Drinks?" },
    { item_title_now: null },
    { published_now: false },
    { title_now: "Trip" },
  ],
  ["item_id"]
);

type KeyOf<One> = One extends NamedRequest ? keyof One : never;
type Of<Kind extends KeyOf<NamedRequest>> = NamedRequest extends infer One
  ? One extends NamedRequest
    ? Kind extends keyof One
      ? One
      : never
    : never
  : never;
interface Requests {
  readonly requests: readonly NamedRequest[];
}
const adding = (
  given: Of<"createItem">["createItem"]["item"],
  index = 0
): Requests => ({
  requests: [{ createItem: { item: given, location: { index } } }],
});
type Question = NonNullable<
  Of<"createItem">["createItem"]["item"]["questionItem"]
>["question"];
const text = { textQuestion: {} };
const asks = (question: Question) => adding({ questionItem: { question } });
type Choice = NonNullable<Question["choiceQuestion"]>;
const choice = (given: Partial<Choice>) =>
  asks({ choiceQuestion: { options: [], type: "RADIO", ...given } });
const option = (given: Choice["options"][number]) =>
  choice({ options: [given] });
const graded = (given: Partial<NonNullable<Question["grading"]>>) =>
  asks({ ...text, grading: { pointValue: 1, ...given } });

const sourceUri = "https://example.com/a.png";
const youtubeUri = "https://youtu.be/a1";
const IMAGES = [
  { sourceUri },
  { sourceUri: `${sourceUri}?b` },
  { altText: "A cat", sourceUri },
  { properties: { alignment: "LEFT" }, sourceUri },
  { properties: { width: 90 }, sourceUri },
] as const;
const VIDEOS = [
  { youtubeUri },
  { youtubeUri: "https://youtu.be/b2" },
  { properties: { alignment: "RIGHT" }, youtubeUri },
  { properties: { width: 90 }, youtubeUri },
] as const;
const FEEDBACK = [
  { text: "Fine" },
  { text: "Well" },
  { material: [{ link: { uri: "https://example.com" } }], text: "Well" },
  {
    material: [{ link: { displayText: "More", uri: "https://example.com" } }],
    text: "Well",
  },
  { material: [{ video: { youtubeUri } }], text: "Well" },
  { material: [{ video: { displayText: "More", youtubeUri } }], text: "Well" },
] as const;
const GRADINGS = [
  { pointValue: 2 },
  { correctAnswers: { answers: [] } },
  { correctAnswers: { answers: [{ value: "Yes" }] } },
  ...FEEDBACK.flatMap((feedback) => [
    { generalFeedback: feedback },
    { whenRight: feedback },
    { whenWrong: feedback },
  ]),
];
const OPTIONS = [
  { value: "Yes" },
  { isOther: true },
  { goToAction: "NEXT_SECTION" },
  { goToAction: "RESTART_FORM" },
  { goToAction: "SUBMIT_FORM" },
  ...IMAGES.map((image) => ({ image })),
] as const;
const CHOICES = [
  {},
  { type: "CHECKBOX" },
  { type: "DROP_DOWN" },
  { shuffle: true },
  { shuffle: false },
  ...OPTIONS.map((each) => ({ options: [each] })),
] as const;
const ASKED: readonly Question[] = [
  text,
  { textQuestion: { paragraph: true } },
  { dateQuestion: {} },
  { dateQuestion: { includeTime: true } },
  { dateQuestion: { includeYear: true } },
  { ratingQuestion: { iconType: "STAR", ratingScaleLevel: 5 } },
  { ratingQuestion: { iconType: "HEART", ratingScaleLevel: 5 } },
  { ratingQuestion: { iconType: "STAR", ratingScaleLevel: 6 } },
  { scaleQuestion: { high: 5, low: 1 } },
  { scaleQuestion: { high: 6, low: 1 } },
  { scaleQuestion: { high: 5, low: 0 } },
  { scaleQuestion: { high: 5, highLabel: "Good", low: 1 } },
  { scaleQuestion: { high: 5, low: 1, lowLabel: "Bad" } },
  { timeQuestion: {} },
  { timeQuestion: { duration: true } },
  { ...text, required: true },
  { ...text, required: false },
  ...CHOICES.map((given) => ({
    choiceQuestion: { options: [], type: "RADIO" as const, ...given },
  })),
];

const grid = (
  given: Partial<
    NonNullable<Of<"createItem">["createItem"]["item"]["questionGroupItem"]>
  >
) =>
  adding({
    questionGroupItem: {
      grid: { columns: { options: [], type: "RADIO" } },
      questions: [{ rowQuestion: { title: "Food" } }],
      ...given,
    },
  });
type Named = Of<"updateItem">;
const updating = (
  given: Of<"updateItem">["updateItem"]["item"],
  updateMask: string,
  item_title_now: string | null = "Food?",
  index = 0,
  asks_now: Named["asks_now"] = "short_answer",
  item_kind_now: Named["item_kind_now"] = "question",
  gone: Named["gone"] = updateMask === "videoItem.video" ? {} : undefined
): Requests => ({
  requests: [
    {
      asks_now,
      ...(gone && { gone }),
      item_id: "a1",
      item_kind_now,
      item_title_now,
      updateItem: { item: given, location: { index }, updateMask },
    },
  ],
});
const QUESTION = "questionItem.question.";
const OF_CHOICES: ReadonlySet<string> = new Set([
  "checkboxes",
  "dropdown",
  "multiple_choice",
]);
const OTHER_KINDS = [...KINDS.filter((kind) => kind !== "short_answer"), null];
const isWhole = (question: Question) =>
  ["choiceQuestion", "dateQuestion", "grading", "scaleQuestion"].some(
    (field) => field in question
  );
const updatingQuestion = (question: Question, gone: Named["gone"] = {}) =>
  updating(
    { questionItem: { question } },
    Object.keys(question)
      .map((field) => `${QUESTION}${field}`)
      .join(","),
    "Food?",
    0,
    // What it asks for already, so that only the samples made for it change its kind.
    kindAsked(question) ?? "short_answer",
    "question",
    isWhole(question) ? gone : undefined
  );
const GONE: readonly NonNullable<Named["gone"]>[] = [
  { choices: ["No"] },
  { choices: ["Maybe"] },
  { choices: ["No", "Maybe"] },
  { choices: [""] },
  { leads: ["Yes"] },
  { leads: ["No"] },
  { links: ["https://example.com"] },
  { links: ["https://example.com/a"] },
  { right_answers: ["No"] },
  { right_answers: ["Maybe"] },
  ...PARTS.map((part) => ({ parts: [part] })),
];
const moving = (
  from: number,
  to: number,
  title: string | null,
  item_kind_now: Named["item_kind_now"] = "question"
) => ({
  requests: [
    {
      item_id: "a1",
      item_kind_now,
      item_title_now: title,
      moveItem: {
        newLocation: { index: to },
        originalLocation: { index: from },
      },
    },
  ],
});
const info = (
  given: Of<"updateFormInfo">["updateFormInfo"]["info"],
  updateMask: string
) => ({ requests: [{ updateFormInfo: { info: given, updateMask } }] });
const settings = (
  given: Of<"updateSettings">["updateSettings"]["settings"],
  updateMask: string
) => ({ requests: [{ updateSettings: { settings: given, updateMask } }] });
const COLLECTION = "emailCollectionType";
const row = { rowQuestion: { title: "Food" } };

const CHANGES: readonly Partial<typeof contracts.batchUpdateAny.input.Type>[] =
  [
    account,
    id,
    { published_now: false },
    { title_now: "Trip" },
    adding({ textItem: {} }),
    adding({ textItem: {} }, 1),
    adding({ textItem: {}, title: "Hi" }),
    adding({ pageBreakItem: {} }),
    adding({ description: "All of it", textItem: {} }),
    adding({ itemId: "a9", textItem: {} }),
    ...IMAGES.map((image) => adding({ imageItem: { image } })),
    ...IMAGES.map((image) =>
      adding({ questionItem: { image, question: text } })
    ),
    ...VIDEOS.map((video) => adding({ videoItem: { video } })),
    adding({ videoItem: { caption: "Us", video: { youtubeUri } } }),
    ...ASKED.map(asks),
    ...GRADINGS.map(graded),
    grid({}),
    ...IMAGES.map((image) => grid({ image })),
    ...CHOICES.slice(1).map((given) =>
      grid({ grid: { columns: { options: [], type: "RADIO", ...given } } })
    ),
    grid({
      grid: {
        columns: { options: [], type: "RADIO" },
        shuffleQuestions: true,
      },
    }),
    grid({ questions: [{ rowQuestion: { title: "Drinks" } }] }),
    grid({ questions: [{ ...row, required: true }] }),
    ...GRADINGS.map((each) =>
      grid({ questions: [{ ...row, grading: { pointValue: 1, ...each } }] })
    ),
    moving(0, 1, "Food?"),
    moving(0, 2, "Food?"),
    moving(1, 2, "Food?"),
    moving(0, 1, null),
    moving(0, 1, "Food?", "text"),
    moving(0, 1, "Food?", "page_break"),
    updating({ title: "Drinks?" }, "title"),
    updating({ title: "Drinks?" }, "title", null),
    updating({ title: "Drinks?" }, "title", "Food?", 1),
    ...OTHER_KINDS.map((kind) =>
      updating({ title: "Drinks?" }, "title", "Food?", 0, kind)
    ),
    updating({ title: "Drinks?" }, "title", "Food?", 0, null, "image"),
    ...OTHER_KINDS.map((kind) =>
      updating(
        { questionItem: { question: { textQuestion: {} } } },
        `${QUESTION}textQuestion`,
        "Drinks?",
        0,
        kind,
        "question",
        kind !== null && OF_CHOICES.has(kind) ? {} : undefined
      )
    ),
    ...[
      { new: [], reordered: false },
      { new: [], reordered: true },
      { new: [1], reordered: false },
      { new: [2], reordered: false },
      { new: [1, 2], reordered: false },
    ].map((long_list) => ({
      requests: updatingQuestion({
        choiceQuestion: {
          options: Array.from({ length: 60 }, (_, at) => ({ value: `${at}` })),
          type: "RADIO",
        },
      }).requests.map((request) => ({ long_list, ...request })),
    })),
    updating({ title: "Drinks?" }, "title", "Food?", 0, null, "page_break"),
    updating({ description: "Drinks?" }, "description"),
    updating({}, "title"),
    updating({}, "description"),
    updating(
      {},
      `${QUESTION}grading`,
      "Food?",
      0,
      "short_answer",
      "question",
      {}
    ),
    updating({}, "videoItem.caption"),
    updating({ videoItem: { caption: "Us" } }, "videoItem.caption"),
    ...VIDEOS.map((video) =>
      updating({ videoItem: { video } }, "videoItem.video")
    ),
    ...ASKED.map((question) => updatingQuestion(question)),
    ...GRADINGS.map((each) =>
      updatingQuestion({ grading: { pointValue: 1, ...each } })
    ),
    ...GONE.map((gone) =>
      updatingQuestion(
        { choiceQuestion: { options: [{ value: "Yes" }], type: "RADIO" } },
        gone
      )
    ),
    updatingQuestion(
      {
        grading: {
          correctAnswers: { answers: [{ value: "Yes" }] },
          pointValue: 1,
        },
      },
      { right_answers: ["No"] }
    ),
    // Of a question of another kind, what it becomes.
    ...(
      [
        { textQuestion: {} },
        { textQuestion: { paragraph: true } },
        { timeQuestion: {} },
        { timeQuestion: { duration: true } },
        { choiceQuestion: { options: [], type: "RADIO" } },
        { choiceQuestion: { options: [], type: "CHECKBOX" } },
      ] satisfies readonly Question[]
    ).map((question) => ({
      ...updating(
        { questionItem: { question } },
        Object.keys(question)
          .map((field) => `${QUESTION}${field}`)
          .join(","),
        "Food?",
        0,
        "rating",
        "question",
        isWhole(question) ? {} : undefined
      ),
    })),
    info({ title: "Trip" }, "title"),
    info({ description: "Trip" }, "description"),
    info({}, "title"),
    info({}, "description"),
    settings({ quizSettings: { isQuiz: true } }, "quizSettings.isQuiz"),
    settings({ quizSettings: { isQuiz: false } }, "quizSettings.isQuiz"),
    settings({ emailCollectionType: "VERIFIED" }, COLLECTION),
    settings({ emailCollectionType: "RESPONDER_INPUT" }, COLLECTION),
    settings({ emailCollectionType: "DO_NOT_COLLECT" }, COLLECTION),
    ...[
      { id: "s1", title: "About you" },
      { id: "s1", title: "About us" },
      { id: "s1", title: null },
      { id: "s2", title: null },
    ].map((section) => ({
      ...option({ goToSectionId: section.id }),
      sections_now: [section],
    })),
    ...[
      grid({
        grid: {
          columns: { options: [{ goToSectionId: "s1" }], type: "RADIO" },
        },
      }),
      updatingQuestion({
        choiceQuestion: { options: [{ goToSectionId: "s1" }], type: "RADIO" },
      }),
    ].map((leading) => ({
      ...leading,
      sections_now: [{ id: "s1", title: "About you" }],
    })),
    { requests: [...moving(0, 1, "Food?").requests, ...option({}).requests] },
  ];
const CREATED = "requests[].createItem";
const UPDATED = "requests[].updateItem";
const REST = ["moveItem", "updateFormInfo", "updateSettings"].map(
  (kind) => `requests[].${kind}`
);
const CALLS_OWN = [
  "account",
  "id",
  "published_now",
  "title_now",
  "sections_now",
];
const leadsTo = (asked: string) => `${asked}.options[].goToSectionId`;
/** What only an update of an item says. */
const OF_UPDATES = ["requests[].gone", "requests[].long_list"];
const ASKS_NOW = ["asks_now", "item_kind_now", "item_title_now"].map(
  (name) => `requests[].${name}`
);
/** The kind of a change's first request; none for a change of the call itself. */
const kindOf = ({ requests: [first] = [] }: (typeof CHANGES)[number]) =>
  first === undefined ? "none" : (Object.keys(first).at(-1) ?? "none");
// One kind of request at a time, the others held by their own test: there are too many for one.
for (const [kinds, held] of [
  [
    ["createItem"],
    [
      UPDATED,
      ...REST,
      ...CALLS_OWN,
      ...ASKS_NOW,
      ...OF_UPDATES,
      // A section comes by its title, which sections_now gives.
      leadsTo(`${CREATED}.item.questionGroupItem.grid.columns`),
      leadsTo(`${CREATED}.item.questionItem.question.choiceQuestion`),
    ],
  ],
  [
    ["updateItem"],
    [
      CREATED,
      ...REST,
      ...CALLS_OWN,
      leadsTo(`${UPDATED}.item.questionItem.question.choiceQuestion`),
    ],
  ],
  [
    ["moveItem", "updateFormInfo", "updateSettings", "none"],
    // The mask names what the settings give.
    [
      CREATED,
      UPDATED,
      ...OF_UPDATES,
      "sections_now",
      "requests[].asks_now",
      "requests[].updateSettings.updateMask",
    ],
  ],
] as const) {
  fields(
    contracts.batchUpdateAny,
    contracts.describeBatchUpdateAny,
    {
      id: "f1",
      published_now: true,
      title_now: "Party",
      ...adding({ textItem: {}, title: "Hello" }),
    },
    { title_now: LONG },
    CHANGES.filter((change) => kinds.some((kind) => kind === kindOf(change))),
    ["requests[].item_id", ...held]
  );
}

test("a section is named by its title, one the call adds too, and none it does not lead to", async () => {
  const base = { id: "f1", published_now: true, title_now: "Party" };
  const added = {
    ...base,
    requests: [
      ...adding({ itemId: "s9", pageBreakItem: {}, title: "More" }).requests,
      ...option({ goToSectionId: "s9", value: "Yes" }).requests,
    ],
  };
  assert.match(
    await lineOf(contracts.describeBatchUpdateAny, added),
    /"Yes" \(to the section "More"\)/u
  );
  const isTaken = Schema.is(contracts.batchUpdateAny.input);
  const leading = { ...base, ...option({ goToSectionId: "s1" }) };
  const s1 = { id: "s1", title: "About you" };
  assert.ok(isTaken({ ...leading, sections_now: [s1] }));
  assert.ok(!isTaken(leading));
  assert.ok(!isTaken({ ...leading, sections_now: [s1, s1] }));
  assert.ok(!isTaken({ ...leading, sections_now: [s1, { ...s1, id: "s2" }] }));
  assert.ok(!isTaken({ ...added, sections_now: [s1] }));
});

test("a call too long for its line is refused", () => {
  const input = {
    id: "f1",
    published_now: true,
    requests: Array.from(
      { length: 12 },
      (_, at) => adding({ textItem: {}, title: `Section ${at}` }).requests
    ).flat(),
    title_now: "Party",
  };
  assert.throws(() =>
    Schema.decodeUnknownSync(contracts.batchUpdateAny.input)(input)
  );
});

const NOBODY = { anyone: false, domains: [], named: 0 };
const three = {
  anyone: false,
  domains: ["montgomery.example.com", "example.org", "feedback.example.com"],
  named: 3,
};

test("a form nobody was given access to is not said to be taken from its editors", async () => {
  const line = await lineOf(contracts.describePublish, {
    id: "f1",
    may_answer_now: NOBODY,
    published: false,
    title_now: "Party",
  });
  assert.equal(
    line,
    'Unpublish the Google Form "Party" ("…f1"): nobody but its editors could answer it, and now nobody can. As default account'
  );
});

test("two domains and people fit closed or unpublished too, and too many say how to go on", async () => {
  const calling = {
    account: "consulting",
    id: "1FAIpQL_guests",
    title_now: "Guest feedback, summer season 2026",
  };
  const may_answer_now = { ...three, domains: three.domains.slice(0, 2) };
  const lines = await linesOf(contracts.describePublish, [
    {
      ...calling,
      accepting_responses: false,
      may_answer_now,
      published: true,
    },
    { ...calling, may_answer_now, published: false },
  ]);
  assert.equal(lines.length, 2);
  assert.match(lines[1] ?? "", /shared with can no longer answer it/u);
  assert.throws(
    () =>
      Schema.decodeUnknownSync(contracts.setPublishSettings.input)({
        ...calling,
        may_answer_now: three,
        published: true,
      }),
    /publish it while it is shared with fewer domains/u
  );
});

test("only a question loses answers when an item is deleted", async () => {
  const kinds = [
    "question",
    "question_group",
    "image",
    "text",
    "video",
  ] as const;
  const lines = await linesOf(
    contracts.describeDeleteItem,
    kinds.map((item_kind) => ({ ...item, item_kind }))
  );
  assert.deepEqual(
    lines.map((line) => line.includes("answers to it")),
    [true, true, false, false, false]
  );
});

test("the lines say what Google's pages say follows", async () => {
  const form = { account: "consulting", id: "1FAIpQL_guests" };
  const feedback = "Guest feedback, summer season 2026";
  const publishing = { ...form, published: true, title_now: feedback };
  const [open = "", closed = ""] = await linesOf(contracts.describePublish, [
    {
      ...publishing,
      may_answer_now: {
        anyone: false,
        domains: ["montgomery.example.com", "example.org"],
        named: 3,
      },
    },
    { ...publishing, accepting_responses: false, may_answer_now: ANYONE_NOW },
  ]);
  assert.match(open, /they see all answers if its results summary is on/u);
  assert.match(
    closed,
    /no(?:t| answers).*they may see (?:all|everybody's) answers/u
  );

  const binned = { ...form, name_now: feedback };
  const [published = "", draft = ""] = await linesOf(
    contracts.describeTrashAny,
    [
      { ...binned, published_now: true },
      { ...binned, published_now: false },
    ]
  );
  assert.match(
    published,
    /until then others can maybe still open and answer it/u
  );
  assert.match(draft, /until then others can still open it/u);

  const changing = { ...form, published_now: true, title_now: feedback };
  const [quiz = "", noQuiz = "", signedIn = "", asked = "", untitled = ""] =
    await linesOf(contracts.describeBatchUpdateAny, [
      {
        ...changing,
        ...settings({ quizSettings: { isQuiz: true } }, "quizSettings.isQuiz"),
      },
      {
        ...changing,
        ...settings({ quizSettings: { isQuiz: false } }, "quizSettings.isQuiz"),
      },
      {
        ...changing,
        ...settings({ emailCollectionType: "VERIFIED" }, COLLECTION),
      },
      {
        ...changing,
        ...settings({ emailCollectionType: "RESPONDER_INPUT" }, COLLECTION),
      },
      { ...changing, ...info({}, "title,description") },
    ]);
  assert.match(quiz, /people see their grade at once/u);
  assert.match(noQuiz, /deleted for good, grades by hand leave the form\./u);
  assert.match(signedIn, /has to be signed in and agree/u);
  assert.match(asked, /nobody can answer without giving an email address/u);
  assert.match(
    untitled,
    /no title: people may see its name in Drive; no description \(may lose its formatting and links\)\./u
  );
});

test("the lines say what a person would ask", async () => {
  assert.equal(
    await lineOf(contracts.describePublish, {
      account: "work",
      id: "f1",
      may_answer_now: ANYONE_NOW,
      published: true,
      title_now: "Summer party",
    }),
    'Publish the Google Form "Summer party" ("…f1") and take answers: ANYONE with its link can open and answer it; if its results summary is on, they see everybody\'s answers. As account "work"'
  );
  assert.equal(
    await lineOf(contracts.describeDeleteItem, item),
    'Delete the question no. 2 "Food?" from the Google Form "Party" ("…f1") (published: whoever answers it sees this) for good, with all that is set on it; answers to it may no longer show. As default account'
  );
  assert.equal(
    await lineOf(contracts.describeBatchUpdateAny, {
      id: "f1",
      published_now: true,
      title_now: "Party",
      ...choice({ options: [{ value: "Yes" }, { value: "No" }] }),
    }),
    'Change the Google Form "Party" ("…f1") (published: whoever answers it sees this): add as no. 1: untitled, one of "Yes" / "No". As default account'
  );
});
