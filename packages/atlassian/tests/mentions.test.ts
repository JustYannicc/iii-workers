// Whoever a text mentions in a format only the worker reads: here Confluence's storage format, and
// a document as a JSON string. The worker finds them; the rest is as for everyone else.
import assert from "node:assert/strict";

import { Effect, Option, Schema } from "effect";
import { test } from "vitest";

import { textAt, valueAt } from "../src/given.ts";
import type { Given } from "../src/given.ts";
import { shownFor } from "../src/lines.ts";
import { asking } from "../src/marks.ts";
import type { Marks } from "../src/marks.ts";
import { heldToNames, NotWhatWasApproved } from "../src/names.ts";
import { peopleWithin } from "../src/people.ts";
import { shownText } from "../src/shown-adf.ts";
import type { Show } from "../src/shows.ts";
import { unshownFields } from "../src/testing.ts";
import { cut } from "../src/words.ts";

const USER = /<ac:link><ri:user ri:account-id="(?<id>[^"]+)"\/><\/ac:link>/gu;
const documentIn = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.JsonObject)
);

/** The ids in a text of either format. */
const mentions = (call: Given) => {
  const text = textAt(call, "body", "value") ?? "";
  return Option.match(documentIn(text), {
    onNone: () =>
      Array.from(text.matchAll(USER), ({ groups }) => groups?.id ?? ""),
    onSome: peopleWithin,
  });
};
const body: Show = (value, { called, most }) => {
  const text = textAt({ value }, "value") ?? "";
  const words = Option.match(documentIn(text), {
    onNone: () => {
      const said = text
        .replaceAll(USER, (_all, id: string) => `@${called(id)}`)
        .replaceAll(/<\/?p>/gu, "");
      return said.includes("<") ? undefined : said;
    },
    onSome: (document) => shownText(document, called),
  });
  return words === undefined ? undefined : `saying ${cut(words, most)}`;
};

const PEOPLE = new Map([
  ["u-1", "Ada Lovelace"],
  ["u-2", "Bentley Cook"],
]);
const asks = asking<undefined, never, never>({
  mentions,
  people: (ids) =>
    Effect.succeed(ids.map((id) => PEOPLE.get(id) ?? "nobody known")),
});
const mark = {
  asks: asks({
    also: { "body.value": body },
    people: ["body.ownerId"],
    said: ["body.ownerId", "id"],
    says: ({ person, text }) =>
      `Change the page ${text("id")} of ${person(text("body.ownerId"))}`,
  }),
  mark: "sends",
  why: "Others read it.",
} as const;
const marks: Marks<undefined, never, never> = { "api::update-page": mark };

const LONG = "Road trip ".repeat(40);
const mention = (id: string) =>
  `<ac:link><ri:user ri:account-id="${id}"/></ac:link>`;
const STORAGE = `<p>${LONG}${mention("u-2")}</p>`;
const DOCUMENT = JSON.stringify({
  content: [
    {
      content: [
        { text: LONG, type: "text" },
        { attrs: { id: "u-2" }, type: "mention" },
      ],
      type: "paragraph",
    },
  ],
  type: "doc",
  version: 1,
});
const page = (value: string, people: readonly string[]) => ({
  body: { ownerId: "u-1", value },
  id: "7",
  names: { people },
});
const BOTH = ["Ada Lovelace", "Bentley Cook"];

test("whoever such a text mentions past the cut is named, and each call has to name them", () => {
  for (const text of [STORAGE, DOCUMENT]) {
    const line = shownFor(mark, page(text, BOTH));
    assert.match(line, /characters\)\. It names "Bentley Cook"\. As/u);
    assert.match(
      shownFor(mark, page(text, ["Ada Lovelace"])),
      /^This will be refused: names\.people needs 2 names/u
    );
  }
});

test("a document that calls somebody by name lacks the call's name for them, whatever space it begins with", () => {
  const document = JSON.stringify({
    content: [{ attrs: { id: "u-2", text: "@Bentley Cook" }, type: "mention" }],
    type: "paragraph",
  });
  const text = `{"type":"doc","version":1,"content":[${document}]}`;
  for (const written of [text, ` ${text}`, `\n\t${text}`]) {
    assert.match(
      shownFor(mark, page(written, ["Ada Lovelace"])),
      /^This will be refused: names\.people needs 2 names/u
    );
    assert.match(
      shownFor(mark, page(written, BOTH)),
      /saying "@Bentley Cook"/u
    );
  }
});

const held = async (people: readonly string[]) =>
  await Effect.runPromise(
    Effect.result(
      heldToNames(mark.asks.names, page(STORAGE, people), undefined)
    )
  );

test("they are held to what Atlassian calls them now", async () => {
  const same = await held(BOTH);
  assert.equal(same._tag, "Success");
  const other = await held(["Ada Lovelace", "Somebody else"]);
  assert.ok(
    other._tag === "Failure" && other.failure instanceof NotWhatWasApproved
  );
});

test("somebody both named and mentioned counts once, in the order of the fields", () => {
  const call = page(`<p>${mention("u-1")}</p>`, ["Ada Lovelace"]);
  assert.equal(mark.asks.names.people?.needs(call), 1);
  assert.equal(valueAt(call, "names", "people"), call.names.people);
});

test("what the worker cannot read refuses the call", () => {
  assert.match(
    shownFor(mark, page("<p><ac:image/></p>", ["Ada Lovelace"])),
    /^This will be refused: body\.value holds something no line can show/u
  );
});

test("the check of every field takes such a text, with another one to try", () => {
  const functions = {
    contracts: [
      {
        id: "confluence::api::update-page",
        input: Schema.JsonObject.check(
          Schema.makeFilter(
            (given: Given) => !shownFor(mark, given).includes("be refused")
          )
        ),
      },
    ],
    lineOf: (_id: string, given: Given) => shownFor(mark, given),
    marks,
  };
  assert.deepEqual(
    unshownFields(functions, {
      "api::update-page": {
        call: page(`<p>Done ${mention("u-2")}</p>`, BOTH),
        others: { "body.value": `<p>Gone ${mention("u-2")}</p>` },
      },
    }),
    []
  );
});

/** The same function with a finder of its own, which need not see what the line shows. */
const foundBy = (finds: (call: Given) => readonly string[] | undefined) => {
  const looked: (readonly string[])[] = [];
  const asksSo = asking<undefined, never, never>({
    mentions: finds,
    people: (ids) => {
      looked.push(ids);
      return Effect.succeed(ids.map((id) => PEOPLE.get(id) ?? "nobody known"));
    },
  });
  const so = {
    asks: asksSo({
      also: { "body.value": body },
      said: ["id"],
      says: ({ text }) => `Change the page ${text("id")}`,
    }),
    mark: "sends",
    why: "Others read it.",
  } as const;
  return { looked, so };
};
const textOnly = (value: string, people: readonly string[]) => ({
  body: { value },
  id: "7",
  names: { people },
});

test("a finder that cannot tell refuses the call, and nobody is looked up", async () => {
  const { looked, so } = foundBy(() => {});
  const refused = "This will be refused: nobody can tell whom it mentions";
  const named = textOnly("<p>Done</p>", ["Ada Lovelace"]);
  assert.equal(shownFor(so, named), refused);
  const unnamed = textOnly("<p>Done</p>", []);
  assert.equal(shownFor(so, unnamed), refused);
  // An empty list is what a finder that took "cannot tell" for nobody would have asked for.
  const outcome = await Effect.runPromise(
    Effect.result(heldToNames(so.asks.names, unnamed, undefined))
  );
  assert.ok(
    outcome._tag === "Failure" &&
      outcome.failure instanceof NotWhatWasApproved &&
      outcome.failure.reason === "unreadable"
  );
  assert.deepEqual(looked, []);
});

test("somebody the line meets and the finder missed refuses the call, past the cut too", () => {
  const { so } = foundBy(() => []);
  for (const text of [`<p>${mention("u-2")}</p>`, STORAGE, DOCUMENT]) {
    const line = shownFor(so, textOnly(text, []));
    assert.equal(
      line,
      "This will be refused: it names somebody whose name was not looked up"
    );
  }
});

test("an account id written as a number counts, in a mention and in a field", () => {
  const document = { attrs: { id: 712 }, type: "mention" };
  assert.deepEqual(peopleWithin([document, { accountId: 713 }]), [
    "712",
    "713",
  ]);
  const text = JSON.stringify({
    content: [
      { content: [{ text: LONG, type: "text" }, document], type: "paragraph" },
    ],
    type: "doc",
    version: 1,
  });
  assert.equal(mark.asks.names.people?.needs(page(text, [])), 2);
  // No line shows such a mention, and a name for it would not help.
  assert.match(
    shownFor(mark, page(text, ["Ada Lovelace"])),
    /^This will be refused: body\.value holds something no line can show/u
  );
  const owned = { body: { ownerId: 714, value: "<p>Done</p>" }, id: "7" };
  assert.equal(mark.asks.names.people?.needs(owned), 1);
});
