// One issue whole: its text as it is, its comments, what it is tied to, and what is missing.
import assert from "node:assert/strict";

import { Effect } from "effect";
import type { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { itemChoices, readItem } from "../src/contracts.ts";
import { textToAdf } from "../src/rich-text.ts";
import { askedFor, ID, theIssue } from "./items-issue.ts";
import { HOME, issue, JiraSite, minute, world } from "./items-world.ts";

const doc = (...content: readonly Schema.Json[]) => ({
  content,
  type: "doc",
  version: 1,
});
const said = (
  id: string,
  text: string,
  over: Readonly<Record<string, Schema.Json>> = {}
) => ({
  body: textToAdf(text),
  created: "2026-12-08T10:00:00.000+0100",
  id,
  updated: "2026-12-08T10:00:00.000+0100",
  ...over,
});

test("a text and a comment are Jira's own documents, as they are", async () => {
  const { issue: there, read, sent } = theIssue();
  const table = doc({ content: [], type: "table" });
  there.fields.description = table;
  there.comments.push(said("100", "Done on Monday."));
  const answer = await read();
  assert.deepEqual(
    [answer.body.markup, JSON.parse(answer.body.value)],
    ["adf", table]
  );
  const [talk] = answer.talk;
  assert.deepEqual(
    { ...talk, can: undefined },
    {
      at: "2026-12-08T09:00:00.000Z",
      body: {
        markup: "adf",
        value: JSON.stringify(textToAdf("Done on Monday.")),
      },
      can: undefined,
      id: "100",
      kind: "comment",
      who: { id: "u-1", name: "Ada Example" },
    }
  );
  assert.deepEqual([answer.unread, answer.problems], [[], []]);
  assert.equal(answer.item.key, "PROJ-1");
  assert.equal(answer.item.waits_for, null);
  // One for the issue, then its comments, what may be done, its web links, its moves and whether what
  // they demand is empty.
  assert.deepEqual(askedFor(sent).toSorted(), [
    "GET /issue/10001",
    "GET /issue/10001/remotelink",
    "GET /issue/10001/transitions",
    "GET /issue/PROJ-1",
    "GET /issue/PROJ-1/comment",
    "GET /mypermissions",
  ]);
});

test("an issue without a text has an empty one", async () => {
  const { read } = theIssue({ fields: { description: null } });
  const { body } = await read();
  assert.deepEqual(body, { markup: "adf", value: "" });
});

test("the newest comments come first in time, and an earlier part is one request", async () => {
  const { issue: there, read, sent } = theIssue();
  for (let count = 1; count <= 95; count += 1) {
    there.comments.push(said(String(count), `Number ${count}`));
  }
  const ids = ({ talk }: Awaited<ReturnType<typeof read>>) => [
    talk.length,
    talk[0]?.id,
    talk.at(-1)?.id,
  ];
  const newest = await read();
  assert.deepEqual([ids(newest), newest.earlier], [[40, "56", "95"], "55"]);
  // One more is written meanwhile: the part before is the same.
  there.comments.push(said("96", "New"));
  sent.splice(0);
  const middle = await read({ before: newest.earlier ?? "" });
  assert.deepEqual([ids(middle), middle.earlier], [[40, "16", "55"], "15"]);
  const oldest = await read({ before: middle.earlier ?? "" });
  assert.deepEqual([ids(oldest), oldest.earlier], [[15, "1", "15"], undefined]);
  await assert.rejects(read({ before: "-1" }), /invalid: /u);
});

test("a comment that not everybody reads says so", async () => {
  const { issue: there, read } = theIssue();
  there.comments.push(
    said("1", "The customer has not paid", { jsdPublic: false }),
    said("2", "For us", {
      visibility: { type: "role", value: "Administrators" },
    }),
    said("3", "For all", { jsdPublic: true })
  );
  const { talk } = await read();
  assert.deepEqual(
    talk.map(({ hidden }) => hidden),
    ["internal", "internal", undefined]
  );
});

const other = (key: string, category = "new") => ({
  fields: {
    status: { name: "Doing", statusCategory: { key: category } },
    summary: `About ${key}`,
  },
  key,
});

test("ties are what Jira itself says: parent, subtasks, links, and pull requests among its web links", async () => {
  const { read } = theIssue({
    fields: {
      issuelinks: [
        {
          outwardIssue: other("OPS-1"),
          type: { inward: "is blocked by", outward: "blocks" },
        },
        {
          inwardIssue: other("OPS-2", "done"),
          type: { inward: "is blocked by", outward: "blocks" },
        },
        {
          inwardIssue: other("OPS-3"),
          type: { inward: "is cloned by", outward: "clones" },
        },
        { type: null },
      ],
      parent: other("PROJ-9"),
      subtasks: [other("PROJ-3")],
    },
    links: [
      {
        object: {
          title: "Fix the roof",
          url: "https://github.com/acme/roof/pull/12/files",
        },
      },
      {
        object: {
          title: "",
          url: "https://git.example.com/acme/a/b/-/merge_requests/3",
        },
      },
      { object: { title: "A page", url: "https://example.com/wiki/pull/12" } },
      {
        object: {
          title: "No address",
          url: "ftp://github.com/acme/roof/pull/13",
        },
      },
    ],
  });
  const { ties = [] } = await read();
  assert.deepEqual(
    ties.map(({ item, relation }) => [
      relation,
      item.id,
      item.label,
      item.title,
      item.state?.category,
    ]),
    [
      [
        "parent",
        "issue:example.atlassian.net/proj#proj-9",
        "PROJ-9",
        "About PROJ-9",
        "open",
      ],
      [
        "child",
        "issue:example.atlassian.net/proj#proj-3",
        "PROJ-3",
        "About PROJ-3",
        "open",
      ],
      [
        "blocks",
        "issue:example.atlassian.net/ops#ops-1",
        "OPS-1",
        "About OPS-1",
        "open",
      ],
      [
        "blocked_by",
        "issue:example.atlassian.net/ops#ops-2",
        "OPS-2",
        "About OPS-2",
        "closed",
      ],
      [
        "relates",
        "issue:example.atlassian.net/ops#ops-3",
        "OPS-3",
        "About OPS-3",
        "open",
      ],
      [
        "relates",
        "pull_request:github.com/acme/roof#12",
        "#12",
        "Fix the roof",
        undefined,
      ],
      [
        "relates",
        "pull_request:git.example.com/acme/a/b#3",
        "!3",
        // Not one of the two everybody knows: it is said where it is.
        "acme/a/b!3 (git.example.com)",
        undefined,
      ],
    ]
  );
});

test("an issue that moved is found under its old key, and is the same row", async () => {
  const { issue: there, jira, read } = theIssue();
  jira.issues.set("OLD-4", there);
  const answer = await read({ id: "issue:example.atlassian.net/old#old-4" });
  const now = await read();
  assert.deepEqual(
    [answer.item.id, answer.item.key, answer.item.scope, answer.item.ref],
    [ID, "PROJ-1", "PROJ", now.item.ref]
  );
  // What can be done with it goes by the key it has now.
  const watch = answer.can.find(({ action }) => action === "watch");
  assert.deepEqual(watch?.input, {
    thing: {
      account: "work",
      key: "PROJ-1",
      site: "example.atlassian.net",
    },
  });
});

test("only the issue has to come: any other part that fails is named", async () => {
  const { issue: there, read } = theIssue({
    instead: (_, rest) =>
      /\/(?:comment|remotelink|transitions)$/u.test(rest)
        ? { body: {}, status: 500 }
        : undefined,
  });
  there.fields.parent = other("PROJ-9");
  const answer = await read();
  assert.deepEqual(answer.unread, ["ties", "moves", "comments"]);
  // What came with the issue is there all the same.
  assert.deepEqual(
    answer.ties?.map(({ relation }) => relation),
    ["parent"]
  );
  assert.ok(!answer.can.some(({ action }) => action === "move"));
});

test("what hangs beside the issue does not take it along", async () => {
  const { fields, id, key } = issue("SHOP-1");
  const there = world({
    instead: (_, { host, rest }) => {
      if (host === "") {
        return;
      }
      if (rest === "/issue/SHOP-1") {
        return {
          body: { editmeta: { fields: {} }, fields, id, key },
          status: 200,
        };
      }
      return rest === "/issue/SHOP-1/comment"
        ? { body: { comments: [], total: 0 }, status: 200 }
        : "hangs";
    },
    sites: { [HOME]: new JiraSite([]) },
  });
  const asked = there.run(call(readItem, { id: `issue:${HOME}/shop#shop-1` }));
  await there.later(9);
  const answer = await asked;
  assert.equal(answer.item.key, "SHOP-1");
  assert.deepEqual(answer.unread, ["ties", "moves"]);
  assert.equal(answer.problems[0]?.code, "timeout");
});

test("an issue and the names for it take 20 seconds in all, however slow the accounts are", async () => {
  const there = world({
    accounts: { home: { hosts: [HOME] }, work: { hosts: [HOME] } },
    instead: ({ account }, { host }) => {
      if (host === "") {
        return;
      }
      return account === "home"
        ? { after: 15, answer: { body: {}, status: 404 } }
        : "hangs";
    },
    sites: { [HOME]: new JiraSite([]) },
  });
  const id = `issue:${HOME}/shop#shop-1`;
  const done: string[] = [];
  const read = there.run(Effect.result(call(readItem, { id }))).finally(() => {
    done.push("read");
  });
  const names = there
    .run(call(itemChoices, { field: "label", id, kind: "issue" }))
    .finally(() => {
      done.push("names");
    });
  await there.later(22);
  assert.deepEqual(done.toSorted(), ["names", "read"]);
  const { problems } = await names;
  assert.deepEqual(
    problems.map(({ account, code }) => [account, code]),
    [["work", "timeout"]]
  );
  const answer = await read;
  assert.equal(answer._tag, "Failure");
});

test("without knowing what may be done nothing is offered, and it says why", async () => {
  const { issue: there, read } = theIssue({
    instead: (_, rest) =>
      rest === "/mypermissions" ? { body: {}, status: 503 } : undefined,
  });
  there.comments.push(said("1", "Hello"));
  const answer = await read();
  assert.deepEqual(answer.can, []);
  assert.equal(answer.talk[0]?.can, undefined);
  assert.equal(answer.problems[0]?.code, "unavailable");
});

test("an issue nobody is shown, and a word that is no id", async () => {
  const { read } = theIssue();
  await assert.rejects(
    read({ id: "issue:example.atlassian.net/proj#proj-404" }),
    /not_found: Not found, or the account work can't see it: PROJ-404/u
  );
  await assert.rejects(
    read({ id: "issue:other.atlassian.net/proj#proj-1" }),
    /not_signed_in: No connected Jira account reaches other\.atlassian\.net/u
  );
  for (const id of [
    "issue:example.atlassian.net/ops#proj-1",
    "pull_request:example.atlassian.net/proj#proj-1",
    'issue:example.atlassian.net/proj#proj-1" OR x',
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another, for a readable failure.
    await assert.rejects(read({ id }), /invalid: This is no id/u);
  }
});

test("an issue is asked of the next account that reaches the site, and kept for every window", async () => {
  const there = world({
    accounts: { home: { hosts: [HOME] }, work: { hosts: [HOME] } },
    instead: ({ account, query }, { rest }) => {
      if (rest === "/issue/OPS-3" && account === "work") {
        const { fields, id, key } = issue("OPS-3", { updated: minute(0) });
        return query?.expand === "editmeta"
          ? { body: { editmeta: { fields: {} }, fields, id, key }, status: 200 }
          : undefined;
      }
      return rest.endsWith("/comment")
        ? { body: { comments: [], total: 0 }, status: 200 }
        : undefined;
    },
    sites: { [HOME]: new JiraSite([]) },
  });
  const input = { id: `issue:${HOME}/ops#ops-3` };
  const answer = await there.run(call(readItem, input));
  assert.equal(answer.item.account, "work");
  const asked = there.take();
  assert.ok(asked.some(({ account }) => account === "home"));
  await there.run(call(readItem, { ...input, account: "work" }));
  assert.deepEqual(there.take(), []);
  // Half a minute later it is read again.
  await there.later(26);
  await there.run(call(readItem, { ...input, account: "work" }));
  assert.ok(there.take().length > 0);
});
