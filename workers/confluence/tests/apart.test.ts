// Two people who share a name: the call and the line tell them apart by account id, and the worker
// holds the call to exactly that account.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { NotWhatWasApproved } from "atlassian";
import type { Schema } from "effect";
import { test } from "vitest";

import { entriesSaid, toldApart } from "../src/apart.ts";
import { functions } from "../src/api.ts";
import { everyoneIn } from "../src/lists.ts";
import { OPENS } from "../src/names/access.ts";
import { changes, make, THERE } from "./confluence-answers.ts";
import { joined } from "./examples.ts";

const FIRST = "712020:5b10ac8d-0001";
const OTHER = "712020:5b10ac8d-0002";
const THIRD = "712020:5b10ac8d-0003";
const ADA = "Ada Lovelace";
const editor = (id: string) => `${ADA} (id ${id}) can edit`;

const lineOf = (key: string, input: Given) =>
  functions.lineOf(`confluence::${key}`, input) ?? assert.fail(key);
const entry = (principalId: string, operation = "update") => ({
  operation,
  principal: { principalId, principalType: "user" },
});
const PERMISSIONS = "/api/v2/pages/101/permissions";
/** A page whose list holds these entries, everybody being called `displayName`. */
const listing = (
  entries: readonly Schema.JsonObject[],
  displayName: (id: string) => string = () => ADA
) => ({
  ...THERE,
  [PERMISSIONS]: (query: Readonly<Record<string, string>>): Schema.Json => ({
    results: entries.filter(
      ({ principal }) =>
        query["principal-id"] === undefined ||
        JSON.stringify(principal).includes(`"${query["principal-id"]}"`)
    ),
  }),
  "/rest/api/user": ({ accountId = "" }: Readonly<Record<string, string>>) => ({
    accountId,
    displayName: displayName(accountId),
  }),
});
const made = async (
  key: string,
  calls: readonly { readonly input: Given; readonly there: typeof THERE }[]
) => {
  const contract =
    functions.contracts.find(({ id }) => id === `confluence::${key}`) ??
    assert.fail(key);
  return await make(
    calls.map((each) => ({ ...each, allowed: true, contract }))
  );
};
type Made = Awaited<ReturnType<typeof made>>[number] | undefined;
const goesThrough = (done: Made) => {
  assert.equal(done?.result._tag, "Success", JSON.stringify(done?.result));
  assert.equal(changes(done.sent).length, 1);
};
const isHeld = (done: Made, what: string) => {
  assert.ok(done?.result._tag === "Failure", JSON.stringify(done?.result));
  assert.ok(done.result.failure instanceof NotWhatWasApproved);
  assert.equal(done.result.failure.what, what);
  assert.deepEqual(changes(done.sent), []);
};

const page = { space: "Engineering", title: "Roof" };
const emptying = (listed: readonly string[]): Given => ({
  id: 101,
  names: { ...page, listed, opens: [OPENS], state: "VIEW_RESTRICTED" },
});
test("two people of one name on a list stand there with their ids, and another account of that name is not taken for one", async () => {
  const input = emptying([editor(FIRST), editor(OTHER)]);
  const [same, another, named] = await made("api::delete-page-permissions", [
    { input, there: listing([entry(FIRST), entry(OTHER)]) },
    { input, there: listing([entry(FIRST), entry(THIRD)]) },
    {
      input: emptying([`${ADA} can edit`, "Bentley can edit"]),
      there: listing([entry(FIRST), entry(OTHER)]),
    },
  ]);
  goesThrough(same);
  isHeld(another, "names.listed");
  isHeld(named, "names.listed");
  assert.match(
    lineOf("api::delete-page-permissions", input),
    /: "Ada Lovelace" \(id …d-0001\) can edit, "Ada Lovelace" \(id …d-0002\) can edit\. As/u
  );
});

/** A page's list that `goes` falls off while the first Ada stays on it. */
const replacing = (goes: string): Given => ({
  body: {
    permissions: [
      {
        operation: "update",
        principals: [{ principalId: FIRST, principalType: "user" }],
      },
    ],
  },
  id: 101,
  names: {
    ...page,
    had: ["can edit"],
    loses: [goes],
    people: [ADA],
    state: "VIEW_RESTRICTED",
  },
});
test("whoever falls off a list and shares a name with somebody who stays is told by id", async () => {
  const input = replacing(editor(OTHER));
  const [same, another] = await made("api::set-page-permissions", [
    { input, there: listing([entry(FIRST), entry(OTHER)]) },
    { input, there: listing([entry(FIRST), entry(THIRD)]) },
  ]);
  goesThrough(same);
  isHeld(another, "names.loses");
  assert.match(
    lineOf("api::set-page-permissions", input),
    /OFF: "Ada Lovelace" \(id …d-0002\) can edit\. ON: edit for "Ada Lovelace" \(id …d-0001\)/u
  );
  assert.match(
    lineOf("api::set-page-permissions", replacing("ada  lovelace can edit")),
    /refused: names\.loses: "ada {2}lovelace" alone does not say who/u
  );
});

test("one entry that stands there twice says too little, and one who is alone needs no id", async () => {
  const twice = emptying([`${ADA} can edit`, `${ADA} can edit`]);
  assert.match(
    lineOf("api::delete-page-permissions", twice),
    /refused: names\.listed: "Ada Lovelace" alone does not say who/u
  );
  const [alone] = await made("api::delete-page-permissions", [
    {
      input: emptying([`${ADA} can edit`, `${ADA} can view`]),
      there: listing([entry(FIRST), entry(FIRST, "read")]),
    },
  ]);
  goesThrough(alone);
});

test("a name that reads like somebody else's gets its own id behind it", async () => {
  const posing = `${ADA} (id ${FIRST})`;
  const input = emptying([`${posing} (id ${OTHER}) can edit`]);
  const [done] = await made("api::delete-page-permissions", [
    { input, there: listing([entry(OTHER)], () => posing) },
  ]);
  goesThrough(done);
  assert.match(
    lineOf("api::delete-page-permissions", input),
    /: "Ada Lovelace \(id 712020:5b10ac8d-0001\)" \(id …d-0002\) can edit\. As/u
  );
  const group = { id: OTHER, name: "the group editors" };
  assert.equal(toldApart([group])(group), `the group editors (id ${OTHER})`);
});

test("names are one where they read as one, and ids that end alike stand whole", () => {
  const people = [
    { id: FIRST, name: ADA },
    { id: OTHER, name: " ADA  Lovelace" },
    { id: THIRD, name: "Bentley" },
    { id: THIRD, name: "Bentley" },
  ];
  assert.deepEqual(people.map(toldApart(people)), [
    `${ADA} (id ${FIRST})`,
    ` ADA  Lovelace (id ${OTHER})`,
    "Bentley",
    "Bentley",
  ]);
  const alike = ["712020:aaaa-5b10ac8d", "712020:bbbb-5b10ac8d"];
  assert.equal(
    entriesSaid(alike.map(editor)),
    `"Ada Lovelace" (id ${alike[0]}) can edit, "Ada Lovelace" (id ${alike[1]}) can edit`
  );
});

test("a name that only looks the same has its id, and is refused without one", async () => {
  // Signs nobody sees, between or behind the letters: joiners, fillers, selectors, tags.
  for (const sign of [
    "\u200D",
    "\u034F",
    "\uFE0F",
    "\u2062",
    "\u180E",
    "\u3164",
    "\u{E0061}",
    "\u200B",
    "\u00AD",
  ]) {
    const people = [
      { id: FIRST, name: ADA },
      { id: OTHER, name: `Ada${sign} Lovelace` },
    ];
    assert.ok(
      people.map(toldApart(people)).every((said) => said.includes(" (id ")),
      sign.codePointAt(0)?.toString(16)
    );
  }
  const joiner = "Ada\u200D Lovelace";
  const names = (id: string) => (id === OTHER ? joiner : ADA);
  const input = replacing(`${joiner} (id ${OTHER}) can edit`);
  const [done] = await made("api::set-page-permissions", [
    { input, there: listing([entry(FIRST), entry(OTHER)], names) },
  ]);
  goesThrough(done);
  assert.match(
    lineOf("api::set-page-permissions", replacing(`${joiner} can edit`)),
    /refused: names\.loses: .* alone does not say who/u
  );
});

/** Names that read like something else, each with why. */
const POSING = [
  ["ANYONE ON THE INTERNET", "everybody"],
  ["Anyone on the\u00A0internet", "everybody"],
  ["the group editors", "a group"],
  ["the\u00A0group editors", "a group"],
  ["the  group editors", "a group"],
  ["", "nobody"],
  ["\u200B", "nobody"],
  ["\u0410da Lovelace", "Latin letters with a Cyrillic one"],
  ["Ada L\u03BFvelace", "Latin letters with a Greek one"],
  [`${ADA} (id 1)`, "a name with an id"],
] as const;
test("a name that reads like something else has its id, also where they are taken off alone", async () => {
  for (const [name, why] of POSING) {
    const who = { id: OTHER, name };
    assert.equal(toldApart([who])(who), `${name} (id ${OTHER})`, why);
  }
  const done = await made(
    "api::delete-page-permissions",
    POSING.map(([name]) => ({
      input: joined(emptying([`${name} (id ${OTHER}) can edit`]), {
        names: {
          ...page,
          listed: [`${name} (id ${OTHER}) can edit`],
          opens: [OPENS],
          people: [name],
          state: "VIEW_RESTRICTED",
        },
        "principal-id": OTHER,
        "principal-type": "user",
      }),
      there: listing([entry(OTHER)], () => name),
    }))
  );
  for (const each of done) {
    goesThrough(each);
  }
  // Names in one script stay as they are.
  for (const name of [
    ADA,
    "Ада Лавлейс",
    "Άντα",
    "José Núñez",
    "Zoë (Berlin)",
  ]) {
    const who = { id: OTHER, name };
    assert.equal(toldApart([who])(who), name);
  }
});

test("whoever is called like everybody never stands for them, on a list, in a call or in a number", async () => {
  const real = "ANYONE ON THE INTERNET can edit";
  const posing = `ANYONE ON THE INTERNET (id ${OTHER}) can edit`;
  const input = emptying([real, posing]);
  const named = (id: string) => (id === OTHER ? "ANYONE ON THE INTERNET" : ADA);
  const [both] = await made("api::delete-page-permissions", [
    { input, there: listing([entry("anonymous"), entry(OTHER)], named) },
  ]);
  goesThrough(both);
  assert.match(
    lineOf("api::delete-page-permissions", input),
    /: "ANYONE ON THE INTERNET can edit", "ANYONE ON THE INTERNET" \(id …d-0002\) can edit\. As/u
  );
  // The real one, and a real group, can fall off while somebody called so stays.
  const staying = (name: string, goes: string) =>
    lineOf(
      "api::set-page-permissions",
      joined(replacing(goes), {
        names: {
          ...page,
          had: ["can edit"],
          loses: [goes],
          people: [name],
          state: "VIEW_RESTRICTED",
        },
      })
    );
  assert.match(staying("ANYONE ON THE INTERNET", real), /^Set the list of /u);
  assert.match(
    staying("the group editors", "the group editors can edit"),
    /^Set the list of /u
  );
  assert.equal(
    everyoneIn(
      [
        real,
        posing,
        "the group editors can edit",
        `the group editors (id ${OTHER}) can edit`,
        `${ADA} can view`,
      ],
      { counted: true }
    ),
    "ANYONE ON THE INTERNET can edit, 3 people, 1 group"
  );
});

test("one of two people of a name is taken off by principal-id, with the name alone", async () => {
  const one = (listed: string) =>
    joined(emptying([]), {
      names: {
        ...page,
        listed: [listed],
        opens: [],
        people: [ADA],
        state: "VIEW_RESTRICTED",
      },
      "principal-id": OTHER,
      "principal-type": "user",
    });
  const [done] = await made("api::delete-page-permissions", [
    {
      input: one(`${ADA} can edit`),
      there: listing([entry(FIRST), entry(OTHER)]),
    },
  ]);
  goesThrough(done);
  assert.match(
    lineOf("api::delete-page-permissions", one(editor(OTHER))),
    /refused: names\.listed: principal-id says who it is/u
  );
});

const LISTS = "/rest/api/content/901/restriction/byOperation";
const right = (user: readonly string[]) => ({
  restrictions: {
    group: { limit: 200, results: [] },
    user: {
      limit: 200,
      results: user.map((accountId) => ({ accountId, displayName: ADA })),
    },
  },
});
/** A smart link whose lists hold these people, all of one name. */
const lists = (read: readonly string[], update: readonly string[]) => ({
  ...listing([]),
  [LISTS]: { read: right(read), update: right(update) },
});
test("on a smart link the same person on both lists is one, and another of that name is not", async () => {
  const ITS = { ...page, kind: "smart link" };
  const emptied = (listed: readonly string[]): Given => ({
    id: "901",
    names: { ...ITS, listed, opens: [OPENS] },
  });
  const [one, two] = await made("api-v1::delete-restrictions", [
    {
      input: emptied([`${ADA} can view`, `${ADA} can edit`]),
      there: lists([FIRST], [FIRST]),
    },
    {
      input: emptied([`${ADA} can view`, `${ADA} can edit`]),
      there: lists([FIRST], [OTHER]),
    },
  ]);
  goesThrough(one);
  isHeld(two, "names.listed");
  // The call puts the other Ada in the place of the first.
  const swapped: Given = {
    body: [
      { operation: "read", restrictions: { user: [{ accountId: OTHER }] } },
    ],
    id: "901",
    names: {
      ...ITS,
      listed: [`${ADA} (id ${FIRST}) can view`],
      loses: [`${ADA} (id ${FIRST}) can view`],
      opens: [],
      people: [ADA],
    },
  };
  const [done, another] = await made("api-v1::update-restrictions", [
    { input: swapped, there: lists([FIRST], []) },
    { input: swapped, there: lists([THIRD], []) },
  ]);
  goesThrough(done);
  isHeld(another, "names.listed");
  // Only the list for viewing is replaced, and the other Ada stays on the one for editing.
  const [viewer, second] = [
    `${ADA} (id ${FIRST}) can view`,
    `${ADA} (id ${OTHER}) can edit`,
  ];
  const partly = (loses: string): Given => ({
    body: [
      { operation: "read", restrictions: { user: [{ accountId: "u-1" }] } },
    ],
    id: "901",
    names: {
      ...ITS,
      listed: [viewer, second],
      loses: [loses],
      opens: [],
      people: ["Bentley"],
    },
  });
  const [apart] = await made("api-v1::update-restrictions", [
    {
      input: partly(viewer),
      there: {
        ...lists([FIRST], [OTHER]),
        "/rest/api/user": () => ({ accountId: "u-1", displayName: "Bentley" }),
      },
    },
  ]);
  goesThrough(apart);
  assert.match(
    lineOf("api-v1::update-restrictions", partly(`${ADA} can view`)),
    /refused: names\.loses has somebody who does not stand in names\.listed/u
  );
});

/** A call that takes one right in a space away, `whose` as it is written. */
const takingRight = (whose: string): Given => ({
  id: 77,
  names: { right: whose, space: "Engineering" },
  spaceKey: "ENG",
});
test("whoever loses a right in a space is told by id, and another person of that name is not taken for them", async () => {
  const RIGHTS = "/api/v2/spaces/65537/permissions";
  const held = (id: string, type = "user", name = ADA) => ({
    ...listing([], () => name),
    [RIGHTS]: {
      results: [
        {
          id: "77",
          operation: { key: "delete", targetType: "page" },
          principal: { id, type },
        },
      ],
    },
  });
  const input = takingRight(`${ADA} (id ${OTHER}): delete page`);
  const posing = `${ADA} (id ${FIRST}): read space`;
  const [same, another, posed, everybody] = await made(
    "api-v1::remove-permission",
    [
      { input, there: held(OTHER) },
      { input, there: held(FIRST) },
      {
        input: takingRight(`${posing} (id ${OTHER}): delete page`),
        there: held(OTHER, "user", posing),
      },
      {
        input: takingRight("ANYONE ON THE INTERNET: delete page"),
        there: held("anonymous"),
      },
    ]
  );
  goesThrough(same);
  isHeld(another, "names.right");
  goesThrough(posed);
  goesThrough(everybody);
  const lineFor = (whose: string) =>
    lineOf("api-v1::remove-permission", takingRight(whose));
  assert.equal(
    lineFor(`${ADA} (id ${OTHER}): delete page`),
    'Take a right in the space "Engineering" away: "Ada Lovelace" (id …d-0002): delete page. Without the right to read it, all others go too. As default account'
  );
  assert.match(
    lineFor(`${posing} (id ${OTHER}): delete page`),
    /away: "Ada Lovelace \(id 712020:5b10ac8d-0001\): read space" \(id …d-0002\): delete page\./u
  );
  assert.match(
    lineFor("the group editors: delete page"),
    /away: "the group editors: delete page"\./u
  );
  assert.match(
    lineFor(`${ADA}: delete page`),
    /refused: names\.right has to say whose right it is with the whole account id/u
  );
});
