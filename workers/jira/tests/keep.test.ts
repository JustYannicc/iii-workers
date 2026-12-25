// Formatting somebody else gave a text is not lost without a word: another text over a description or
// a comment that holds more, the ways to do it all the same, and an edit between reading and writing.
import assert from "node:assert/strict";

import { NotWhatWasApproved } from "atlassian";
import type { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { BY_HAND } from "../src/by-hand.ts";
import {
  ChangedSince,
  CommentNotChanged,
  createComment,
  Formatting,
  getIssue,
  IssueNotChanged,
  ServiceRefused,
  UnexpectedAnswer,
  updateComment,
  updateIssue,
  WouldLoseFormatting,
} from "../src/contracts.ts";
import { textToAdf } from "../src/rich-text.ts";
import { unread } from "../src/unread.ts";
import { ok, worker } from "./worker.ts";

type Text = Schema.Json | ReturnType<typeof textToAdf>;

const text = (value: string, ...marks: readonly string[]) => ({
  marks: marks.map((type) => ({ type })),
  text: value,
  type: "text",
});
const paragraph = <const P extends readonly Schema.JsonObject[]>(
  ...content: P
) => ({ content, type: "paragraph" });
const doc = <const P extends readonly Schema.JsonObject[]>(...content: P) => ({
  content,
  type: "doc" as const,
  version: 1 as const,
});
const table = {
  content: [
    {
      content: [{ content: [paragraph(text("Tiles"))], type: "tableCell" }],
      type: "tableRow",
    },
  ],
  type: "table",
};
const code = {
  attrs: { language: "ts" },
  content: [text("a()")],
  type: "codeBlock",
};
const RICH = doc(paragraph(text("As agreed")), table, code);
const LOST = ["description: code blocks", "description: tables"];

const ISSUE = { key: "PROJ-1", names: { issue: "Fix the roof" } };
const EVERYONE = "everyone who sees the issue";

/** A worker whose PROJ-1 has this description, and a change of it that says `dropped` goes. */
const described = (description: Text) => {
  const made = worker();
  const issue = made.jira.issues.get("PROJ-1");
  assert.ok(issue);
  issue.fields.description = description;
  const change = async (
    fields: Partial<typeof updateIssue.input.Type>,
    dropped?: readonly string[]
  ) =>
    await made.approved(updateIssue, {
      ...ISSUE,
      ...fields,
      names: dropped === undefined ? ISSUE.names : { ...ISSUE.names, dropped },
    });
  return { ...made, change, issue };
};

/** The same for a worker whose PROJ-1 has one comment with this body, which reads as `reads`. */
const commented = async (body: Text, reads: string) => {
  const made = worker();
  const { id } = ok(
    await made.approved(createComment, {
      key: "PROJ-1",
      names: { ...ISSUE.names, seenBy: EVERYONE },
      text: "x",
    })
  );
  const comment = made.jira.issues.get("PROJ-1")?.comments[0];
  assert.ok(comment);
  comment.body = body;
  made.sent.length = 0;
  const change = async (
    fields: Partial<typeof updateComment.input.Type>,
    names: Readonly<Record<string, string | readonly string[]>> = {}
  ) =>
    await made.approved(updateComment, {
      id,
      key: "PROJ-1",
      ...fields,
      names: {
        ...ISSUE.names,
        author: "Ada Example",
        seenBy: EVERYONE,
        text: reads,
        ...names,
      },
    });
  return { ...made, change, comment };
};

const wrote = (sent: readonly { readonly method: string }[]) =>
  sent.filter(({ method }) => method === "PUT").length;

test("plain text does not replace a description it can't hold, and the refusal says what would be gone", async () => {
  const { change, issue, sent } = described(RICH);
  const result = await change({ description: "Shorter", summary: "S" });
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof WouldLoseFormatting);
  assert.deepEqual(result.failure.lost, LOST);
  assert.match(
    result.failure.message,
    /^Nothing was changed.*description_adf.*names\.dropped.*\["description: code blocks","description: tables"\]/u
  );
  // Nothing of the call was done, the summary included.
  assert.equal(wrote(sent), 0);
  assert.deepEqual(issue.fields.description, RICH);
});

test("what the refusal names goes into names.dropped, and stands in the line the person reads", async () => {
  const { change, issue } = described(RICH);
  const input = { ...ISSUE, description: "Shorter" };
  assert.match(
    BY_HAND["issues::update"].asked.shown({
      ...input,
      names: { ...ISSUE.names, dropped: LOST },
    }),
    /, TAKING AWAY FROM THE DESCRIPTION code blocks, tables: saying "Shorter"/u
  );
  const replaced = ok(await change({ description: "Shorter" }, LOST));
  assert.deepEqual(replaced.lost, LOST);
  assert.deepEqual(replaced.before, { description: RICH });
  assert.deepEqual(issue.fields.description, textToAdf("Shorter"));
});

test("saying one thing drops nothing else, and what is not there is not said", async () => {
  const { change, sent } = described(RICH);
  const one = await change({ description: "Shorter" }, LOST.slice(0, 1));
  assert.ok(one._tag === "Failure");
  assert.ok(one.failure instanceof WouldLoseFormatting);
  assert.deepEqual(one.failure.lost, LOST.slice(1));
  const more = await change({ description: "Shorter" }, [
    ...LOST,
    "description: panels",
  ]);
  assert.ok(more._tag === "Failure");
  assert.ok(more.failure instanceof NotWhatWasApproved);
  assert.equal(more.failure.what, "names.dropped");
  assert.equal(wrote(sent), 0);
  // Beside a list that is replaced, each says its own.
  const both = ok(
    await change({ description: "Shorter", labels: ["roof"] }, LOST)
  );
  assert.equal(both.lost?.length, 2);
  for (const [fields, dropped] of [
    [{ summary: "S" }, LOST],
    [{ description: "x" }, [...LOST, "labels: wet"]],
    [{ description: "x" }, ["description: nothing you would miss"]],
    [{ description: "x", labels: ["a"] }, ["description: a lot"]],
  ] as const) {
    assert.match(
      BY_HAND["issues::update"].asked.shown({
        ...ISSUE,
        ...fields,
        names: { ...ISSUE.names, dropped },
      }),
      /^This will be refused: .*names\.dropped/u
    );
  }
});

test("a document keeps it", async () => {
  const { change, issue, run } = described(RICH);
  const read = ok(
    await run(call(getIssue, { fields: ["description"], key: "PROJ-1" }))
  );
  assert.deepEqual(read.extra.description, RICH);
  const changed = doc(...RICH.content, paragraph(text("One more line")));
  assert.equal("lost" in ok(await change({ description_adf: changed })), false);
  assert.deepEqual(issue.fields.description, changed);
});

test("a document that leaves a table out is held to the same: said, shown and asked again", async () => {
  const { change, issue, sent } = described(RICH);
  const without = doc(paragraph(text("As agreed")), code);
  const result = await change({ description_adf: without });
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof WouldLoseFormatting);
  assert.deepEqual(result.failure.lost, ["description: tables"]);
  assert.equal(wrote(sent), 0);
  assert.match(
    BY_HAND["issues::update"].asked.shown({
      ...ISSUE,
      description_adf: without,
      names: { ...ISSUE.names, dropped: result.failure.lost },
    }),
    /TAKING AWAY FROM THE DESCRIPTION tables/u
  );
  const more = await change({ description_adf: without }, LOST);
  assert.ok(more._tag === "Failure");
  assert.ok(more.failure instanceof NotWhatWasApproved);
  const { lost } = ok(
    await change({ description_adf: without }, ["description: tables"])
  );
  assert.deepEqual(lost, ["description: tables"]);
  assert.deepEqual(issue.fields.description, without);
});

/** Every kind of formatting there is, as a call says that it goes. */
const all = (field: string) =>
  Formatting.literals.map((kind) => `${field}: ${kind}`);

test("the line names all that goes, and counts what it has no room for", () => {
  const words = "The roof leaks where the tiles are gone. ".repeat(20);
  const as = { account: "a".repeat(16), site: "a-company-with-a-name" };
  const { shown } = BY_HAND["issues::update"].asked;
  const issue = (dropped: readonly string[], more = {}) =>
    shown({
      ...ISSUE,
      ...more,
      description: words,
      names: { dropped, issue: words },
    });
  const six = all("description").slice(0, 6);
  assert.ok(
    issue(six).includes(
      ", TAKING AWAY FROM THE DESCRIPTION code blocks, dates, dividers, emoji, headings, inline code: "
    )
  );
  const { shown: ofComment } = BY_HAND["comments::update"].asked;
  const comment = (dropped: readonly string[], more = {}) =>
    ofComment({
      ...more,
      id: "100",
      key: "PROJ-1",
      names: {
        author: "Bentley Cook",
        dropped,
        issue: words,
        seenBy: EVERYONE,
        text: words,
      },
      text: words,
    });
  const three = ["text: tables", "text: links", "text: panels"];
  assert.match(comment(three), /, LOSING links, tables, panels, from/u);
  // Every kind there is, with an account and a site to name as well.
  for (const line of [
    issue(all("description"), as),
    comment(all("text"), as),
  ]) {
    assert.match(line, /, LOSING dates(?:, emoji, links AND 15| AND 17) MORE/u);
    assert.ok(line.length <= 256, `${line.length}: ${line}`);
  }
  assert.match(comment(three, as), /, LOSING links AND 2 MORE: to say/u);
  // Where there is still no room, the refusal says what does it.
  const far = { account: "a".repeat(32), site: "a-company-with-a-name-too" };
  const tooLong = comment(all("text"), { ...far, id: "1".repeat(20) });
  assert.match(tooLong, /refused: .*, or keep the formatting: .*text_adf$/u);
  assert.match(
    issue(all("description"), {
      ...far,
      priority: "High ".repeat(20),
      unchanged_since: "2026-12-08T10:00:00.000+0000",
    }),
    /refused: .*, or keep the formatting: .*description_adf$/u
  );
  // Where a list's values are what is too much, the advice is about those.
  assert.match(
    shown({
      ...ISSUE,
      description: "Short",
      labels: ["new"],
      names: {
        ...ISSUE.names,
        dropped: Array.from(
          { length: 14 },
          (_, at) => `labels: a-rather-long-label-${at}`
        ),
      },
    }),
    /refused: .*, or take single values away by remove in body\.update/u
  );
  // Beside a list's values, which have an end of their own.
  assert.match(
    shown({
      ...ISSUE,
      description: "x",
      labels: ["roof"],
      names: {
        ...ISSUE.names,
        dropped: ["labels: wet", "description: tables"],
      },
    }),
    /, TAKING AWAY "labels: wet", TAKING AWAY FROM THE DESCRIPTION tables: /u
  );
});

test("a names.dropped of a comment that says anything else is refused", () => {
  const { shown } = BY_HAND["comments::update"].asked;
  for (const dropped of [
    ["text: tables", "labels: wet"],
    ["text: nothing you would miss"],
    ["description: tables"],
  ]) {
    assert.match(
      shown({
        id: "100",
        key: "PROJ-1",
        names: {
          author: "Bentley Cook",
          dropped,
          issue: "Fix the roof",
          seenBy: EVERYONE,
          text: "x",
        },
        text: "y",
      }),
      /^This will be refused: .*names\.dropped/u
    );
  }
});

test("the same holds for a comment's text", async () => {
  const body = doc(paragraph(text("Look ", "strong"), text("here", "strike")));
  const refused = await commented(body, "Look ~~here~~");
  const result = await refused.change({ text: "Look there" });
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof WouldLoseFormatting);
  // Bold alone would go through, so it is not among what the person is asked.
  assert.deepEqual(result.failure.lost, ["text: struck-out text"]);
  assert.match(result.failure.message, /get-comment.*text_adf/u);
  assert.equal(wrote(refused.sent), 0);
  assert.deepEqual(refused.comment.body, body);

  const said = ok(
    await refused.change(
      { text: "Look there" },
      { dropped: result.failure.lost }
    )
  );
  assert.deepEqual(said.lost, ["text: struck-out text", "text: text styles"]);
  assert.deepEqual(said.before, { text: "Look ~~here~~", text_adf: body });
  assert.deepEqual(refused.comment.body, textToAdf("Look there"));

  // A document without it is held to the same.
  const sent = await commented(body, "Look ~~here~~");
  const without = await sent.change({ text_adf: RICH });
  assert.ok(without._tag === "Failure");
  assert.ok(without.failure instanceof WouldLoseFormatting);
  assert.deepEqual(without.failure.lost, ["text: struck-out text"]);
  assert.equal(wrote(sent.sent), 0);
  const agreed = ok(
    await sent.change({ text_adf: RICH }, { dropped: without.failure.lost })
  );
  assert.deepEqual(agreed.lost, ["text: struck-out text", "text: text styles"]);
  assert.deepEqual(sent.comment.body, RICH);
});

test("everyday texts go through, and a call that changes no text looks at none", async () => {
  const plain = described(textToAdf("One\ntwo\n\nThree"));
  assert.equal("lost" in ok(await plain.change({ description: "Two" })), false);
  const goal = described(
    doc(paragraph(text("Goal", "strong")), { type: "rule" })
  );
  const { lost } = ok(await goal.change({ description: "Aim" }));
  assert.deepEqual(lost, ["description: dividers", "description: text styles"]);
  for (const nothing of [null, "a string from before documents"]) {
    const { change, issue } = described(nothing);
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    ok(await change({ description: "x" }));
    assert.deepEqual(issue.fields.description, textToAdf("x"));
  }
  const rich = described(RICH);
  ok(await rich.change({ summary: "S" }));
  assert.deepEqual(rich.sent.at(-2)?.query, { fields: "summary" });
  assert.deepEqual(rich.issue.fields.description, RICH);
});

test("an edit since the caller read it is not written over", async () => {
  const { change, issue, run, sent } = described(textToAdf("As it was read"));
  const { updated } = ok(await run(call(getIssue, { key: "PROJ-1" })));
  assert.ok(updated !== null);
  issue.fields.description = textToAdf("Somebody else's words");
  issue.fields.updated = "2026-12-08T11:00:00.000+0000";
  const late = await change({ description: "Mine", unchanged_since: updated });
  assert.ok(late._tag === "Failure");
  assert.ok(late.failure instanceof ChangedSince);
  assert.equal(late.failure.updated, issue.fields.updated);
  assert.equal(wrote(sent), 0);
  const again = ok(
    await change({
      description: "Both",
      unchanged_since: String(issue.fields.updated),
    })
  );
  assert.deepEqual(Object.keys(again.before), ["description"]);
  assert.deepEqual(issue.fields.description, textToAdf("Both"));
});

test("a text is given once, and a description never among the fields", () => {
  const { shown } = BY_HAND["issues::update"].asked;
  const document = doc(paragraph(text("Mine")));
  const twice = { ...ISSUE, description: "x", description_adf: document };
  assert.match(shown(twice), /refused: give description or description_adf/u);
  const hidden = { ...ISSUE, fields: { description: document } };
  assert.match(shown(hidden), /refused: fields\.description is not taken/u);
  const moving = {
    ...ISSUE,
    fields: { description: document },
    names: { ...ISSUE.names, status: "Done", transition: "Finish" },
    to: "Done",
  };
  assert.match(
    BY_HAND["issues::transition"].asked.shown(moving),
    /refused: fields\.description.*jira::issues::update/u
  );
  const comment = BY_HAND["comments::update"].asked.shown;
  assert.match(
    comment({ id: "1", key: "PROJ-1" }),
    /it needs text or text_adf/u
  );
});

test("an issue that can't be read first is not changed, and the failure does not say it may have been", async () => {
  const { change, issue, sent } = described(textToAdf("As it was"));
  let reads = 0;
  // Jira answers the title, and then something that is no text for the time it was changed.
  Object.defineProperty(issue.fields, "summary", {
    enumerable: true,
    get: () => {
      reads += 1;
      return reads === 1 ? 7 : "Fix the roof";
    },
  });
  const result = await change({ description: "Mine" });
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof NotWhatWasApproved);
  assert.deepEqual(
    [result.failure.reason, result.failure.what],
    ["unreadable", "names.issue"]
  );
  assert.match(result.failure.message, /^Nothing was changed: /u);
  assert.equal(wrote(sent), 0);

  // The look at what it replaces, which is no name.
  const noJson = unread(
    "issue",
    (reason) => new IssueNotChanged({ reason })
  )(new UnexpectedAnswer({ reason: "no JSON", service: "Jira" }));
  assert.ok(noJson instanceof IssueNotChanged);
  assert.match(noJson.message, /could not be read first.*not changed/u);
});

/** What a change of a comment fails with when Jira answers it with this status. */
const refusedBy = async (refuses: number, visibility: Schema.Json) => {
  const made = await commented(textToAdf("Before"), "Before");
  Object.assign(made.comment, { refuses, visibility });
  const result = await made.change(
    { text: "After" },
    visibility === null ? {} : { seenBy: "the role Administrators" }
  );
  assert.ok(result._tag === "Failure");
  assert.deepEqual(made.comment.body, textToAdf("Before"));
  return result.failure;
};

test("a restricted comment Jira does not take is said to be as it was, without claiming why", async () => {
  const role = { type: "role", value: "Administrators" };
  const failure = await refusedBy(400, role);
  assert.ok(failure instanceof CommentNotChanged);
  assert.match(
    failure.message,
    /HTTP 400.*as it was.*does not say here what it refused.*it can be/u
  );
  // Any other refusal, and one of a comment everybody sees, stays as it came.
  for (const [status, visibility] of [
    [403, role],
    [400, null],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    const other = await refusedBy(status, visibility);
    assert.ok(other instanceof ServiceRefused);
    assert.equal(other.status, status);
  }
});
