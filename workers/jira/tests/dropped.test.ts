// A new list takes the place of the one an issue or a filter has: what the new one leaves out stands
// in the line, is held to Jira's own answer, and a call that does not say it asks nobody.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { NotWhatWasApproved } from "atlassian";
import type { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { BY_HAND } from "../src/by-hand.ts";
import { transitionIssue, updateIssue } from "../src/contracts.ts";
import { joined } from "./examples.ts";
import { make, THERE } from "./jira-answers.ts";
import { taking } from "./taking.ts";

const API = "/rest/api/3";
const ISSUE = `${API}/issue/PROJ-1`;
const TITLE = "Fix the roof";
const issue = { issue: TITLE };
const by = { issueIdOrKey: "PROJ-1" };
const ADA = {
  accountId: "5b10ac8d82e05b22cc7d4ef5",
  displayName: "Ada Lovelace",
};
const BENTLEY = {
  accountId: "5b10a2844c20165700ed9b1f07",
  displayName: "Bentley Cook",
};

/** The issue as Jira has it, with a few of its fields holding several values. */
const HELD = {
  ...THERE,
  [`${API}/field`]: [
    { id: "customfield_10023", name: "Colour" },
    { id: "customfield_10040", name: "Reviewers" },
  ],
  [ISSUE]: {
    fields: {
      components: [
        { id: "1", name: "Tiles" },
        { id: "2", name: "Gutter" },
      ],
      customfield_10023: [
        { id: "501", value: "Red" },
        { id: "502", value: "Green" },
      ],
      customfield_10040: [ADA, BENTLEY],
      fixVersions: [{ id: "7", name: "2.0" }],
      labels: ["roof", "wet"],
      priority: { name: "High" },
      status: { name: "To Do" },
      summary: TITLE,
    },
    key: "PROJ-1",
  },
};

type Contract = FunctionSpec<Given, unknown, unknown>;
interface Case {
  readonly name: string;
  readonly contract: Contract;
  readonly lineOf: (given: Given) => string;
  readonly call: Given;
  readonly names: Schema.JsonObject;
  readonly dropped: readonly string[];
}
const generated = (key: string) => ({
  contract:
    functions.contracts.find(({ id }) => id === `jira::${key}`) ??
    assert.fail(key),
  lineOf: (given: Given) =>
    functions.lineOf(`jira::${key}`, given) ?? assert.fail(key),
  name: key,
});
const REVIEWERS = "Reviewers (id 10040): Bentley Cook (id …9b1f07)";
const moving = { status: "Done", transition: "Finish" };
const CASES: readonly Case[] = [
  {
    ...generated("api::edit-issue"),
    call: {
      ...by,
      body: { fields: { components: [{ name: "Tiles" }], labels: [] } },
    },
    dropped: ["components: Gutter", "labels: roof", "labels: wet"],
    names: issue,
  },
  {
    ...generated("api::edit-issue"),
    call: {
      ...by,
      body: { fields: { customfield_10040: [{ accountId: ADA.accountId }] } },
    },
    dropped: [REVIEWERS],
    names: { ...issue, fields: ["Reviewers"], people: ["Ada Lovelace"] },
  },
  {
    ...generated("api::edit-issue"),
    call: {
      ...by,
      body: {
        update: {
          customfield_10023: [{ set: [{ value: "Red" }] }],
          labels: [{ set: ["roof", "wet"] }],
        },
      },
    },
    dropped: ["Colour (id 10023): Green"],
    names: { ...issue, fields: ["Colour"] },
  },
  {
    // Emptied by null, as Jira takes it too.
    ...generated("api::edit-issue"),
    call: { ...by, body: { fields: { fixVersions: null } } },
    dropped: ["fixVersions: 2.0"],
    names: issue,
  },
  {
    ...generated("api::do-transition"),
    call: {
      ...by,
      body: {
        fields: { fixVersions: [{ name: "3.0" }] },
        transition: { id: "21" },
      },
    },
    dropped: ["fixVersions: 2.0"],
    names: { ...issue, ...moving },
  },
  {
    call: {
      fields: { components: [{ name: "Gutter" }] },
      key: "PROJ-1",
      labels: ["wet", "urgent"],
    },
    contract: taking(updateIssue),
    dropped: ["labels: roof", "components: Tiles"],
    lineOf: BY_HAND["issues::update"].asked.shown,
    name: "issues::update",
    names: issue,
  },
  {
    call: { fields: { labels: ["roof"] }, key: "PROJ-1", to: "Done" },
    contract: taking(transitionIssue),
    dropped: ["labels: wet"],
    lineOf: BY_HAND["issues::transition"].asked.shown,
    name: "issues::transition",
    names: { ...issue, ...moving },
  },
  {
    ...generated("api::set-columns"),
    call: { body: { columns: ["summary"] }, id: 10_001 },
    dropped: ["Key", "Points (id 10024)"],
    names: { filter: "All of it" },
  },
];
const COLUMNS = {
  [`${API}/filter/10001/columns`]: [
    { label: "Key", value: "issuekey" },
    { label: "Summary", value: "summary" },
    { label: "Points", value: "customfield_10024" },
  ],
};
const there = { ...HELD, ...COLUMNS };
const saying = (one: Case, dropped: readonly string[]) =>
  joined(one.call, { names: joined(one.names, { dropped }) });

test("what a new list takes away stands in the line, and is all of it", async () => {
  const made = await make(
    CASES.map((one) => ({
      allowed: true,
      contract: one.contract,
      input: saying(one, one.dropped),
      there,
    }))
  );
  for (const [at, one] of CASES.entries()) {
    const line = one.lineOf(saying(one, one.dropped));
    const says = one.dropped.map((each) => JSON.stringify(each)).join(", ");
    assert.ok(line.includes(`, TAKING AWAY ${says}`), `${one.name}: ${line}`);
    assert.equal(
      made[at]?.result._tag,
      "Success",
      `${one.name}: ${JSON.stringify(made[at]?.result)}`
    );
  }
});

test("a list that is not all of what goes stops the change once approved", async () => {
  const tries = CASES.flatMap((one) =>
    [[], [...one.dropped.slice(1), `${one.dropped[0] ?? ""} and more`]].map(
      (dropped) => ({
        allowed: true,
        contract: one.contract,
        input: saying(one, dropped),
        there,
      })
    )
  );
  for (const { result, sent } of await make(tries)) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasApproved,
      JSON.stringify(result)
    );
    assert.equal(result.failure.what, "names.dropped");
    assert.ok(
      sent.every((one) => one.startsWith("GET ")),
      sent.join(", ")
    );
  }
});

test("a call that replaces a list and does not say what goes asks nobody", () => {
  for (const { call, lineOf, name, names } of CASES) {
    assert.match(
      lineOf(joined(call, { names })),
      /^This will be refused: names\.dropped has to say (?:which .*an empty list when nothing goes|what .*an empty list when it holds nothing)/u,
      name
    );
  }
});

test("adding or removing single values, and one value in place of another, need no list of what goes", async () => {
  const { contract, lineOf } = generated("api::edit-issue");
  const inputs = [
    { update: { labels: [{ add: "new" }, { remove: "wet" }] } },
    { fields: { duedate: null, priority: { name: "Low" } } },
  ].map((body) => ({ ...by, body, names: issue }));
  for (const input of inputs) {
    assert.match(lineOf(input), /^Change PROJ-1/u);
    assert.doesNotMatch(lineOf(input), /TAKING AWAY/u);
  }
  const made = await make(
    inputs.map((input) => ({ allowed: true, contract, input, there }))
  );
  for (const { result } of made) {
    assert.equal(result._tag, "Success", JSON.stringify(result));
  }
  assert.match(
    lineOf({
      ...by,
      body: { update: { labels: [{ add: "new" }] } },
      names: joined(issue, { dropped: ["labels: wet"] }),
    }),
    /refused: names\.dropped names something this call does not touch/u
  );
});

const holding = (fields: Schema.JsonObject) => ({
  ...there,
  [ISSUE]: { fields: joined({ summary: TITLE }, fields), key: "PROJ-1" },
});

test("a field Jira says nothing of, or a value it does not name, is not replaced", async () => {
  const { contract } = generated("api::edit-issue");
  const input = {
    ...by,
    body: { fields: { components: [] } },
    names: { ...issue, dropped: [] },
  };
  const made = await make(
    [
      holding({}),
      holding({ components: [{ id: "1" }] }),
      holding({ components: null }),
    ].map((each) => ({ allowed: true, contract, input, there: each }))
  );
  const [silent, nameless, none] = made;
  for (const each of [silent, nameless]) {
    assert.ok(
      each?.result._tag === "Failure" &&
        each.result.failure instanceof NotWhatWasApproved
    );
    assert.equal(each.result.failure.reason, "unreadable");
  }
  assert.equal(none?.result._tag, "Success", JSON.stringify(none?.result));
});

test("a filter that had no columns of its own loses none", async () => {
  const { contract } = generated("api::set-columns");
  const { [`${API}/filter/10001/columns`]: _none, ...without } = there;
  const [made] = await make([
    {
      allowed: true,
      contract,
      input: {
        body: { columns: ["summary"] },
        id: 10_001,
        names: { dropped: [], filter: "All of it" },
      },
      there: without,
    },
  ]);
  assert.equal(made?.result._tag, "Success", JSON.stringify(made?.result));
});

const LONG = "Slates first. ".repeat(60);
const sprint = (id: number, state: string) => ({
  boardId: 1,
  id,
  name: `Sprint ${id}`,
  state,
});
const NOTE = {
  content: [
    {
      content: [
        { text: "Mind the ", type: "text" },
        { marks: [{ type: "strong" }], text: "gutter", type: "text" },
      ],
      type: "paragraph",
    },
  ],
  type: "doc",
  version: 1,
};
/** A formatted text with nothing in it, as an editor sends one that was cleared. */
const BLANK = { content: [{ type: "paragraph" }], type: "doc", version: 1 };
/** A custom field of each kind: what it holds, how it is called, and what goes when it is emptied. */
interface Kind {
  readonly name: string;
  readonly held: Schema.Json;
  readonly emptied: readonly string[];
  /** Another value, and the same one again, each with what goes by it beyond the value itself. */
  readonly given: readonly (readonly [Schema.Json, readonly string[]])[];
}
const F = "Field (id 10060)";
const KINDS: readonly Kind[] = [
  {
    emptied: [`${F}: Red`],
    given: [
      [{ value: "Green" }, []],
      [{ value: "Red" }, []],
    ],
    held: { id: "501", value: "Red" },
    name: "one choice",
  },
  {
    emptied: [`${F}: Red`, `${F}: Green`],
    given: [
      [[{ value: "Green" }, { value: "Blue" }], [`${F}: Red`]],
      [[{ value: "Red" }, { value: "Green" }], []],
    ],
    held: [{ value: "Red" }, { value: "Green" }],
    name: "several choices",
  },
  {
    emptied: [`${F}: Germany > Bavaria`],
    given: [
      [{ value: "France" }, [`${F}: Germany > Bavaria`]],
      [{ value: "Germany" }, [`${F}: Germany > Bavaria`]],
    ],
    held: { child: { id: "9", value: "Bavaria" }, id: "8", value: "Germany" },
    name: "a choice in two steps",
  },
  {
    emptied: [`${F}: by the chimney`],
    given: [
      ["by the door", []],
      ["by the chimney", []],
    ],
    held: "by the chimney",
    name: "a short text",
  },
  {
    emptied: [`${F}: a text of ${LONG.length} characters`],
    given: [["by the door", []]],
    held: LONG,
    name: "a long text",
  },
  {
    emptied: [`${F}: a formatted text of 15 characters`],
    given: [["by the door", []]],
    held: NOTE,
    name: "a formatted text",
  },
  {
    emptied: [`${F}: 5`],
    given: [
      [8, []],
      [5, []],
    ],
    held: 5,
    name: "a number",
  },
  {
    // Atlassian: "only the active/future sprint can edited", so a closed one stays.
    emptied: [`${F}: Sprint 5 (id 5)`],
    given: [
      [12, [`${F}: Sprint 5 (id 5)`]],
      ["12", [`${F}: Sprint 5 (id 5)`]],
      [5, []],
    ],
    held: [sprint(4, "closed"), sprint(5, "active")],
    name: "a sprint",
  },
  {
    // Service Management takes bare ids and answers the organisations, each with its id as a text.
    emptied: [`${F}: Acme`, `${F}: 11`],
    given: [
      [[10, 11], [`${F}: 11`]],
      [[10, 12], []],
      [[11], [`${F}: Acme`, `${F}: 11`]],
    ],
    held: [
      { id: "10", name: "Acme" },
      // Called what another one's id is: a number means the id alone.
      { id: "12", name: "11" },
    ],
    name: "organisations",
  },
  {
    // JavaScript counts an emoji as two.
    emptied: [`${F}: a text of 42 characters`],
    given: [["by the door", []]],
    held: "🏠".repeat(21),
    name: "a text of emoji",
  },
  { emptied: [], given: [[5, []]], held: null, name: "nothing" },
  { emptied: [], given: [], held: BLANK, name: "a text without words" },
];
const FIELD_ID = "customfield_10060";
const fieldThere = (held: Schema.Json) => ({
  ...holding({ [FIELD_ID]: held }),
  [`${API}/field`]: [{ id: FIELD_ID, name: "Field" }],
});
/** A value given to the field, in each of the two ways a call can. */
const givenAs = (value: Schema.Json, dropped: readonly string[]) =>
  [
    { fields: { [FIELD_ID]: value } },
    { update: { [FIELD_ID]: [{ set: value }] } },
  ].map((body) => ({
    ...by,
    body,
    names: { ...issue, dropped, fields: ["Field"] },
  }));

test("a field of any kind that is emptied or replaced says what goes, and nothing more or less", async () => {
  const { contract, lineOf } = generated("api::edit-issue");
  const tries = KINDS.flatMap(({ emptied, given, held, name }) =>
    (
      [
        // Jira empties a field by a text without words as it does by null.
        ...[null, "", " ", BLANK].map((empty) => [empty, emptied] as const),
        ...given,
      ] as const
    ).flatMap(([value, goes]) =>
      [
        { dropped: goes, isTrue: true },
        // The other way round: nothing where something goes, and something where nothing does.
        { dropped: goes.length > 0 ? [] : [`${F}: other`], isTrue: false },
      ].flatMap(({ dropped, isTrue }) =>
        givenAs(value, dropped).map((input) => ({
          dropped,
          held,
          input,
          isTrue,
          name: `${name}, given ${JSON.stringify(value)}, saying ${JSON.stringify(dropped)}`,
        }))
      )
    )
  );
  // A text alone needs none, and refuses what is said of it.
  const asked = tries.filter(
    ({ input }) => !lineOf(input).startsWith("This will be refused")
  );
  assert.ok(asked.length > KINDS.length * 5);
  const made = await make(
    asked.map(({ held, input }) => ({
      allowed: true,
      contract,
      input,
      there: fieldThere(held),
    }))
  );
  for (const [at, { dropped, input, isTrue, name }] of asked.entries()) {
    const { result } = made[at] ?? assert.fail(name);
    const line = lineOf(input);
    for (const each of dropped) {
      assert.ok(line.includes(JSON.stringify(each)), `${name}: ${line}`);
    }
    if (isTrue) {
      assert.equal(
        result._tag,
        "Success",
        `${name}: ${JSON.stringify(result)}`
      );
    } else {
      assert.ok(
        result._tag === "Failure" &&
          result.failure instanceof NotWhatWasApproved &&
          result.failure.what === "names.dropped",
        `${name}: ${JSON.stringify(result)}`
      );
    }
  }
  assert.deepEqual(
    tries.filter((each) => each.isTrue && !asked.includes(each)),
    []
  );
});

const refusedLine = (given: Schema.JsonObject) =>
  generated("api::edit-issue").lineOf(joined({ ...by, names: issue }, given));

test("a set beside other changes of its field is refused, and alone is not", () => {
  for (const labels of [
    [{ add: "wet" }, { set: ["roof"] }],
    [{ remove: "wet" }, { set: ["roof"] }],
    [{ set: ["roof", "wet"] }, { set: ["roof"] }],
    [{ set: ["roof"] }, { add: "wet" }],
    [{ set: ["roof", "wet"] }, { remove: "wet" }],
  ]) {
    assert.match(
      refusedLine({
        body: { update: { labels } },
        names: { ...issue, dropped: [] },
      }),
      /refused: body\.update\.labels can have a set only alone: .* a set can take away what an add puts there/u
    );
  }
  assert.match(
    refusedLine({
      body: { update: { labels: [{ set: ["roof"] }] } },
      names: { ...issue, dropped: ["labels: wet"] },
    }),
    /^Change PROJ-1 .*TAKING AWAY "labels: wet": labels set "roof"/u
  );
});

test("a long label that goes is named whole, and where it is too long the refusal says what does it", async () => {
  const { contract } = generated("api::edit-issue");
  const label = "customer-reported-regression-in-release-2026-12";
  const input = {
    ...by,
    body: { fields: { labels: ["roof"] } },
    names: { ...issue, dropped: [`labels: ${label}`] },
  };
  assert.ok(refusedLine(input).includes(`TAKING AWAY "labels: ${label}"`));
  const tries = [
    input,
    joined(input, {
      names: {
        ...issue,
        dropped: [`labels: a text of ${label.length} characters`],
      },
    }),
  ];
  const [whole, byLength] = await make(
    tries.map((each) => ({
      allowed: true,
      contract,
      input: each,
      there: holding({ labels: ["roof", label] }),
    }))
  );
  assert.equal(whole?.result._tag, "Success", JSON.stringify(whole?.result));
  assert.equal(byLength?.result._tag, "Failure");
  assert.match(
    refusedLine(
      joined(input, {
        names: { ...issue, dropped: [`labels: ${"x".repeat(255)}`] },
      })
    ),
    /take single values away by remove in body\.update of jira::api::edit-issue$/u
  );
});

test("a refusal says how to name what goes, and what does it where it is too much", () => {
  assert.match(
    refusedLine({ body: { fields: { labels: ["roof"] } } }),
    /as in: labels: wet, or an empty list when nothing goes\. jira::api::edit-issue adds or removes single ones/u
  );
  // A number can be a sprint, and a choice can have a second step: only Jira knows.
  for (const value of [12, { value: "Germany" }]) {
    assert.match(
      refusedLine({
        body: { fields: { [FIELD_ID]: value } },
        names: { ...issue, fields: ["Field"] },
      }),
      /what else goes of customfield_10060.*as in: Sprint \(id 10060\): Sprint 5 \(id 5\).*move-issues-to-sprint-and-rank moves issues to a sprint by its id/u
    );
  }
  for (const value of [null, ""]) {
    const line = refusedLine({
      body: { fields: { [FIELD_ID]: value } },
      names: { ...issue, fields: ["Field"] },
    });
    assert.match(
      line,
      /has to say what customfield_10060 holds now, since the call empties it, as in: Colour \(id 10060\): Red, or an empty list when it holds nothing/u
    );
    assert.doesNotMatch(line, /new list|adds or removes/u);
  }
  for (const [field, said] of [
    ["labels", "wet"],
    ["labels", "components: wet"],
    [FIELD_ID, "Field: Red"],
    [FIELD_ID, "Field (id 10061): Red"],
  ] as const) {
    assert.match(
      refusedLine({
        body: { fields: { [field]: [] } },
        names: {
          ...issue,
          dropped: [said],
          ...(field === FIELD_ID && { fields: ["Field"] }),
        },
      }),
      /each of names\.dropped has to begin with a field the call replaces, as in/u,
      said
    );
  }
  const many = Array.from({ length: 30 }, (_none, at) => `labels: wet-${at}`);
  assert.match(
    refusedLine({
      body: { fields: { labels: [] } },
      names: { ...issue, dropped: many },
    }),
    /do less at once, or take single values away by remove in body\.update of jira::api::edit-issue$/u
  );
});
