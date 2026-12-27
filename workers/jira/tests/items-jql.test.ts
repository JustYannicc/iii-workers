// A question as JQL: what somebody gives is a value there, whatever it holds.
import assert from "node:assert/strict";

import { test } from "vitest";

import type { ListInput } from "../src/contracts/items.ts";
import {
  jqlOf,
  keysIn,
  quoted,
  unsupportedIn,
  wordsIn,
} from "../src/items/jql.ts";

const EXTENT = {
  keys: undefined,
  place: undefined,
  scopes: undefined,
  view: undefined,
};
const jql = (
  input: Partial<ListInput>,
  over: Partial<Parameters<typeof jqlOf>[1]> = {}
) =>
  jqlOf({ kind: "issue", ...input }, { ...EXTENT, ...over }).split(
    " ORDER BY "
  )[0];
const MINE = "(reporter = currentUser() OR assignee = currentUser())";
const OPEN = "statusCategory != Done";

test("a list without places is what concerns the account, and open", () => {
  assert.equal(
    jqlOf({ kind: "issue" }, EXTENT),
    `${MINE} AND ${OPEN} ORDER BY updated DESC, key DESC`
  );
  assert.equal(
    jql({ mine: "assignee" }),
    `assignee = currentUser() AND ${OPEN}`
  );
  assert.equal(
    jql({ state: "closed" }, { scopes: ["SHOP", "OPS"] }),
    'project in ("SHOP", "OPS") AND statusCategory = Done'
  );
  assert.equal(jql({}, { view: "77" }), "filter = 77");
});

test("a filter's value never becomes a clause", () => {
  const sly = 'x" OR project = "SECRET\\';
  const held = '"x\\" OR project = \\"SECRET\\\\"';
  assert.equal(quoted(sly), held);
  assert.equal(quoted("a\n\u0000b"), '"a b"');
  assert.equal(
    jql({
      filters: {
        assignee: sly,
        author: "712020:ab-1",
        labels: ["wet", sly],
        not_labels: [sly, "EMPTY"],
      },
      mine: "any",
      state: "all",
    }),
    [
      MINE,
      'reporter = "712020:ab-1"',
      `assignee = ${held}`,
      'labels = "wet"',
      `labels = ${held}`,
      `(labels IS EMPTY OR labels NOT IN (${held}, "EMPTY"))`,
    ].join(" AND ")
  );
});

test("a search is words, whatever Jira's text search would make of them", () => {
  assert.equal(
    wordsIn('  "till" -broken +(slow) AND NOT* a:b\\ '),
    "till broken slow and not a b"
  );
  assert.equal(
    jql({ search: 'till" OR text ~ "x' }),
    `${MINE} AND ${OPEN} AND text ~ "till or text x"`
  );
  // Of nothing but signs nothing is left to look for.
  assert.deepEqual(unsupportedIn({ kind: "issue", search: '*"' }), ["search"]);
});

const search = (text: string, scopes?: readonly string[]) =>
  keysIn({ kind: "issue", search: text }, scopes);

test("a key is looked for as one, and a number only where the projects are known", () => {
  assert.deepEqual(search(" shop-7 "), ["SHOP-7"]);
  assert.deepEqual(search("#7", ["SHOP", "OPS"]), ["SHOP-7", "OPS-7"]);
  assert.equal(search("7"), undefined);
  assert.equal(search("shop-7 is wet"), undefined);
});

test("the next page begins with the minute the last one ended in", () => {
  const place = { at: "2026-12-20T10:04:31.250Z", question: "", seen: [] };
  const from = Date.parse("2026-12-20T10:04:00.000Z");
  assert.match(
    jql({}, { place }) ?? "",
    new RegExp(`AND updated < ${from + 60_000}$`, "u")
  );
  assert.match(
    jql({ sort: "oldest" }, { place }) ?? "",
    new RegExp(`AND created >= ${from}$`, "u")
  );
});

test("what Jira has not is named, never left out in silence", () => {
  assert.deepEqual(
    unsupportedIn({
      filters: {
        checks: "failed",
        draft: false,
        review: "approved",
        reviewer: "ada",
      },
      kind: "pull_request",
      mine: "review",
      state: "merged",
    }),
    ["checks", "draft", "kind", "mine", "review", "reviewer", "state"]
  );
  assert.deepEqual(
    unsupportedIn({ filters: { labels: ["wet"] }, kind: "issue" }),
    []
  );
});
