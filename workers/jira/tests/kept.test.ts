// The text beside a picture, or beside anything else no line can show, is edited as the caller reads
// it: the document with one word changed, the call saying what stays, and both held to Jira's own.
import assert from "node:assert/strict";

import { valueAt } from "atlassian";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { BY_HAND } from "../src/by-hand.ts";
import {
  apiGetComment,
  CommentNotChanged,
  createComment,
  getIssue,
  listComments,
  listWorklogs,
  PartsNotKept,
  updateComment,
  updateIssue,
} from "../src/contracts.ts";
import { ok, worker } from "./worker.ts";

const paragraph = (value: string) => ({
  content: [{ text: value, type: "text" }],
  type: "paragraph",
});
const doc = (...content: readonly Schema.JsonObject[]) => ({
  content,
  type: "doc" as const,
  version: 1 as const,
});
type Document = ReturnType<typeof doc>;
const picture = (id: string, width = 400) => ({
  attrs: { layout: "center" },
  content: [
    { attrs: { collection: "", id, type: "file", width }, type: "media" },
  ],
  type: "mediaSingle",
});
const TASKS = {
  attrs: { localId: "t" },
  content: [
    {
      attrs: { localId: "t-1", state: "TODO" },
      content: [{ text: "Buy tiles", type: "text" }],
      type: "taskItem",
    },
  ],
  type: "taskList",
};

const THERE = doc(
  paragraph("Teh roof leaks"),
  picture("m-1"),
  paragraph("and here"),
  picture("m-2"),
  TASKS
);
const FIXED = doc(paragraph("The roof leaks"), ...THERE.content.slice(1));
const KEPT = ["2 pictures or files", "1 task list"];
const NAMES = { issue: "Fix the roof" };

/** A worker whose PROJ-1 has this description, and a change of it that says `kept` stays. */
const described = (description: Schema.JsonObject = THERE) => {
  const made = worker();
  const issue = made.jira.issues.get("PROJ-1");
  assert.ok(issue);
  issue.fields.description = description;
  const change = async (
    description_adf: Document,
    kept: readonly string[] = KEPT
  ) =>
    await made.approved(updateIssue, {
      description_adf,
      key: "PROJ-1",
      names: kept.length === 0 ? NAMES : { ...NAMES, kept },
    });
  return { ...made, change, issue };
};

/** The change was not made: the document is as it was, and the failure says what differs. */
const isRefused = async (next: Document, kept: readonly string[]) => {
  const { change, issue, sent } = described();
  const result = await change(next, kept);
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof PartsNotKept);
  assert.ok(sent.every(({ method }) => method === "GET"));
  assert.deepEqual(issue.fields.description, THERE);
  return result.failure;
};

test("a slip beside pictures is mended with the document as it was read", async () => {
  const { change, issue, run } = described();
  const read = ok(
    await run(call(getIssue, { fields: ["description"], key: "PROJ-1" }))
  );
  assert.deepEqual(read.extra.description, THERE);
  const { before } = ok(await change(FIXED));
  assert.deepEqual(issue.fields.description, FIXED);
  assert.deepEqual(before.description, THERE);
});

test("the attributes of a part may come in another order: it is the same part", async () => {
  const [first, , ...rest] = FIXED.content;
  assert.ok(first);
  const turned = {
    type: "mediaSingle",
    content: [
      {
        type: "media",
        attrs: { width: 400, type: "file", id: "m-1", collection: "" },
      },
    ],
    attrs: { layout: "center" },
  };
  ok(await described().change(doc(first, turned, ...rest)));
});

test("a picture swapped, changed, removed, doubled, added or moved past another is refused", async () => {
  const words = paragraph("The roof leaks");
  const [one, two] = [picture("m-1"), picture("m-2")];
  const three = ["3 pictures or files", "1 task list"];
  const single = ["1 picture or file", "1 task list"];
  const cases = [
    [doc(words, picture("m-9"), two, TASKS), KEPT],
    [doc(words, picture("m-1", 800), two, TASKS), KEPT],
    [doc(words, two, one, TASKS), KEPT],
    [doc(words, one, one, TASKS), KEPT],
    [doc(words, two, TASKS), single],
    [doc(words, one, one, two, TASKS), three],
    [doc(words, one, two, picture("m-9"), TASKS), three],
    // Past the tasks, and none of it left.
    [doc(words, TASKS, one, two), KEPT.toReversed()],
    [doc(words), []],
  ] as const;
  const failures = await Promise.all(
    cases.map(async ([next, kept]) => await isRefused(next, kept))
  );
  for (const [at, failure] of failures.entries()) {
    assert.equal(
      failure.message.includes("inside one of them, or their order"),
      failure.given.join(",") === KEPT.join(",")
    );
    assert.ok(failure.message.includes(`there now: ${JSON.stringify(KEPT)}`));
    assert.deepEqual(failure.there, KEPT);
    assert.deepEqual(failure.given, cases[at]?.[1]);
    assert.match(
      failure.message,
      /^Nothing was changed.*jira::issues::get.*move one past another, the person does it in Jira\.$/u
    );
  }
});

test("a picture somebody swapped between the approval and the write stops the change", async () => {
  const { change, issue, sent } = described();
  // The approved call reads the title first; by then the document is another one.
  const now = doc(...THERE.content.with(1, picture("m-9")));
  Object.defineProperty(issue.fields, "summary", {
    enumerable: true,
    get: () => {
      issue.fields.description = now;
      return "Fix the roof";
    },
  });
  const result = await change(FIXED);
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof PartsNotKept);
  assert.ok(sent.every(({ method }) => method === "GET"));
  assert.deepEqual(issue.fields.description, now);
});

test("the line says what stays, however little room it has, and a call has to say it", () => {
  const { shown } = BY_HAND["issues::update"].asked;
  const input = { description_adf: FIXED, key: "PROJ-1" };
  const said = { ...input, names: { ...NAMES, kept: KEPT } };
  assert.equal(
    shown(said),
    'Change PROJ-1 "Fix the roof", mailing its watchers: keeping 2 pictures or files + 1 task list, saying "The roof leaks\\n\\n[…]\\n\\nand here\\n\\n[…]\\n\\n[…]". As default account'
  );
  const long = doc(paragraph("Tiles ".repeat(400)), ...THERE.content.slice(1));
  const tight = shown({
    ...said,
    account: "a".repeat(32),
    description_adf: long,
    names: { issue: "The roof ".repeat(30), kept: KEPT },
    unchanged_since: "2026-12-08T10:00:00.000+0000",
  });
  assert.ok(tight.length <= 256, tight);
  assert.ok(tight.includes("keeping 2 pictures or files + 1 task list"), tight);
  // Unsaid, or said otherwise, it is refused with the very words.
  for (const kept of [undefined, ["2 pictures"], KEPT.slice(0, 1)]) {
    assert.match(
      shown({
        ...input,
        names: kept === undefined ? NAMES : { ...NAMES, kept },
      }),
      /^This will be refused: names\.kept has to be \["2 pictures or files","1 task list"\]/u
    );
  }
  assert.match(
    shown({
      description_adf: doc(paragraph("x")),
      key: "PROJ-1",
      names: { ...NAMES, kept: KEPT },
    }),
    /refused: names\.kept names something this call does not touch/u
  );
});

const marked = (value: string, ...marks: readonly Schema.JsonObject[]) => ({
  marks,
  text: value,
  type: "text",
});

test("the line has a sign wherever it leaves something out, however short it is", () => {
  const { shown } = BY_HAND["issues::update"].asked;
  const unknown = { attrs: { id: "x" }, type: "annotation" };
  const line = (document: Document, kept: string, more = {}) =>
    shown({
      ...more,
      description_adf: document,
      key: "PROJ-1",
      names: { ...NAMES, kept: [kept] },
    });
  const part = "1 part only Jira can show";
  const not = doc({
    content: [
      marked("Do "),
      marked("not", unknown),
      marked(" delete the backup now, whatever anybody says"),
    ],
    type: "paragraph",
  });
  assert.match(line(not, part), /saying "Do \[…\] delete the backup now/u);
  // Longer and longer names leave the text less and less room.
  const seen = Array.from({ length: 60 }, (_, at) =>
    line(not, part, { priority: "h".repeat(at * 2 + 1) })
  ).filter((one) => !one.startsWith("This will be refused"));
  assert.ok(seen.some((one) => /saying "Do \[…\]? ?…"/u.test(one)));
  for (const one of seen) {
    assert.match(one, /saying "Do \[…/u);
  }
  // A whole panel, and a picture among paragraphs.
  const panel = {
    attrs: { panelIcon: ":x:", panelType: "custom" },
    content: [paragraph("Do not delete it")],
    type: "panel",
  };
  assert.match(
    line(doc(panel, paragraph("Bye")), part),
    /saying "\[…\]\\n\\nBye"/u
  );
  assert.match(
    line(
      doc(paragraph("One"), picture("m-1"), paragraph("Two")),
      "1 picture or file"
    ),
    /saying "One\\n\\n\[…\]\\n\\nTwo"/u
  );
});

/** A comment's change as it is asked about, with a picture and these losses. */
const asked = (
  as: Readonly<Record<string, string>>,
  dropped: readonly string[] = []
) => {
  const words =
    "The roof leaks where the tiles are gone and nobody has looked at it since May.";
  return BY_HAND["comments::update"].asked.shown({
    ...as,
    id: "10100",
    key: "PROJ-123",
    names: {
      author: "Bentley Cook",
      issue: "Fix the roof of the old workshop before winter",
      kept: ["1 picture or file"],
      seenBy: "everyone who sees the issue",
      text: words,
      ...(dropped.length > 0 && { dropped }),
    },
    text_adf: doc(paragraph(words), picture("m-1")),
  });
};

test("a comment with a picture has a line, or its refusal says who can do it", () => {
  const lost = ["text: tables", "text: links", "text: panels"];
  const short = { account: "work", site: "acme.atlassian.net" };
  const long = { account: "company", site: "northwind-trading.atlassian.net" };
  for (const line of [
    asked({}),
    asked(short),
    asked(long),
    asked({}, lost),
    asked(short, lost),
  ]) {
    assert.match(
      line,
      /^Change the comment.*: keeping 1 picture or file, to say/u
    );
    assert.ok(line.length <= 256, line);
  }
  // What it said before is there while there is room.
  assert.match(asked({}), /, from "The roof/u);
  assert.match(
    asked(long, lost),
    /^This will be refused: .*, or the person changes the text in Jira$/u
  );
});

test("a mention with an old name says what to leave out, and goes through without it", () => {
  const { shown } = BY_HAND["issues::update"].asked;
  const asking = (attrs: Schema.JsonObject) =>
    shown({
      description_adf: doc({
        content: [
          { text: "Ask ", type: "text" },
          { attrs, type: "mention" },
        ],
        type: "paragraph",
      }),
      key: "PROJ-1",
      names: { ...NAMES, people: ["Ada Lovelace"] },
    });
  assert.equal(
    asking({ id: "u-1", text: "@Ada Byron" }),
    'This will be refused: description_adf calls somebody "@Ada Byron", who has another name now: leave out the text of that mention'
  );
  assert.match(asking({ id: "u-1" }), /saying "Ask @Ada Lovelace"/u);
});

test("a mention of a special kind stays, and nobody is looked up for it", async () => {
  const everyone = {
    attrs: { id: "here", text: "@here", userType: "SPECIAL" },
    type: "mention",
  };
  const saying = (value: string) =>
    doc({
      content: [everyone, { text: value, type: "text" }],
      type: "paragraph",
    });
  const { change, issue, sent } = described(saying(" lok"));
  ok(await change(saying(" look"), ["1 mention of a special kind"]));
  assert.deepEqual(issue.fields.description, saying(" look"));
  assert.ok(sent.every(({ path }) => !path.endsWith("/user")));
});

test("plain text over a picture is refused, whatever it says goes, and sent the way that keeps it", async () => {
  const { approved, issue } = described();
  const result = await approved(updateIssue, {
    description: "The roof leaks",
    key: "PROJ-1",
    names: NAMES,
  });
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof PartsNotKept);
  assert.deepEqual([result.failure.there, result.failure.given], [KEPT, []]);
  assert.match(result.failure.message, /send it whole as description_adf/u);
  assert.deepEqual(issue.fields.description, THERE);
  // Nor can a call say that it goes.
  assert.match(
    BY_HAND["issues::update"].asked.shown({
      description: "The roof leaks",
      key: "PROJ-1",
      names: { ...NAMES, dropped: ["description: pictures or files"] },
    }),
    /refused: "description: pictures or files" in names\.dropped is no kind/u
  );
});

test("the same holds for a comment", async () => {
  const seenBy = "everyone who sees the issue";
  const made = worker();
  const { id } = ok(
    await made.approved(createComment, {
      key: "PROJ-1",
      names: { ...NAMES, seenBy },
      text: "x",
    })
  );
  const comment = made.jira.issues.get("PROJ-1")?.comments[0];
  assert.ok(comment);
  const body = doc(paragraph("Teh tiles"), picture("m-1"));
  comment.body = body;
  const read = Schema.decodeUnknownSync(Schema.Json)(
    ok(await made.run(call(apiGetComment, { id, issueIdOrKey: "PROJ-1" })))
  );
  assert.deepEqual(valueAt(read, "body"), body);
  const change = async (text_adf: Document) =>
    await made.approved(updateComment, {
      id,
      key: "PROJ-1",
      names: {
        ...NAMES,
        author: "Ada Example",
        kept: ["1 picture or file"],
        seenBy,
        text: "Teh tiles\n\n[…]",
      },
      text_adf,
    });
  const swapped = await change(doc(paragraph("The tiles"), picture("m-9")));
  assert.ok(swapped._tag === "Failure");
  assert.ok(swapped.failure instanceof PartsNotKept);
  assert.match(swapped.failure.message, /jira::api::get-comment/u);
  assert.deepEqual(comment.body, body);
  const fixed = doc(paragraph("The tiles"), picture("m-1"));
  ok(await change(fixed));
  assert.deepEqual(comment.body, fixed);
});

test("a comment somebody changes between the looks is not written over, though it reads the same", async () => {
  const seenBy = "everyone who sees the issue";
  const made = worker();
  const { id } = ok(
    await made.approved(createComment, {
      key: "PROJ-1",
      names: { ...NAMES, seenBy },
      text: "x",
    })
  );
  const comment = made.jira.issues.get("PROJ-1")?.comments[0];
  assert.ok(comment);
  const mine = doc(paragraph("Teh tiles"), picture("mine"));
  const theirs = doc(paragraph("Teh tiles"), picture("theirs"));
  let looks = 0;
  Object.defineProperty(comment, "body", {
    configurable: true,
    enumerable: true,
    get: () => {
      looks += 1;
      return looks === 1 ? mine : theirs;
    },
  });
  made.sent.length = 0;
  const result = await made.approved(updateComment, {
    id,
    key: "PROJ-1",
    names: {
      ...NAMES,
      author: "Ada Example",
      kept: ["1 picture or file"],
      seenBy,
      text: "Teh tiles\n\n[…]",
    },
    text_adf: doc(paragraph("The tiles"), picture("mine")),
  });
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof CommentNotChanged);
  assert.match(result.failure.message, /Somebody changed the comment while/u);
  assert.ok(made.sent.every(({ method }) => method === "GET"));
});

test("a read text written back, sign and all, is refused with what the sign is", async () => {
  const { approved } = described();
  const result = await approved(updateIssue, {
    description: "The roof leaks\n\n[…]\n\nand here",
    key: "PROJ-1",
    names: NAMES,
  });
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof PartsNotKept);
  assert.match(
    result.failure.message,
    /\[…\] in a text only stands for such a part where it is read/u
  );
});

test("whoever reads a text is told what its signs are, and not to write them back", () => {
  const told =
    /\[…\] stands for something without words.*~~words~~ are struck out: never write/u;
  for (const { description } of [getIssue, listComments, listWorklogs]) {
    assert.match(description, told);
  }
});
