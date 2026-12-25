// What Atlassian takes away: every operation its documents flag says so in its description, with
// the day it ends and what to use instead, and what is read from a document's words.
import assert from "node:assert/strict";

import { test } from "vitest";

import held from "../openapi/deprecated.json" with { type: "json" };
import { deprecationOf, knownIn, toTheEnd } from "../scripts/deprecated.ts";
import { describedBy, idOf } from "../src/api.ts";
import { deprecationOf as saidOf } from "../src/deprecated.ts";
import { tables } from "../src/tables.ts";

const all = Object.values(tables).flatMap((table) =>
  table.operations.map((operation) => ({
    address: `${operation.method} ${operation.path}`,
    description: describedBy(table, operation),
    id: idOf(table, operation),
    operation,
    table,
  }))
);

test("every operation a document flags as deprecated says so, and what is said is of one there is", () => {
  const unsaid = all.filter(
    ({ description, operation }) =>
      operation.deprecated === true && !description.startsWith("Deprecated: ")
  );
  assert.deepEqual(
    unsaid.map(({ id }) => id),
    [],
    "openapi/deprecated.json lacks these: pnpm --filter atlassian openapi"
  );
  for (const [document, operations] of Object.entries(held)) {
    for (const address of Object.keys(operations)) {
      assert.ok(
        all.some(
          (each) => each.table.document === document && each.address === address
        ),
        `${document} ${address}`
      );
    }
  }
});

test("each names functions and areas of its own worker, none of which goes too", () => {
  const ids = new Map(all.map((each) => [each.id, each]));
  const areas = new Set(
    all.map(
      ({ operation, table }) =>
        `${table.worker} ${table.segment} ${operation.tag}`
    )
  );
  let said = 0;
  for (const { description, id, operation, table } of all) {
    const deprecation = saidOf(table, operation);
    if (deprecation !== undefined) {
      said += 1;
      for (const each of deprecation.instead ?? []) {
        const there = ids.get(each) ?? assert.fail(`${id}: ${each}`);
        assert.equal(there.table.worker, table.worker, id);
        assert.equal(saidOf(there.table, there.operation), undefined, id);
        assert.ok(description.includes(each), id);
      }
      if (deprecation.area !== undefined) {
        assert.ok(areas.has(`${table.worker} ${deprecation.area}`), id);
      }
    }
  }
  assert.equal(
    said,
    Object.values(held).flatMap((each) => Object.keys(each)).length
  );
});

/** A description up to where it says which address it is. */
const starts = (id: string) =>
  all
    .find((each) => each.id === id)
    ?.description.split(" Atlassian's G")[0]
    ?.split(" Atlassian's P")[0];

test("a description says first until when it works and what to use instead", () => {
  assert.equal(
    starts("jira::agile::get-issues-for-board"),
    "Deprecated: by Atlassian's document it stops working on 30 January 2027. Use jira::agile::get-issues-for-board-jsis instead. Get issues for board"
  );
  assert.equal(
    starts("jira::api::search-for-issues-using-jql"),
    "Deprecated: by Atlassian's document it is being removed, with no day named; it may no longer answer. Use jira::api::search-and-reconsile-issues-using-jql instead. Search for issues using JQL (GET)"
  );
  assert.equal(
    starts("jira::api::set-default-values"),
    "Deprecated: by Atlassian's announcement it stops working in July 2027. Use jira::api::set-context-default-values instead. It always refuses here, as this one does. Set custom field contexts default values. To remove a default for a context, set the default parameter to `null`."
  );
  assert.equal(
    starts("jira::api::get-default-values"),
    "Deprecated: by Atlassian's announcement it stops working in July 2027. Use jira::api::get-context-default-values instead. It answers only a site in Atlassian's early access program. Get custom field contexts default values"
  );
  assert.equal(
    starts("jira::api::get-workflows-paginated"),
    "Deprecated: by Atlassian's document it was to be removed on 1 June 2026; it may no longer answer. Use jira::api::search-workflows instead. Get workflows paginated"
  );
  assert.equal(
    starts("jira::api::get-default-editor"),
    "Deprecated: by Atlassian's changelog it stops working on 15 June 2027. Atlassian's document names nothing to use instead. Get the user's default workflow editor"
  );
  assert.equal(
    starts("jira::api::get-audit-records"),
    "Deprecated: Atlassian's document names no end. Atlassian names its Workspace Events API instead, which is no function here. Get audit records"
  );
  assert.equal(
    starts("confluence::api-v1::get-restrictions"),
    "Deprecated: by Atlassian's changelog it stops working on 15 June 2027. Use the functions under \"api Content Permissions\" in this worker's skill instead. Get restrictions"
  );
});

const operation = (method: string, name: string, path: string) => ({
  effect: "read" as const,
  method,
  name,
  path,
  tag: "Things",
});
const known = knownIn([
  {
    base: "",
    document: "things",
    operations: [
      operation("GET", "old", "/old"),
      operation("GET", "older", "/older"),
      operation("GET", "new", "/new/{id}"),
      operation("POST", "find", "/things/find"),
    ],
    segment: "api",
    worker: "things",
  },
]);
const read = (
  words: Parameters<typeof deprecationOf>[0],
  byHand?: Parameters<typeof deprecationOf>[4]
) =>
  deprecationOf(
    words,
    { address: "GET /old", document: "things", method: "GET" },
    known,
    "2026-12-24T12:00:00Z",
    byHand
  );

test("the day, the month and what to use are read from Atlassian's words", () => {
  const link = "[New](https://example.com/rest/#api-new-id-get)";
  for (const [description, says] of [
    [
      `**Deprecated.** It stops working from 30 January 2027. Use ${link} instead.`,
      { instead: ["things::api::new"], until: "2027-01-30" },
    ],
    [
      "This will be removed on [June 1, 2026](https://example.com/#1); use POST `/things/find`.",
      { instead: ["things::api::find"], over: true, until: "2026-06-01" },
    ],
    [
      "This API is deprecated and will be removed on <b>18th of September 2024</b>.",
      { over: true, until: "2024-09-18" },
    ],
    [
      "This API is deprecated and will be removed in December 2026.",
      { until: "2026-12" },
    ],
    ["Endpoint is currently being removed.", { going: true }],
    ["Deprecated from <b>30 September 2024</b>.", {}],
    [
      "Deprecated, use [ Things](https://example.com/api-group-things/) now.",
      { area: "api Things" },
    ],
    [
      "Deprecated. Use the [Other API](https://example.com/other) instead.",
      { other: "Other API" },
    ],
  ] as const) {
    assert.deepEqual(read({ deprecated: true, description }), says);
  }
});

test("one that stays is left alone, and one whose flag Atlassian forgot is not", () => {
  assert.equal(
    read({ description: "The parameter `a` is deprecated; use `b`." }),
    undefined
  );
  assert.deepEqual(
    read({ description: "This endpoint is deprecated, please use /new/{id}." }),
    { instead: ["things::api::new"] }
  );
});

test("a date that is not understood stops the run, whatever words stand before it", () => {
  for (const words of [
    "Gone by Q3 2027.",
    "Will be removed on March 1st, 2027.",
    "Will be removed on 1 Mar 2027.",
    "Will be removed in Q3 2027.",
    "It will be removed on 2027-03-01.",
  ]) {
    assert.throws(
      () => read({ deprecated: true, description: `Deprecated. ${words}` }),
      /a date in .* is not read/u,
      words
    );
  }
});

const from = "https://example.com/changelog/#CHANGE-1";

test("a notice names what to use where the document does not, and stops the run once it does", () => {
  const notice = { from, note: "It is new.", use: ["GET /new/{id}"] };
  assert.deepEqual(
    read({ deprecated: true, description: "Deprecated." }, notice),
    { instead: ["things::api::new"], note: "It is new." }
  );
  assert.throws(
    () =>
      read(
        { deprecated: true, description: "Deprecated, use /new/{id}." },
        notice
      ),
    /take it out of sources\.json/u
  );
  assert.throws(
    () =>
      read(
        { deprecated: true, description: "Deprecated." },
        { from, use: ["GET /nowhere"] }
      ),
    /GET \/nowhere is in no table/u
  );
});

test("a notice gives an end the document lacks or has wrong, and stops the run once that changes", () => {
  const OCTOBER = "Deprecated. It will be removed in October 2026.";
  assert.deepEqual(
    read(
      { deprecated: true, description: "Deprecated." },
      { from, until: "2027-06-15" }
    ),
    { by: "changelog", until: "2027-06-15" }
  );
  const later = {
    documented: "2026-10",
    from: "https://example.com/t/1",
    until: "2027-07",
  };
  assert.deepEqual(read({ deprecated: true, description: OCTOBER }, later), {
    by: "announcement",
    until: "2027-07",
  });
  // The document names an end now, another one than before, or none any more.
  for (const [description, notice] of [
    [OCTOBER, { from, until: "2027-06-15" }],
    ["Deprecated. It will be removed in May 2027.", later],
    ["Deprecated.", later],
  ] as const) {
    assert.throws(
      () => read({ deprecated: true, description }, notice),
      /Atlassian's document says .*correct its end in sources\.json/u
    );
  }
});

const instead = (...ids: readonly string[]) => ({ instead: ids });

test("one that names another that goes too says what that one names", () => {
  assert.deepEqual(
    toTheEnd(
      {
        things: {
          "GET /old": instead("things::api::new"),
          "GET /older": instead("things::api::old"),
        },
      },
      known
    ).things?.["GET /older"],
    instead("things::api::new")
  );
});
