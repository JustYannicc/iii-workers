// Which reason a refused call gets when it lacks a name and holds what no line can show: the content's
// where no name would help, the name's where one may.
import assert from "node:assert/strict";

import { Effect } from "effect";
import type { Schema } from "effect";
import { test } from "vitest";

import { textAt } from "../src/given.ts";
import { shownFor } from "../src/lines.ts";
import { asking } from "../src/marks.ts";
import { several } from "../src/names.ts";
import { shownText } from "../src/shown-adf.ts";
import type { Show } from "../src/shows.ts";

const text: Show = (value, { called }) => {
  const words = shownText(value, called);
  return words === undefined ? undefined : `saying "${words}"`;
};
/** The group a call names by id, which only its name can say. */
const group: Show = (_value, { names }) => names("groups")[0];
const groupInCall: Show = (_value, { given }) =>
  textAt(given, "names", "groups");

/** Several people, whom no line of this function can name, but count. */
const threePeople: Show = (value, { counted }) =>
  counted && Array.isArray(value) ? `for ${value.length} people` : undefined;
/** What takes more room than a shortened line has. */
const needsRoom: Show = (_value, { most }) =>
  most < 100 ? undefined : "in full";

const markWith = (show: Show, stays: readonly string[] = [], counts = false) =>
  ({
    asks: asking<undefined, never, never>({
      people: (ids) => Effect.succeed(ids),
    })({
      also: { body: text, group: show },
      counts,
      names: {
        groups: several({
          count: (given) => (given.group === undefined ? 0 : 1),
          description: "The group.",
          of: ["group"],
          read: () => Effect.succeed([]),
        }),
      },
      said: ["id"],
      says: ({ text: at }) => `Change ${at("id")}`,
      stays,
    }),
    mark: "sends",
    why: "Others read it.",
  }) as const;
const mark = markWith(group);

const PICTURE = { attrs: { id: "m-1" }, type: "mediaSingle" };
const mention = (name?: string) => ({
  attrs: { id: "u-2", ...(name !== undefined && { text: name }) },
  type: "mention",
});
const body = (...content: readonly Schema.JsonObject[]) => ({
  content: [{ content, type: "paragraph" }],
  type: "doc",
  version: 1,
});
const NOT_SHOWN =
  "This will be refused: body holds something no line can show the person";
const NO_NAME =
  "This will be refused: names.people needs one name, in the order of the call";

test("what no name would help with is the reason, whether or not the names are there", () => {
  for (const content of [
    [mention(), PICTURE],
    [mention("@Bentley Cook"), PICTURE],
    [{ attrs: { id: 5 }, type: "mention" }],
    // Two names for one person: one of them is wrong, whatever they are called.
    [mention("@Bentley Cook"), mention("@Ada Lovelace")],
  ]) {
    for (const names of [{}, { people: ["Bentley Cook"] }]) {
      assert.equal(
        shownFor(mark, { body: body(...content), id: "7", names }),
        NOT_SHOWN
      );
    }
  }
});

test("a missing name is the reason where the text shows once it is there", () => {
  for (const content of [[mention()], [mention("@Bentley Cook")]]) {
    const call = { body: body(...content), id: "7" };
    assert.equal(shownFor(mark, { ...call, names: {} }), NO_NAME);
    assert.match(
      shownFor(mark, { ...call, names: { people: ["Bentley Cook"] } }),
      /^Change 7: saying "@Bentley Cook"/u
    );
  }
});

test("a field that looks at another name of the call lacks that name first", () => {
  for (const show of [group, groupInCall]) {
    assert.equal(
      shownFor(markWith(show), { group: "g-1", id: "7", names: {} }),
      "This will be refused: names.groups needs one name, in the order of the call"
    );
  }
});

test("what stays in a text is no reason, and a name in it is held to the call's", () => {
  const stays = markWith(group, ["body"]);
  assert.match(
    shownFor(stays, { body: body(mention(), PICTURE), id: "7", names: {} }),
    /^This will be refused: names\.kept has to be /u
  );
  assert.match(
    shownFor(stays, {
      body: body(mention("@Ada")),
      id: "7",
      names: { people: ["Bentley Cook"] },
    }),
    /calls somebody "@Ada", who has another name now/u
  );
});

test("what only a line with numbers shows is not said to be something no line can show", () => {
  const people = ["u-1", "u-2", "u-3"];
  const call = { group: people, id: "7" };
  const counting = markWith(threePeople, [], true);
  assert.equal(
    shownFor(counting, { ...call, names: {} }),
    "This will be refused: names.groups needs one name, in the order of the call"
  );
  assert.equal(
    shownFor(counting, { ...call, names: { groups: ["editors"] } }),
    "Change 7: for 3 people. More: open the whole call. As default account"
  );
  // A function that never counts has no such line, and what neither shows stays the reason.
  assert.equal(
    shownFor(markWith(threePeople), { ...call, names: {} }),
    "This will be refused: group holds something no line can show the person"
  );
  assert.equal(
    shownFor(counting, { ...call, body: body(PICTURE), names: {} }),
    NOT_SHOWN
  );
});

test("a field is looked at with all the room a line has", () => {
  assert.equal(
    shownFor(markWith(needsRoom), { group: "g-1", id: "7", names: {} }),
    "This will be refused: names.groups needs one name, in the order of the call"
  );
  // A shorter line that cannot say it is never taken for one that says all.
  assert.equal(
    shownFor(markWith(needsRoom), {
      group: "g-1",
      id: "7",
      names: { groups: ["editors"] },
    }),
    "Change 7: in full. As default account"
  );
});
