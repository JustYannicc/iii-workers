// Calls that are refused, and change nothing: they say too little, two things at once, or
// something the person would not be shown. Nobody can approve one, so nothing is ever sent.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import type { Example } from "atlassian/testing";
import { Predicate } from "effect";
import type { Schema } from "effect";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import {
  apiV1CreateRelationship,
  apiV1DeleteRelationship,
} from "../src/contracts.ts";
import { make, THERE } from "./confluence-answers.ts";
import { examples, joined } from "./examples.ts";
import { taking } from "./taking.ts";

const REFUSED = "This will be refused";
const isRecord = (value: Schema.Json | undefined): value is Schema.JsonObject =>
  Predicate.isObject(value);
const lineOf = (key: string, call: Given) =>
  functions.lineOf(`confluence::${key}`, call) ?? assert.fail(key);

/** `call` once for each object in it, at any depth, with null in that object's place. */
const nulled = (call: Schema.JsonObject): readonly Given[] =>
  Object.entries(call).flatMap(([name, value]) => {
    const list: readonly Schema.Json[] = Array.isArray(value) ? value : [];
    return [
      ...(isRecord(value)
        ? [
            joined(call, { [name]: null }),
            ...nulled(value).map((less) => joined(call, { [name]: less })),
          ]
        : []),
      ...list.flatMap((item, at) =>
        isRecord(item)
          ? [null, ...nulled(item)].map((less) =>
              joined(call, { [name]: list.with(at, less) })
            )
          : []
      ),
    ];
  });

test("null in place of an object is refused, never read as nothing", () => {
  const all: readonly (readonly [string, Example | readonly Example[]])[] =
    Object.entries(examples);
  const passed = all.flatMap(([key, example]) =>
    [example].flat().flatMap(({ call }) =>
      nulled(call)
        .filter((less) => !lineOf(key, less).startsWith(REFUSED))
        .map((less) => `${key}: ${JSON.stringify(less)}`)
    )
  );
  assert.deepEqual(passed, []);
});

const page = { space: "Engineering", title: "Roof" };
const storage = (value: string) => ({ representation: "storage", value });
const update = (body: Schema.JsonObject, status = "current") => ({
  body: joined(
    {
      body: storage("<p>x</p>"),
      id: "101",
      status: "current",
      title: "Roof",
      version: { number: 5 },
    },
    body
  ),
  id: 101,
  names: joined(page, { status }),
});
const read = (who: string, kind = "user") => ({
  operation: "read",
  principals: [{ principalId: who, principalType: kind }],
});
const adding = (permissions: Schema.Json, names: Schema.JsonObject) => ({
  body: { permissions },
  id: 101,
  names: joined(page, { state: "OPEN" }, names),
});
const inSpace = { names: { space: "Engineering" }, spaceKey: "ENG" };

for (const [what, key, asked, why] of [
  [
    "an update that names another page in its body",
    "api::update-page",
    update({ id: "102" }),
    /same id/u,
  ],
  [
    "an update of a page in a state no line has words for",
    "api::update-page",
    update({}, "historical"),
    /names\.status/u,
  ],
  [
    "a text that mentions somebody nobody can name",
    "api::update-page",
    update({
      body: storage(
        '<ac:structured-macro ac:name="our-own"><ri:user ri:userkey="ada" /></ac:structured-macro>'
      ),
    }),
    /mentions somebody/u,
  ],
  [
    "a text that is not written as XML",
    "api::update-page",
    update({ body: storage("<p>never ends") }),
    /never ends <p>/u,
  ],
  [
    "a list of what the page holds that is none",
    "api::update-page",
    {
      ...update({}),
      names: joined(page, { holds: ["an excerpt"], status: "current" }),
    },
    /pages::get/u,
  ],
  [
    "an old restriction on a page, which newer functions change",
    "api-v1::add-user-to-content-restriction",
    {
      accountId: "u-1",
      id: "101",
      names: joined(page, { kind: "page", listed: [], people: ["Ada"] }),
      operationKey: "read",
    },
    /add-page-permissions/u,
  ],
  [
    "a move to another space by the function that cannot",
    "api::update-page",
    update({ spaceId: "65538" }),
    /move-page/u,
  ],
  [
    "purging and discarding a draft at once",
    "api::delete-page",
    { draft: true, id: 101, names: page, purge: true },
    /two different deletions/u,
  ],
  [
    "a comment on two things",
    "api::create-footer-comment",
    {
      body: { blogPostId: "201", body: storage("x"), pageId: "101" },
      names: { on: "Roof", space: "Engineering" },
    },
    /exactly one of/u,
  ],
  [
    "the same person twice in a list",
    "api::add-page-permissions",
    adding([read("u-1"), { ...read("u-1"), operation: "update" }], {
      had: ["nothing", "nothing"],
      people: ["Ada Lovelace"],
    }),
    /no line can show/u,
  ],
  [
    "a kind of principal nobody could name",
    "api::add-page-permissions",
    adding([read("everyone", "access_class")], { had: ["nothing"] }),
    /no line can show|does not fit/u,
  ],
  [
    "leaving the person shut out",
    "api::set-page-restriction-state",
    {
      "allow-self-lockout": true,
      body: { state: "VIEW_RESTRICTED" },
      id: 101,
      names: joined(page, { state: "OPEN" }),
    },
    /shut themselves out/u,
  ],
  [
    "taking somebody off by a filter Confluence would refuse",
    "api::delete-page-permissions",
    {
      id: 101,
      names: joined(page, { listed: [], state: "OPEN" }),
      operation: "read",
    },
    /go together/u,
  ],
  [
    "a new space that hands out rights",
    "api-v1::create-space",
    { body: { name: "Attic", permissions: [] } },
    /set-space-role-assignments/u,
  ],
  [
    "a template for the whole site",
    "api-v1::create-content-template",
    {
      body: {
        body: { storage: storage("<p>x</p>") },
        name: "Notes",
        templateType: "page",
      },
      names: {},
    },
    /whole site/u,
  ],
  [
    "settings of a space that leave one out",
    "api-v1::update-space-settings",
    { ...inSpace, body: { contentMode: "compact" } },
    /routeOverrideEnabled has to be there/u,
  ],
  [
    "resolving a comment without its text",
    "api::update-inline-comment",
    {
      body: { resolved: true, version: { number: 5 } },
      "comment-id": 701,
      names: {
        author: "Ada",
        on: "Roof",
        space: "Engineering",
        text: "Looks fine",
      },
    },
    /body\.body has to be the whole text/u,
  ],
  [
    "a comment whose old text nobody counted",
    "api::update-footer-comment",
    {
      body: { body: storage("<p>x</p>"), version: { number: 5 } },
      "comment-id": 601,
      names: {
        author: "Ada",
        on: "Roof",
        space: "Engineering",
        text: "Looks fine",
      },
    },
    /names\.formatting/u,
  ],
  [
    "a list closed without saying who is on it",
    "api::set-page-restriction-state",
    {
      body: { state: "VIEW_RESTRICTED" },
      id: 101,
      names: joined(page, { state: "OPEN" }),
    },
    /names\.listed has to say/u,
  ],
  [
    "a watcher named by nobody",
    "api-v1::add-space-watcher",
    inSpace,
    /accountId/u,
  ],
  [
    "a status by number",
    "api-v1::set-content-state",
    {
      body: { color: "#57d9a3", id: 1, name: "Ready" },
      id: "101",
      names: joined(page, { now: "none" }),
      status: "current",
    },
    /a number tells the person nothing/u,
  ],
  [
    "an upload that does not say whether it mails",
    "api-v1::create-attachment",
    {
      files: [{ base64: "aGk=", content_type: "text/plain", name: "a.txt" }],
      form: { minorEdit: "maybe" },
      id: "101",
      names: page,
    },
    /minorEdit/u,
  ],
  [
    "archiving no page",
    "api-v1::archive-pages",
    { body: { pages: [] }, names: { spaces: [], titles: [], under: [] } },
    /body\.pages/u,
  ],
  [
    "an invitation to nobody",
    "api::invite-by-email",
    { body: { emails: [] } },
    /does not fit|has to say whom/u,
  ],
] as const) {
  test(`${what} is refused, saying why`, () => {
    const line = lineOf(key, asked);
    assert.ok(line.startsWith(REFUSED), line);
    assert.match(line, why);
  });
}

const star = {
  relationName: "favourite",
  sourceKey: "current",
  sourceType: "user",
  targetKey: "1001",
  targetType: "content",
};
test("only the account's own stars run: any other relation is refused unsent", async () => {
  const others = [
    { relationName: "manager" },
    { sourceKey: "u-2" },
    { sourceType: "content" },
    { targetType: "user" },
    { targetVersion: 2 },
  ];
  const contracts = [
    taking(apiV1CreateRelationship),
    taking(apiV1DeleteRelationship),
  ];
  const made = await make(
    contracts.flatMap((contract) =>
      [star, ...others.map((other) => joined(star, other))].map((input) => ({
        allowed: false,
        contract,
        input,
        there: THERE,
      }))
    )
  );
  const path = "/rest/api/relation/favourite/from/user/current/to/content/1001";
  const refused = others.map((): string[] => []);
  assert.deepEqual(
    made.map(({ sent }) => sent),
    [[`PUT ${path}`], ...refused, [`DELETE ${path}`], ...refused]
  );
  for (const { result, sent } of made) {
    assert.equal(result._tag, sent.length === 0 ? "Failure" : "Success");
  }
});
