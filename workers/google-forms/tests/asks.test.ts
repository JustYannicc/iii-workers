// What runs and what asks: on a draft a change runs and hands back what it replaced; anything that
// people who answer the form see, or that is lost for good, waits for the person, and is held to
// what they read.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { CallFailed } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import type { Request } from "../src/contracts.ts";
import {
  AsksFirst,
  batchUpdate,
  batchUpdateAny,
  CannotChange,
  createForm,
  createQuestion,
  createWatch,
  deleteItem,
  getForm,
  moveItem,
  NeedsPersonApproval,
  NotWhatWasApproved,
  setPublishSettings,
  setSettings,
  trashForm,
  trashAny,
  updateForm,
} from "../src/contracts.ts";
import { binChecks } from "../src/files.ts";
import {
  allowed,
  ANYONE,
  ANYONE_NOW,
  denied,
  permission,
  runs,
  untyped,
} from "./approvals.ts";
import type { There } from "./approvals.ts";

const asJson = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Json)
);
const IMAGE = "https://example.com/a.png?q=words";
const move: Request = {
  moveItem: { newLocation: { index: 0 }, originalLocation: { index: 1 } },
};
const quizOff: Request = {
  updateSettings: {
    settings: { quizSettings: { isQuiz: false } },
    updateMask: "quizSettings.isQuiz",
  },
};

for (const id of ["a1-party", "a1-legacy"]) {
  test(`${id}, published for all Google says, is left to the function that asks`, async () => {
    const on = { account: "a1", id };
    const all = await Promise.all([
      runs(updateForm, { ...on, title: "Autumn party" }),
      runs(setSettings, { ...on, email_collection: "verified" }),
      runs(batchUpdate, { ...on, requests: [move] }),
      runs(createQuestion, { ...on, title: "Why?", type: "paragraph" }),
      runs(moveItem, { ...on, index: 0, item_id: "3c4d5e6f" }),
    ]);
    for (const { changes, failure } of all) {
      assert.ok(failure instanceof AsksFirst);
      assert.equal(failure.reason, "published");
      assert.equal(failure.function_id, batchUpdateAny.id);
      assert.deepEqual(changes, []);
    }
  });
}

test("a form Google gives no revision of is not changed, since nothing could be held to it", async () => {
  const { changes, failure } = await runs(
    updateForm,
    { account: "work", id: "f1", title: "Party" },
    {
      answer: () => ({
        body: { formId: "f1", info: {}, publishSettings: {} },
        status: 200,
      }),
    }
  );
  assert.equal(failure?._tag, "UnexpectedAnswer");
  assert.deepEqual(changes, []);
});

type Item = Extract<
  Request,
  { readonly createItem: object }
>["createItem"]["item"];
const adding = (item: Item): Request => ({
  createItem: { item, location: { index: 0 } },
});
const image = { sourceUri: IMAGE };
const columns = { options: [{ value: "Yes" }], type: "RADIO" } as const;
const choosing = { questionItem: { question: { choiceQuestion: columns } } };
const withImage = { ...columns, options: [{ image, value: "Yes" }] } as const;

for (const [what, request, reason, function_id] of [
  [
    "an image",
    adding({ imageItem: { image } }),
    "image_address",
    batchUpdateAny.id,
  ],
  [
    "a choice with an image",
    adding({ questionItem: { question: { choiceQuestion: withImage } } }),
    "image_address",
    batchUpdateAny.id,
  ],
  [
    "a question with an image",
    adding({ questionItem: { ...choosing.questionItem, image } }),
    "image_address",
    batchUpdateAny.id,
  ],
  [
    "a grid with an image",
    adding({
      questionGroupItem: {
        grid: { columns },
        image,
        questions: [{ rowQuestion: { title: "Food" } }],
      },
    }),
    "image_address",
    batchUpdateAny.id,
  ],
  [
    "an image in a choice that is there",
    {
      updateItem: {
        item: { questionItem: { question: { choiceQuestion: withImage } } },
        location: { index: 0 },
        updateMask: "questionItem.question.choiceQuestion",
      },
    },
    "image_address",
    batchUpdateAny.id,
  ],
  ["turning a quiz off", quizOff, "quiz_off", batchUpdateAny.id],
  [
    "a deletion",
    { deleteItem: { location: { index: 0 } } },
    "deletes_item",
    deleteItem.id,
  ],
] as const) {
  test(`${what} asks on a draft too, and nothing of the batch is applied`, async () => {
    const { changes, failure } = await runs(batchUpdate, {
      account: "a2",
      id: "a2-draft",
      requests: [move, request],
    });
    assert.ok(failure instanceof AsksFirst);
    assert.deepEqual(
      [failure.reason, failure.function_id],
      [reason, function_id]
    );
    assert.deepEqual(changes, []);
  });
}

test("turning a quiz off by itself asks before anything is read", async () => {
  const { failure, reached } = await runs(setSettings, {
    account: "a2",
    id: "a2-draft",
    is_quiz: false,
  });
  assert.ok(failure instanceof AsksFirst);
  assert.equal(failure.reason, "quiz_off");
  assert.equal(reached, 0);
});

test("a form is made as a draft only", async () => {
  const { failure, reached } = await runs(createForm, {
    published: true,
    title: "Party",
  });
  assert.ok(failure instanceof AsksFirst);
  assert.equal(failure.function_id, setPublishSettings.id);
  assert.equal(reached, 0);
});

const party = {
  account: "a3",
  id: "a3-party",
  published_now: true,
  title_now: "Summer party",
};
const ABOUT_YOU = {
  item_id: "2b3c4d5e",
  item_kind_now: "page_break",
  item_title_now: "About you",
} as const;
const change = {
  ...party,
  requests: [{ ...ABOUT_YOU, ...move }],
};
const deleting = {
  ...party,
  index_now: 1,
  item_id: "2b3c4d5e",
  item_kind: "page_break",
  item_title_now: "About you",
} as const;
const publishing = {
  account: "a3",
  id: "a3-draft",
  may_answer_now: ANYONE_NOW,
  published: true,
  title_now: "Draft survey",
};
const binning = {
  account: "a3",
  id: "a3-party",
  name_now: "Summer party",
  published_now: true,
};

interface Failed extends Error {
  readonly _tag: string;
}

/** A test that a call the person did not allow reaches nothing. */
const waits = <I, O, E extends Failed>(
  contract: FunctionSpec<I, O, E>,
  input: I
) => {
  test(`${contract.id} reaches nothing without the person's yes`, async () => {
    const no = await denied(contract, input);
    const unasked = await runs(contract, input);
    for (const { failure, reached } of [no, unasked]) {
      assert.ok(failure instanceof NeedsPersonApproval);
      assert.equal(reached, 0);
    }
  });
};
waits(batchUpdateAny, change);
waits(deleteItem, deleting);
waits(setPublishSettings, publishing);
waits(trashAny, binning);

test("an approved change of a published form goes to Google without the titles read", async () => {
  const { changes, success } = await allowed(batchUpdateAny, change);
  assert.deepEqual(
    changes.map(({ body }) => body),
    [
      {
        requests: [move],
        writeControl: { requiredRevisionId: "00000001" },
      },
    ]
  );
  assert.deepEqual(success?.before, [{ index: 1, item_id: "2b3c4d5e" }]);
  const { success: form } = await runs(getForm, party);
  assert.equal(form?.items[0]?.title, "About you");
});

/** A test that an approved call changes nothing when Google has it otherwise. */
const held = <I extends object, O, E extends Failed>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  otherwise: Partial<I>,
  reason: NotWhatWasApproved["reason"],
  there: There = {},
  what = JSON.stringify(otherwise)
) => {
  test(`${contract.id} is held to ${what}: ${reason}`, async () => {
    const { changes, drove, failure } = await allowed(
      contract,
      { ...input, ...otherwise },
      there
    );
    assert.ok(failure instanceof NotWhatWasApproved);
    assert.equal(failure.reason, reason);
    assert.deepEqual([...changes, ...drove], []);
  });
};
const a4 = { account: "a4", id: "a4-party" };
const changing = { ...change, ...a4 };
held(batchUpdateAny, changing, { title_now: "x" }, "other_title");
held(batchUpdateAny, changing, { published_now: false }, "published_or_not");
for (const other of [
  { item_title_now: null },
  { item_id: "3c4d5e6f" },
  { item_kind_now: "text" as const },
]) {
  held(
    batchUpdateAny,
    changing,
    { requests: [{ ...ABOUT_YOU, ...other, ...move }] },
    "other_item"
  );
}
const branching = (title: string | null, id = "2b3c4d5e") => ({
  requests: [
    {
      createItem: {
        item: {
          questionItem: {
            question: {
              choiceQuestion: {
                options: [{ goToSectionId: id, value: "Yes" }],
                type: "RADIO" as const,
              },
            },
          },
        },
        location: { index: 0 },
      },
    },
  ],
  sections_now: [{ id, title }],
});
held(batchUpdateAny, changing, branching("Elsewhere"), "other_item");
held(batchUpdateAny, changing, branching("About you", "gone"), "other_item");
held(
  batchUpdateAny,
  changing,
  branching("How many people?", "3c4d5e6f"),
  "other_item"
);
const dropping = { ...deleting, ...a4 };
held(deleteItem, dropping, { title_now: "x" }, "other_title");
held(deleteItem, dropping, { published_now: false }, "published_or_not");
held(deleteItem, dropping, { index_now: 0 }, "other_item");
held(deleteItem, dropping, { item_kind: "question" }, "other_item");
held(deleteItem, dropping, { item_title_now: "x" }, "other_item");
held(trashAny, binning, { name_now: "x" }, "other_name");
held(trashAny, binning, { published_now: null }, "published_or_not");
held(setPublishSettings, publishing, { title_now: "x" }, "other_title", {
  permissions: ANYONE,
});
const anyone = permission("anyone");
for (const [who, there] of [
  ["Drive does not answer", {}],
  ["nobody", { permissions: [[]] }],
  ["a person", { permissions: [[permission("user")]] }],
  ["a person too", { permissions: [[anyone, permission("user")]] }],
  [
    "a domain too, on the next page",
    {
      permissions: [[anyone], [permission("domain", { domain: "x.example" })]],
    },
  ],
  ["a kind nobody knows", { permissions: [[anyone, permission("somebody")]] }],
  [
    "no end of pages",
    { permissions: Array.from({ length: 30 }, () => [anyone]) },
  ],
] as const) {
  held(
    setPublishSettings,
    publishing,
    {},
    "other_responders",
    there,
    `who can answer (${who})`
  );
}

test("who can answer is read from every page, and editors are not among them", async () => {
  const { changes } = await allowed(
    setPublishSettings,
    {
      ...publishing,
      account: "a5",
      id: "a5-draft",
      may_answer_now: {
        anyone: false,
        domains: ["b.example", "a.example"],
        named: 2,
      },
    },
    {
      permissions: [
        [
          permission("user"),
          permission("user", {
            email: "ada@example.com",
            role: "writer",
            view: null,
          }),
        ],
        [permission("domain", { domain: "a.example" })],
        [permission("group"), permission("domain", { domain: "b.example" })],
      ],
    }
  );
  assert.equal(changes.length, 1);
  const unread = await allowed(setPublishSettings, {
    ...publishing,
    account: "a5",
    id: "a5-draft",
    may_answer_now: null,
  });
  assert.equal(unread.changes.length, 1);
});

/** A permission of the file itself, not of its published view. */
const shared = (type: string, given: Parameters<typeof permission>[1]) =>
  permission(type, { view: null, ...given });
/** Publishing the form of an account, shared so, with who may answer it said so. */
const publishingTo = async (
  may_answer_now: { anyone: boolean; domains: string[]; named: number },
  ...permissions: ReturnType<typeof permission>[]
) =>
  await allowed(
    setPublishSettings,
    { ...publishing, account: "a5", id: "a5-draft", may_answer_now },
    { permissions: [permissions] }
  );

test("whom the form is shared with in the ordinary way can answer it too, each counted once", async () => {
  const owner = shared("user", { email: "ada@example.com", role: "owner" });
  const some = await publishingTo(
    { anyone: false, domains: ["example.com"], named: 3 },
    owner,
    shared("domain", { domain: "example.com" }),
    permission("domain", { domain: "example.com" }),
    shared("user", { email: "bo@example.com", role: "commenter" }),
    permission("user", { email: "bo@example.com" }),
    shared("user", { email: "cy@example.com", role: "reader" }),
    shared("group", { email: "team@example.com", role: "reader" }),
    shared("group", { email: "editors@example.com", role: "writer" })
  );
  assert.equal(some.failure, undefined, some.failure?.message);
  const link = await publishingTo(
    { anyone: true, domains: [], named: 0 },
    owner,
    shared("anyone", {})
  );
  assert.equal(link.failure, undefined, link.failure?.message);
  const nobody = await publishingTo(
    { anyone: false, domains: [], named: 0 },
    owner,
    shared("domain", { domain: "example.com" })
  );
  assert.ok(nobody.failure instanceof NotWhatWasApproved);
  assert.equal(nobody.failure.reason, "other_responders");
});

type Has = Readonly<Record<string, Schema.Json>>;
/** A draft with one item as Google has it. */
const having = (item: Has): There => ({
  answer: () => ({
    body: {
      formId: "f1",
      info: {},
      items: [{ itemId: "a1", ...item }],
      publishSettings: {},
      revisionId: "r1",
    },
    status: 200,
  }),
});
const choice = (index: number): Request => ({
  updateItem: {
    item: choosing,
    location: { index },
    updateMask: "questionItem.question.choiceQuestion",
  },
});
const caption: Request = {
  updateItem: {
    item: {},
    location: { index: 0 },
    updateMask: "videoItem.caption",
  },
};

for (const [what, item, request, reason] of [
  ["finds no item", { textItem: {} }, choice(1), "no_item"],
  ["makes a text a question", { textItem: {} }, choice(0), "other_kind"],
  ["makes a text a video", { textItem: {} }, caption, "other_kind"],
  [
    "replaces a question that takes files",
    {
      questionItem: {
        question: { fileUploadQuestion: { folderId: "d1" } },
      },
    },
    choice(0),
    "file_upload",
  ],
  [
    "replaces choices with images",
    {
      questionItem: {
        question: {
          choiceQuestion: { options: [{ image: { contentUri: "x" } }] },
        },
      },
    },
    choice(0),
    "option_images",
  ],
] as const) {
  test(`a request that ${what} is refused by its number, and nothing changes`, async () => {
    const { changes, failure } = await runs(
      batchUpdate,
      {
        account: "work",
        id: "f1",
        requests: [
          { updateFormInfo: { info: {}, updateMask: "title" } },
          request,
        ],
      },
      having(item)
    );
    assert.ok(failure instanceof CannotChange);
    assert.deepEqual([failure.reason, failure.request], [reason, 1]);
    assert.deepEqual(changes, []);
  });
}

/** An unknown field may itself be private. */
const refusesField = <I, O, E extends Failed>(
  contract: FunctionSpec<I, O, E>,
  input: Has,
  field: string
) => {
  test(`${contract.id} refuses ${field}, which it does not take, and changes nothing`, async () => {
    const { changes, failure } = await runs(untyped(contract), input);
    assert.ok(failure instanceof CallFailed);
    assert.equal(failure.code, "invalid_input");
    assert.match(failure.message, /it takes no field .*…$/u);
    assert.ok(!failure.message.includes(field));
    assert.deepEqual(changes, []);
  });
};
const a6 = { account: "a6", id: "a6-draft" };
test("a refused batch hides an extra field and the form's title but can name a dotted mask", async () => {
  const { failure, changes } = await runs(untyped(batchUpdate), {
    ...a6,
    requests: [
      {
        updateFormInfo: {
          info: { title: "private form title" },
          updateMask: "title",
        },
        privateColumn: true,
      },
    ],
  });
  assert.ok(failure instanceof CallFailed);
  assert.match(failure.message, /it takes no field requests\[0\]\.…/u);
  assert.doesNotMatch(failure.message, /privateColumn|private form title/u);
  assert.deepEqual(changes, []);
  const missing = await runs(untyped(batchUpdate), {
    ...a6,
    requests: [
      { updateSettings: { settings: {}, updateMask: "quizSettings.isQuiz" } },
    ],
  });
  assert.ok(missing.failure instanceof CallFailed);
  assert.match(
    missing.failure.message,
    /updateMask names quizSettings\.isQuiz, which is not given/u
  );
  assert.deepEqual(missing.changes, []);
});

refusesField(updateForm, { ...a6, published: true, title: "x" }, "published");
refusesField(
  batchUpdate,
  { ...a6, requests: [{ ...asJson(move), writeControl: {} }] },
  "requests[0].writeControl"
);
refusesField(
  createWatch,
  {
    account: "a6",
    event_type: "schema",
    form_id: "a6-draft",
    target: "x",
    topic: "projects/p/topics/t",
  },
  "target"
);

const at = { index: 0 };
for (const [what, request] of [
  [
    "a value its mask leaves out",
    { updateFormInfo: { info: { title: "x" }, updateMask: "description" } },
  ],
  [
    "a mask that names what is not given",
    {
      updateItem: {
        item: {},
        location: at,
        updateMask: "questionItem.question.required",
      },
    },
  ],
  [
    "a mask of everything",
    { updateItem: { item: { title: "x" }, location: at, updateMask: "*" } },
  ],
  [
    "a setting that is not given",
    { updateSettings: { settings: {}, updateMask: "emailCollectionType" } },
  ],
  [
    "an item of no kind",
    { createItem: { item: { title: "x" }, location: at } },
  ],
] as const) {
  test(`${what} is refused before anything is read`, async () => {
    const { failure, reached } = await runs(untyped(batchUpdate), {
      account: "a7",
      id: "a7-draft",
      requests: [request],
    });
    assert.equal(failure?._tag, "CallFailed");
    assert.equal(reached, 0);
  });
}

test("on Google's tools, creating, binning and publishing stop before Forms or Drive is asked", async () => {
  const tools = { tools: true };
  const create = await runs(createForm, { title: "Survey" }, tools);
  const trash = await runs(trashForm, { account: "a3", id: "a3-draft" }, tools);
  const publish = await allowed(setPublishSettings, publishing, tools);
  for (const result of [create, trash, publish]) {
    assert.equal(result.failure?._tag, "ServiceRefused");
    assert.equal(result.reached, 0);
  }
});

test("unknown ownership or sharing cannot pass a bin check", () => {
  assert.ok(binChecks({ owned_by_me: null, shared: false }).notOwn);
  assert.ok(binChecks({ owned_by_me: true, shared: null }).mayTakeAway);
});
