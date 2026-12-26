// Every function that asks, run once the person approved: it looks up what the call names, then
// makes its one change. Nothing is sent when a name is another now, or when Confluence does not say.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import {
  NotWhatWasApproved,
  scopeRefusal,
  textAt,
  textsAt,
  valueAt,
} from "atlassian";
import { SignInRequired } from "connect/service";
import { Predicate, Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { NeedsPersonApproval } from "person-approval";
import { test } from "vitest";

import { functions, TABLES } from "../src/api.ts";
import { BY_HAND } from "../src/by-hand.ts";
import { InputRefused, WouldLoseFormatting } from "../src/contracts.ts";
import { NO_EDITOR, SHUTS } from "../src/names/access.ts";
import { MORE_SCOPES, SCOPES } from "../src/service.ts";
import { changes, MADE, make, PAGE, THERE } from "./confluence-answers.ts";
import {
  byHand,
  examples,
  FORMATTING,
  joined,
  HOLDS as PAGE_HOLDS,
  PAGE_TEXT,
  PLAIN_ID,
} from "./examples.ts";
import { taking } from "./taking.ts";

const isRecord = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value);

/** Where each change goes: Atlassian's own path, its ids from the call. */
const wentTo = (key: string, input: Given) => {
  const operation = TABLES.flatMap((table) =>
    table.operations.map((each) => ({
      ...each,
      key: `${table.segment}::${each.name}`,
    }))
  ).find((each) => each.key === key);
  assert.ok(operation, key);
  return `${operation.method} ${operation.path.replace("/wiki", "").replaceAll(/\{(?<name>[\w-]+)\}/gu, (_whole, name: string) => encodeURIComponent(textAt(input, name) ?? ""))}`;
};

/** Where the change of a function written by hand goes. */
const HAND = {
  "attachments::upload": "PUT /rest/api/content/101/child/attachment",
  "blogposts::create": "POST /api/v2/blogposts",
  "blogposts::rename": "PUT /api/v2/blogposts/{id}",
  "blogposts::update": "PUT /api/v2/blogposts/{id}",
  "comments::create": "POST /api/v2/footer-comments",
  "inline-comments::create": "POST /api/v2/inline-comments",
  "inline-comments::resolve": "PUT /api/v2/inline-comments/701",
  "pages::create": "POST /api/v2/pages",
  "pages::delete": "DELETE /api/v2/pages/101",
  "pages::update": "PUT /api/v2/pages/{id}",
} satisfies Readonly<Record<keyof typeof BY_HAND, string>>;

interface Case {
  readonly answers?: Schema.Json;
  readonly change: string;
  readonly contract: FunctionSpec<Given, unknown, unknown>;
  readonly input: Given;
  readonly name: string;
}
const generated: Case[] = Object.entries(examples).flatMap(([key, example]) => {
  const contract = functions.contracts.find(
    ({ id }) => id === `confluence::${key}`
  );
  assert.ok(contract, key);
  return [example].flat().map(({ call: input }, at) => ({
    change: wentTo(key, input),
    contract,
    input,
    name: `${key} ${at + 1}`,
  }));
});

/** The functions written by hand, each as one that takes any JSON. */
const contracts = {
  "attachments::upload": taking(BY_HAND["attachments::upload"].asked.contract),
  "blogposts::create": taking(BY_HAND["blogposts::create"].asked.contract),
  "blogposts::rename": taking(BY_HAND["blogposts::rename"].asked.contract),
  "blogposts::update": taking(BY_HAND["blogposts::update"].asked.contract),
  "comments::create": taking(BY_HAND["comments::create"].asked.contract),
  "inline-comments::create": taking(
    BY_HAND["inline-comments::create"].asked.contract
  ),
  "inline-comments::resolve": taking(
    BY_HAND["inline-comments::resolve"].asked.contract
  ),
  "pages::create": taking(BY_HAND["pages::create"].asked.contract),
  "pages::delete": taking(BY_HAND["pages::delete"].asked.contract),
  "pages::update": taking(BY_HAND["pages::update"].asked.contract),
};
const calls = new Map(Object.entries(byHand));
const where = new Map(Object.entries(HAND));
const written: Case[] = Object.entries(contracts).flatMap(([key, contract]) =>
  [calls.get(key) ?? []].flat().map(({ call: input }, at) => ({
    answers: MADE,
    change: (where.get(key) ?? "").replace("{id}", textAt(input, "id") ?? ""),
    contract,
    input,
    name: `${key} ${at + 1}`,
  }))
);
const cases = [...generated, ...written];

test("approved, each looks up what it names and makes its one change last", async () => {
  const made = await make(
    cases.map((each) => ({ ...each, allowed: true, there: THERE }))
  );
  for (const [at, { change, name }] of cases.entries()) {
    const { result, sent } = made[at] ?? assert.fail(name);
    assert.equal(result._tag, "Success", `${name}: ${JSON.stringify(result)}`);
    assert.deepEqual(changes(sent), [change], name);
    assert.equal(sent.at(-1), change, name);
  }
});

test("not approved, nothing is changed and nothing is even read", async () => {
  const made = await make(
    cases.map((each) => ({ ...each, allowed: false, there: THERE }))
  );
  for (const [at, { name }] of cases.entries()) {
    const { result, sent } = made[at] ?? assert.fail(name);
    assert.ok(result._tag === "Failure", name);
    assert.ok(result.failure instanceof NeedsPersonApproval, name);
    assert.deepEqual(sent, [], name);
  }
});

/** Names that are one of a few words: another one is refused by the contract. */
const WORDS = new Set(["kind", "opens", "property", "shuts", "status"]);
/** A name that is another one now; of a list, its first. */
const another = (name: Schema.Json, key: string): Schema.Json => {
  const [first = "", ...rest] = textsAt({ names: [name].flat() }, "names");
  // It says how much there is of each kind, and takes nothing else.
  if (key === "formatting") {
    return first === "" ? ["1 table"] : [`9${first}`, ...rest];
  }
  return Array.isArray(name) ? [`${first}q`, ...rest] : `${first}q`;
};

/** Every call once for each name it carries, with that name another one. */
const renamed = cases.flatMap((each) => {
  const { names = {} } = each.input;
  const held = isRecord(names) ? names : {};
  return Object.entries(held).flatMap(([key, name]) =>
    WORDS.has(key) ||
    (key === "key" && "space" in held) ||
    // Whoever falls off stands in both in the same words, or the contract refuses it.
    (["listed", "loses"].includes(key) &&
      "listed" in held &&
      "loses" in held) ||
    // Plain text over anything but paragraphs is refused by the contract.
    (key === "formatting" && each.input.text !== undefined)
      ? []
      : [
          {
            ...each,
            input: joined(each.input, {
              names: joined(held, { [key]: another(name, key) }),
            }),
            key,
          },
        ]
  );
});

test("any name that is another one now stops the change, and the failure says neither", async () => {
  const made = await make(
    renamed.map((each) => ({ ...each, allowed: true, there: THERE }))
  );
  assert.ok(renamed.length > cases.length);
  for (const [at, { key, name }] of renamed.entries()) {
    const { result, sent } = made[at] ?? assert.fail(name);
    assert.ok(result._tag === "Failure", `${name} ${key}`);
    assert.ok(
      result.failure instanceof NotWhatWasApproved,
      `${name} ${key}: ${JSON.stringify(result)}`
    );
    const { reason, what } = result.failure;
    assert.deepEqual(
      { reason, what },
      { reason: "reads_otherwise", what: `names.${key}` },
      name
    );
    assert.equal(JSON.stringify(result.failure).includes('q"'), false, name);
    assert.deepEqual(changes(sent), [], `${name} ${key}`);
  }
});

test("a field of a file that nobody takes refuses the call, approved or not: nothing is read or sent", async () => {
  const upload = byHand["attachments::upload"].call;
  const input = { ...upload, file: { ...upload.file, unknown: "x" } };
  const [made] = await make([
    {
      allowed: true,
      answers: MADE,
      contract: contracts["attachments::upload"],
      input,
      there: THERE,
    },
  ]);
  assert.ok(made?.result._tag === "Failure");
  assert.match(
    JSON.stringify(made.result.failure),
    /it takes no field file\.unknown/u
  );
  assert.deepEqual(made.sent, []);
});

test("what Confluence leaves out is not read as nothing: the change stops", async () => {
  const silent = Object.fromEntries(
    Object.entries(THERE).map(([path, held]) => [
      path,
      Array.isArray(held) ? [] : {},
    ])
  );
  const naming = cases.filter(({ name }) =>
    renamed.some((each) => each.name === name)
  );
  const made = await make(
    naming.map((each) => ({ ...each, allowed: true, there: silent }))
  );
  for (const [at, { name }] of naming.entries()) {
    const { result, sent } = made[at] ?? assert.fail(name);
    assert.equal(result._tag, "Failure", name);
    assert.deepEqual(changes(sent), [], name);
  }
});

/** Whether a request is an operation Atlassian documents, with only its query, within our scopes. */
const isDocumented = ({
  method,
  path,
  query = {},
}: {
  readonly method: string;
  readonly path: string;
  readonly query?: Readonly<Record<string, string>> | undefined;
}) =>
  TABLES.some((table) =>
    table.operations.some(
      (operation) =>
        operation.method === method &&
        new RegExp(
          `^${operation.path.replace("/wiki", "").replaceAll(/\{[^}]+\}/gu, "[^/]+")}$`,
          "u"
        ).test(path) &&
        scopeRefusal(operation, [...SCOPES, ...MORE_SCOPES], "confluence") ===
          undefined &&
        Object.keys(query).every((name) =>
          operation.params.some(
            (param) => param.in === "query" && param.name === name
          )
        )
    )
  );

test("what is looked up is an operation Atlassian documents, within the scopes asked for", async () => {
  const made = await make(
    cases.map((each) => ({ ...each, allowed: true, there: THERE }))
  );
  const looked = made.flatMap(({ requests }) => requests.slice(0, -1));
  assert.ok(looked.length > cases.length);
  assert.deepEqual(
    [
      ...new Set(
        looked
          .filter((request) => !isDocumented(request))
          .map((request) => JSON.stringify(request))
      ),
    ],
    []
  );
});

/** `update-page` on page 101 as `body.status`, with what the person reads of its state. */
const updating = (
  status: string,
  now: string,
  title: string,
  more: Given = {}
) => {
  const key = "api::update-page";
  const contract = functions.contracts.find(
    ({ id }) => id === `confluence::${key}`
  );
  assert.ok(contract);
  const input = {
    body: {
      body: { representation: "storage", value: "<p>x</p>" },
      id: "101",
      status,
      title: "Attic",
      version: { number: 5 },
    },
    id: 101,
    names: joined(
      {
        formatting: FORMATTING,
        holds: PAGE_HOLDS,
        space: "Engineering",
        status: now,
        title,
      },
      more
    ),
  };
  return {
    allowed: true,
    contract,
    input,
    line: functions.lineOf(contract.id, input) ?? "",
  };
};

test("a published page is told from the open draft beside it, and from one never published", async () => {
  const path = "/api/v2/pages/101";
  const held = { ...PAGE, id: "101", title: "Roof" };
  const beside = {
    ...THERE,
    [path]: (query: Readonly<Record<string, string>>) =>
      query["get-draft"] === "true"
        ? { ...held, status: "draft", title: "Roof, changed" }
        : held,
  };
  const page = updating("draft", "current", "Roof");
  // A draft has no versions to tell a change by, so a call carries the text it replaces.
  const mistaken = updating("draft", "draft", "Roof, changed", {
    stored: PAGE_TEXT,
  });
  const [right, wrong] = await make([
    { ...page, there: beside },
    { ...mistaken, there: beside },
  ]);
  assert.match(
    page.line,
    /^Turn into a draft, DELETING any with others' text,/u
  );
  assert.equal(right?.result._tag, "Success");
  assert.ok(wrong?.result._tag === "Failure");
  assert.ok(wrong.result.failure instanceof NotWhatWasApproved);
  assert.deepEqual(changes(wrong.sent), []);
});

test("an account signed in before the right to slides goes on working, and is asked to sign in again for them", async () => {
  const slides = cases.filter(({ name }) => name.includes("-slide-"));
  assert.equal(slides.length, 6);
  const others = cases.filter(({ name }) => name.includes("-page-"));
  const allowed = [...slides, ...others].map((each) => ({
    ...each,
    allowed: true,
    there: THERE,
  }));
  const made = await make(allowed, SCOPES);
  for (const [at, { result, sent }] of made.entries()) {
    if (at < slides.length) {
      assert.ok(result._tag === "Failure");
      assert.ok(result.failure instanceof SignInRequired);
      assert.match(result.failure.reason, /write:slide:confluence/u);
      // Neither the change nor a look-up: two of Atlassian's 401s would end the sign-in.
      assert.deepEqual(sent, []);
    } else {
      assert.equal(result._tag, "Success", JSON.stringify(result));
    }
  }
});

test("an account with only one of the two rights to slides is asked to sign in, not sent to a look-up", async () => {
  const slides = cases.flatMap((each) =>
    each.name.includes("-slide-")
      ? [{ ...each, allowed: true, there: THERE }]
      : []
  );
  const [read = "", write = ""] = MORE_SCOPES;
  const [withoutRead, withoutWrite] = await Promise.all([
    make(slides, [...SCOPES, write]),
    make(slides, [...SCOPES, read]),
  ]);
  for (const [made, lacks] of [
    [withoutRead, read],
    [withoutWrite, write],
  ] as const) {
    for (const { result, sent } of made) {
      assert.ok(result._tag === "Failure");
      assert.ok(result.failure instanceof SignInRequired);
      assert.ok(result.failure.reason.includes(`did not grant ${lacks},`));
      assert.deepEqual(sent, []);
    }
  }
});

test("who can see a slide deck is read with the right to it, and asked to sign in without", async () => {
  const reads = ["permissions", "restriction-state"].map((what) => ({
    allowed: false,
    contract:
      functions.contracts.find(
        ({ id }) => id === `confluence::api::get-slide-${what}`
      ) ?? assert.fail(what),
    input: { id: 1101 },
    there: THERE,
  }));
  const [since, before] = [await make(reads), await make(reads, SCOPES)];
  assert.deepEqual(
    since.map(({ result }) => result._tag),
    ["Success", "Success"]
  );
  for (const { result, sent } of before) {
    assert.ok(result._tag === "Failure");
    assert.ok(result.failure instanceof SignInRequired);
    assert.deepEqual(sent, []);
  }
});

test("a slide deck the search does not find is not changed", async () => {
  const slide = cases.find(({ name }) => name.includes("-slide-"));
  assert.ok(slide);
  const [made] = await make([
    {
      ...slide,
      allowed: true,
      there: { ...THERE, "/rest/api/search": { results: [] } },
    },
  ]);
  assert.ok(made?.result._tag === "Failure");
  assert.ok(made.result.failure instanceof NotWhatWasApproved);
  assert.equal(made.result.failure.reason, "unreadable");
  assert.deepEqual(changes(made.sent), []);
});

test("a smart link's list that does not say how long it may be is not taken for whole", async () => {
  const key = "api-v1::delete-restrictions";
  const asked = cases.find(({ name }) => name === `${key} 1`);
  assert.ok(asked);
  const unlimited = {
    restrictions: { group: { results: [] }, user: { results: [] } },
  };
  const [made] = await make([
    {
      ...asked,
      allowed: true,
      there: {
        ...THERE,
        "/rest/api/content/901/restriction/byOperation": {
          read: unlimited,
          update: unlimited,
        },
      },
    },
  ]);
  assert.ok(made?.result._tag === "Failure");
  assert.ok(made.result.failure instanceof NotWhatWasApproved);
  assert.deepEqual(
    [made.result.failure.reason, made.result.failure.what],
    ["unreadable", "names.listed"]
  );
  assert.deepEqual(changes(made.sent), []);
});

/** The answers with page 101 as this. */
const withPage = (page: Given) => ({
  ...THERE,
  "/api/v2/pages/101": joined({ ...PAGE, id: "101" }, page),
});
const { version: _version, ...UNNUMBERED } = PAGE;
test("a page changed by hand has to be published, and Confluence has to say all it holds", async () => {
  const asked = cases.find(({ name }) => name === "pages::update 1");
  assert.ok(asked);
  const renaming = {
    ...asked,
    input: {
      id: "101",
      names: { space: "Engineering", status: "current", title: "Roof" },
      title: "Attic",
    },
  };
  const answers = [
    withPage({ status: "draft" }),
    withPage({ status: "trashed" }),
    withPage({ status: "archived" }),
    withPage({ body: {} }),
    { ...withPage({}), "/api/v2/pages/101": joined(UNNUMBERED, { id: "101" }) },
  ];
  const made = await make(
    answers.map((there) => ({ ...renaming, allowed: true, there }))
  );
  for (const { result, sent } of made) {
    assert.ok(result._tag === "Failure");
    assert.ok(result.failure instanceof InputRefused, String(result.failure));
    assert.deepEqual(changes(sent), []);
  }
  assert.match(
    String(made[1]?.result._tag === "Failure" && made[1].result.failure),
    /this one is trashed: confluence::api::update-page brings it back/u
  );
});

test("plain text never goes over a table somebody added since it was read", async () => {
  const asked = cases.find(({ name }) => name === "pages::update 2");
  assert.ok(asked);
  const [made] = await make([
    {
      ...asked,
      allowed: true,
      there: {
        ...THERE,
        [`/api/v2/pages/${PLAIN_ID}`]: {
          ...PAGE,
          body: {
            storage: {
              value: "<table><tbody><tr><td>Dry</td></tr></tbody></table>",
            },
          },
          id: PLAIN_ID,
        },
      },
    },
  ]);
  assert.ok(made?.result._tag === "Failure");
  assert.ok(made.result.failure instanceof WouldLoseFormatting);
  assert.deepEqual(made.result.failure.lost, ["1 table"]);
  assert.deepEqual(changes(made.sent), []);
});

test("taking the last one off a list needs the words that it may open", async () => {
  const last = cases.find(
    ({ name }) => name === "api::delete-page-permissions 1"
  );
  assert.ok(last);
  const [made] = await make([
    {
      ...last,
      allowed: true,
      there: {
        ...THERE,
        "/api/v2/pages/101/permissions": {
          results: [
            {
              operation: "update",
              principal: { principalId: "u-1", principalType: "user" },
            },
          ],
        },
      },
    },
  ]);
  assert.ok(made?.result._tag === "Failure");
  assert.ok(made.result.failure instanceof NotWhatWasApproved);
  assert.equal(made.result.failure.what, "names.opens");
  assert.deepEqual(changes(made.sent), []);
});

const STATE = "api::set-page-restriction-state";
test("what a change of who can open a page replaces is handed back, the list beside the state", async () => {
  const asked = cases.find(({ name }) => name === `${STATE} 1`);
  assert.ok(asked);
  const call = { ...asked, allowed: true, there: THERE };
  const list = {
    results: [
      {
        operation: "update",
        principal: { principalId: "u-2", principalType: "user" },
      },
      {
        operation: "read",
        principal: { principalId: "g-1", principalType: "group" },
      },
    ],
  };
  const [made, longer, unseen] = await make([
    call,
    {
      ...call,
      there: {
        ...THERE,
        "/api/v2/pages/101/permissions": {
          ...list,
          _links: { next: "/wiki/api/v2/pages/101/permissions?cursor=x" },
        },
      },
    },
    { ...call, onlyTheCard: true },
  ]);
  assert.ok(made?.result._tag === "Success", JSON.stringify(made?.result));
  assert.deepEqual(
    valueAt(
      Schema.decodeUnknownSync(Schema.Json)(made.result.success),
      "before"
    ),
    {
      permissions: list,
      state: { state: "VIEW_RESTRICTED" },
    }
  );
  assert.ok(longer?.result._tag === "Failure");
  assert.deepEqual(changes(longer.sent), []);
  // Its line may count, so an allow by somebody who saw the card alone is none.
  assert.ok(unseen?.result._tag === "Failure");
  assert.ok(unseen.result.failure instanceof NeedsPersonApproval);
  assert.equal(unseen.result.failure.reason, "not_shown_in_full");
  assert.deepEqual(unseen.sent, []);
});

test("a list too long to be handed back whole is not replaced", async () => {
  const asked = cases.find(
    ({ name }) => name === "api::add-page-permissions 1"
  );
  assert.ok(asked);
  const [made] = await make([
    {
      ...asked,
      allowed: true,
      there: {
        ...THERE,
        "/api/v2/pages/101/permissions": (
          query: Readonly<Record<string, string>>
        ) => ({
          results:
            query["principal-id"] === "u-1"
              ? [
                  {
                    operation: "update",
                    principal: { principalId: "u-1", principalType: "user" },
                  },
                ]
              : [],
          ...(query["principal-id"] === undefined && {
            _links: { next: "/more" },
          }),
        }),
      },
    },
  ]);
  assert.ok(made?.result._tag === "Failure");
  assert.ok(made.result.failure instanceof InputRefused);
  assert.match(made.result.failure.reason, /more than 250 entries/u);
  assert.deepEqual(changes(made.sent), []);
});

test("taking the last who may edit off a list needs the words that nobody may by name", async () => {
  const last = cases.find(
    ({ name }) => name === "api::delete-page-permissions 1"
  );
  assert.ok(last);
  const viewer = {
    operation: "read",
    principal: { principalId: "g-1", principalType: "group" },
  };
  const editor = {
    operation: "update",
    principal: { principalId: "u-1", principalType: "user" },
  };
  const there = {
    ...THERE,
    "/api/v2/pages/101/permissions": (
      query: Readonly<Record<string, string>>
    ) => ({
      results: query["principal-id"] === "u-1" ? [editor] : [editor, viewer],
    }),
  };
  const { names = {} } = last.input;
  const said = joined(last.input, {
    names: joined(isRecord(names) ? names : {}, { opens: [NO_EDITOR] }),
  });
  const [unsaid, made] = await make([
    { ...last, allowed: true, there },
    { ...last, allowed: true, input: said, there },
  ]);
  assert.ok(unsaid?.result._tag === "Failure");
  assert.ok(unsaid.result.failure instanceof NotWhatWasApproved);
  assert.equal(unsaid.result.failure.what, "names.opens");
  assert.equal(made?.result._tag, "Success", JSON.stringify(made?.result));
  assert.match(
    functions.lineOf("confluence::api::delete-page-permissions", said) ?? "",
    /, "nobody left who may edit by name"\. As/u
  );
});

const LISTS = "/rest/api/content/901/restriction/byOperation";
const listOf = (...results: readonly Schema.Json[]) => ({
  limit: 200,
  results,
});
/** A smart link whose lists hold `viewers` and `editors`, each by account id. */
const withLists = (
  viewers: readonly string[],
  editors: readonly string[],
  displayName: string
) => {
  const right = (ids: readonly string[]) => ({
    restrictions: {
      group: listOf(),
      user: listOf(
        // Whatever Confluence calls whoever is not signed in.
        ...ids.map((accountId) => ({ accountId, displayName }))
      ),
    },
  });
  return {
    ...THERE,
    [LISTS]: { read: right(viewers), update: right(editors) },
  };
};

test("whoever is not signed in is told by the account, whatever Confluence calls it, and looked up by nobody", async () => {
  const key = "api-v1::update-restrictions";
  const asked = cases.find(({ name }) => name === `${key} 1`);
  assert.ok(asked);
  const input = {
    body: [
      { operation: "read", restrictions: { user: [{ accountId: "u-1" }] } },
    ],
    id: "901",
    names: {
      kind: "smart link",
      listed: ["ANYONE ON THE INTERNET can view"],
      loses: ["ANYONE ON THE INTERNET can view"],
      opens: [],
      people: ["Ada Lovelace"],
      space: "Engineering",
      title: "Roof",
    },
  };
  const letIn = joined(input, {
    body: [
      {
        operation: "read",
        restrictions: { user: [{ accountId: "anonymous" }] },
      },
    ],
    names: {
      kind: "smart link",
      listed: [],
      loses: [],
      opens: [],
      space: "Engineering",
      title: "Roof",
    },
  });
  const [off, on] = await make([
    {
      ...asked,
      allowed: true,
      input,
      there: withLists(["anonymous"], [], "Anonymous"),
    },
    {
      ...asked,
      allowed: true,
      input: letIn,
      there: withLists([], [], "nobody"),
    },
  ]);
  assert.equal(off?.result._tag, "Success", JSON.stringify(off?.result));
  assert.equal(on?.result._tag, "Success", JSON.stringify(on?.result));
  assert.ok(on.requests.every(({ query }) => query?.accountId !== "anonymous"));
  assert.match(
    functions.lineOf(`confluence::${key}`, letIn) ?? "",
    /ON: view for ANYONE ON THE INTERNET\. As/u
  );
});

test("the first entry on a smart link's list needs the words that it shuts out everyone else", async () => {
  const first = cases.find(
    ({ name }) => name === "api-v1::add-user-to-content-restriction 1"
  );
  assert.ok(first);
  const { names = {} } = first.input;
  const said = joined(first.input, {
    names: joined(isRecord(names) ? names : {}, { shuts: [SHUTS] }),
  });
  const there = withLists([], ["u-2"], "Bentley");
  const [unsaid, made, added] = await make([
    { ...first, allowed: true, there },
    { ...first, allowed: true, input: said, there },
    // Somebody was put on the list after the person read that it is empty.
    {
      ...first,
      allowed: true,
      input: said,
      there: withLists(["u-2"], ["u-2"], "Bentley"),
    },
  ]);
  assert.ok(added?.result._tag === "Failure");
  assert.ok(added.result.failure instanceof NotWhatWasApproved);
  assert.equal(added.result.failure.what, "names.shuts");
  assert.deepEqual(changes(added.sent), []);
  assert.ok(unsaid?.result._tag === "Failure");
  assert.ok(unsaid.result.failure instanceof NotWhatWasApproved);
  assert.equal(unsaid.result.failure.what, "names.shuts");
  assert.equal(made?.result._tag, "Success", JSON.stringify(made?.result));
});

test("a list Confluence does not give, or one that says null follows, is not taken for another", async () => {
  const asked = cases.find(
    ({ name }) => name === "api::add-page-permissions 1"
  );
  assert.ok(asked);
  const editor = {
    operation: "update",
    principal: { principalId: "u-1", principalType: "user" },
  };
  const answering = (whole: Schema.JsonObject) => ({
    ...asked,
    allowed: true,
    there: {
      ...THERE,
      "/api/v2/pages/101/permissions": (
        query: Readonly<Record<string, string>>
      ): Schema.Json => {
        if (query["principal-id"] === undefined) {
          return whole;
        }
        return { results: query["principal-id"] === "u-1" ? [editor] : [] };
      },
    },
  });
  const [silent, ended] = await make([
    answering({}),
    answering({ _links: { next: null }, results: [editor] }),
  ]);
  assert.ok(silent?.result._tag === "Failure");
  assert.ok(silent.result.failure instanceof InputRefused);
  assert.deepEqual(changes(silent.sent), []);
  assert.equal(ended?.result._tag, "Success", JSON.stringify(ended?.result));
});

/** What the README's table says needs the whole call. */
const SHOWN_WHOLE = [
  "api-v1::add-restrictions",
  "api-v1::delete-restrictions",
  "api-v1::publish-legacy-draft",
  "api-v1::publish-shared-draft",
  "api-v1::update-restrictions",
  "api::create-blog-post",
  "api::create-page",
  "api::set-blog-post-permissions",
  "api::set-blog-post-restriction-state",
  "api::set-database-permissions",
  "api::set-database-restriction-state",
  "api::set-folder-permissions",
  "api::set-folder-restriction-state",
  "api::set-page-permissions",
  "api::set-page-restriction-state",
  "api::set-slide-permissions",
  "api::set-slide-restriction-state",
  "api::set-whiteboard-permissions",
  "api::set-whiteboard-restriction-state",
  "api::update-blog-post",
  "api::update-page",
  "blogposts::create",
  "blogposts::update",
  "pages::create",
  "pages::update",
];
/** The function a case is of, without the number of its example. */
const keyOf = (name: string) => name.replace(/ \d+$/u, "");
test("exactly the functions the README names refuse an allow by somebody who saw only the card", async () => {
  // Every text of these is short, so nothing but the function's line asks for more than the card.
  const made = await make(
    cases.map((each) => ({
      ...each,
      allowed: true,
      onlyTheCard: true,
      there: THERE,
    }))
  );
  const refused = made.flatMap(({ result }, at) =>
    result._tag === "Failure" &&
    result.failure instanceof NeedsPersonApproval &&
    result.failure.reason === "not_shown_in_full"
      ? [keyOf(cases[at]?.name ?? "")]
      : []
  );
  assert.deepEqual([...new Set(refused)].toSorted(), SHOWN_WHOLE);
});
