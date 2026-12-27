// One issue that Jira gives oddly: a count that is missing, a person without an id, links that are turned off,
// a look that fails. Nothing is missing without a word, and no failure is told as something else.
import assert from "node:assert/strict";

import type { Request } from "atlassian/stand-in";
import { Schema } from "effect";
import { test } from "vitest";

import { textToAdf } from "../src/rich-text.ts";
import { theIssue } from "./items-issue.ts";

const HELLO = Schema.decodeUnknownSync(Schema.Json)(textToAdf("Hello"));
const comment = (
  id: string,
  over: Readonly<Record<string, Schema.Json>> = {}
): Schema.Json => ({
  author: { accountId: "u-1", displayName: "Ada Example" },
  body: HELLO,
  created: "2026-12-08T10:00:00.000+0100",
  id,
  ...over,
});
const answering = (comments: readonly Schema.Json[], total?: number) => ({
  instead: (_: Request, rest: string) =>
    rest.endsWith("/comment")
      ? {
          body: { comments, ...(total !== undefined && { total }) },
          status: 200,
        }
      : undefined,
});

test("a full part of the comments without a count says that some may be missing", async () => {
  const forty = Array.from({ length: 40 }, (_, index) =>
    comment(`${index + 1}`)
  );
  const full = await theIssue(answering(forty)).read();
  assert.deepEqual([full.earlier, full.unread], [undefined, ["comments"]]);
  const short = await theIssue(answering(forty.slice(1))).read();
  assert.deepEqual(short.unread, []);
  const counted = await theIssue(answering(forty, 40)).read();
  assert.deepEqual([counted.earlier, counted.unread], [undefined, []]);
});

test("a comment that can't be read is said to be missing, and one without an author keeps its words", async () => {
  const { talk, unread } = await theIssue(
    answering([comment("2", { created: "?" }), comment("1", { author: {} })], 2)
  ).read();
  assert.deepEqual(
    talk.map(({ id, who }) => [id, who]),
    [["1", undefined]]
  );
  assert.deepEqual(unread, ["comments"]);
  // Nobody can be told whose it is.
  const [one] = talk;
  assert.deepEqual(
    one?.can?.map(({ action, blocked }) => [action, blocked?.why]),
    [
      ["edit", "Jira does not say whose it is. Do it in Jira."],
      ["delete", "Jira does not say whose it is. Do it in Jira."],
    ]
  );
});

test("a look at the project that fails is said, and not told as Jira's silence", async () => {
  const project = { id: "10000", key: "PROJ" };
  const { can, problems, talk } = await theIssue({
    instead: (request, rest) => {
      if (/^\/project\/\d+$/u.test(rest)) {
        return { body: {}, status: 503 };
      }
      return answering([comment("1")], 1).instead(request, rest);
    },
    project,
  }).read();
  assert.deepEqual(
    problems.map(({ code }) => code),
    ["unavailable"]
  );
  const offered = [
    can.find(({ action }) => action === "comment"),
    talk[0]?.can?.[0],
  ];
  for (const action of offered) {
    assert.match(
      action?.blocked?.why ?? "",
      /could not be found out just now\. Load the issue again\.$/u
    );
  }
});

test("web links that are turned off are none, and nothing is missing", async () => {
  for (const [status, unread] of [
    [403, []],
    [404, []],
    [500, ["ties"]],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after another, for a readable failure.
    const answer = await theIssue({
      instead: (_, rest) =>
        rest.endsWith("/remotelink") ? { body: {}, status } : undefined,
    }).read();
    assert.deepEqual(answer.unread, unread);
  }
});

const other = { fields: { summary: "About OPS-3" }, key: "OPS-3" };
const link = (outward: string) => ({
  outwardIssue: other,
  type: { inward: "x", outward },
});

test("each tie is there once, and a link that hides its host is none", async () => {
  const { ties = [] } = await theIssue({
    fields: {
      issuelinks: [link("clones"), link("relates to"), link("blocks")],
    },
    links: [
      "https://github.com/acme/roof/pull/12",
      "https://github.com/acme/roof/pull/12/files",
      "https://example.com/acme/shop/pull/12",
      "https://github.com@example.com/acme/shop/pull/13",
      "https://github.com:x@example.com/acme/shop/pull/14",
    ].map((url) => ({ object: { title: "acme/shop: fix", url } })),
  }).read();
  assert.deepEqual(
    ties.map(({ item, relation }) => [relation, item.id, item.title]),
    [
      ["relates", "issue:example.atlassian.net/ops#ops-3", "About OPS-3"],
      ["blocks", "issue:example.atlassian.net/ops#ops-3", "About OPS-3"],
      ["relates", "pull_request:github.com/acme/roof#12", "acme/shop: fix"],
      [
        "relates",
        "pull_request:example.com/acme/shop#12",
        "acme/shop: fix (example.com)",
      ],
    ]
  );
});

test("an issue without a summary is called by its key", async () => {
  const { item, ties = [] } = await theIssue({
    fields: {
      parent: { fields: { summary: " " }, key: "PROJ-9" },
      summary: null,
    },
  }).read();
  assert.deepEqual(
    [item.title, ties.map((tie) => tie.item.title)],
    ["PROJ-1", ["PROJ-9"]]
  );
});

test("who may see the issue at all is among its fields", async () => {
  const { item } = await theIssue({
    fields: { security: { id: "1", name: "Management" } },
  }).read();
  assert.deepEqual(item.fields?.at(-1), {
    name: "Security level",
    value: "Management",
  });
});
