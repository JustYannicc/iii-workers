// Every function that asks, run once the person approved: it looks up what the call names, then
// makes its one change. Nothing is sent when a name is another now, or when Confluence does not say.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { NotWhatWasApproved, scopeRefusal, textAt, textsAt } from "atlassian";
import { SignInRequired } from "connect/service";
import { Predicate } from "effect";
import type { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { NeedsPersonApproval } from "person-approval";
import { test } from "vitest";

import { functions, TABLES } from "../src/api.ts";
import { BY_HAND } from "../src/by-hand.ts";
import { MORE_SCOPES, SCOPES } from "../src/service.ts";
import { changes, MADE, make, PAGE, THERE } from "./confluence-answers.ts";
import {
  byHand,
  examples,
  joined,
  HOLDS as PAGE_HOLDS,
  PAGE_TEXT,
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
  "blogposts::update": "PUT /api/v2/blogposts/201",
  "comments::create": "POST /api/v2/footer-comments",
  "inline-comments::create": "POST /api/v2/inline-comments",
  "inline-comments::resolve": "PUT /api/v2/inline-comments/701",
  "pages::create": "POST /api/v2/pages",
  "pages::delete": "DELETE /api/v2/pages/101",
  "pages::update": "PUT /api/v2/pages/101",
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
    change: where.get(key) ?? "",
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
const WORDS = new Set(["kind", "property", "status"]);
/** A name that is another one now; of a list, its first. */
const another = (name: Schema.Json): Schema.Json => {
  const [first = "", ...rest] = textsAt({ names: [name].flat() }, "names");
  return Array.isArray(name) ? [`${first}q`, ...rest] : `${first}q`;
};

/** Every call once for each name it carries, with that name another one. */
const renamed = cases.flatMap((each) => {
  const { names = {} } = each.input;
  const held = isRecord(names) ? names : {};
  return Object.entries(held).flatMap(([key, name]) =>
    WORDS.has(key) || (key === "key" && "space" in held)
      ? []
      : [
          {
            ...each,
            input: joined(each.input, {
              names: joined(held, { [key]: another(name) }),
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
      { holds: PAGE_HOLDS, space: "Engineering", status: now, title },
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
    /^Turn into a draft, in place of its open one with colleagues' text,/u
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

test("a draft written anew after the names were held is not sent over", async () => {
  const contract = taking(BY_HAND["pages::update"].asked.contract);
  const path = "/api/v2/pages/103";
  let reads = 0;
  const input = {
    id: "103",
    names: {
      space: "Engineering",
      status: "draft",
      stored: "<p>Mine</p>",
      title: "Attic draft",
    },
    title: "Attic",
  };
  // As many reads as the names take find the old text; the last one before the change another.
  const texts = (last: number) => (): Schema.Json => {
    reads += 1;
    return {
      ...PAGE,
      body: {
        storage: { value: reads < last ? "<p>Mine</p>" : "<p>Theirs</p>" },
      },
      id: "103",
      status: "draft",
      title: "Attic draft",
    };
  };
  const once = async (last: number) => {
    reads = 0;
    const [made] = await make([
      {
        allowed: true,
        answers: MADE,
        contract,
        input,
        there: { ...THERE, [path]: texts(last) },
      },
    ]);
    return made ?? assert.fail("nothing was made");
  };
  const all = await once(Number.POSITIVE_INFINITY);
  assert.equal(all.result._tag, "Success", JSON.stringify(all.result));
  const { result, sent } = await once(reads);
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof NotWhatWasApproved);
  assert.equal(result.failure.what, "names.stored");
  assert.deepEqual(changes(sent), []);
});
