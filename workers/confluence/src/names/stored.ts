// A text Confluence holds and a call puts before others without sending it: a draft published as it
// stands, a page brought back from the trash. The call carries it as it was read, the line says its
// words and everyone it mentions, who are told at that moment, and both are held to what is there.
import { one, several, textAt, wholeList } from "atlassian";
import type { Given, LineOf } from "atlassian";
import { Effect, Schema } from "effect";

import { ANYONE } from "../apart.ts";
import { formattingOf } from "../formatting.ts";
import type { Check } from "../lacks.ts";
import { numbers } from "../lists.ts";
import { service } from "../service.ts";
import { holdsOf, readStorage, storageText } from "../texts.ts";
import { DRAFT, wherever } from "../written.ts";
import type { State } from "../written.ts";
import { all, idAt, known, maybe, personName, text } from "./reads.ts";
import type { Fails, Needs, Reads, Site } from "./reads.ts";
import { PLACES } from "./things.ts";

const Body = Schema.Struct({
  body: maybe(
    Schema.Struct({ storage: maybe(Schema.Struct({ value: text })) })
  ),
});

export type Written = "blog-post" | "page";

/** The text of a page or a post, in storage format; undefined when Confluence leaves it out. */
export const textNow = (at: Site, kind: Written, id: string, only?: State) => {
  const ask = (state: State) =>
    at
      .send({
        method: "GET",
        params: { id, place: PLACES[kind] },
        path: `${at.v2}/{place}/{id}`,
        query: { "body-format": "storage", ...state },
      })
      .pipe(
        service.as(Body),
        Effect.map(({ body }) => known(body?.storage?.value))
      );
  return only === undefined ? wherever(PLACES[kind], ask) : ask(only);
};

/** What the text of a page or a post holds now that a line cannot show, when a call replaces it. */
export const holdsNow = (
  kind: Written,
  hasText: (given: Given) => boolean
): Reads => {
  const held = several<Site, Fails, Needs>({
    description: `What its text holds that a line cannot show, as confluence::${kind === "page" ? "pages" : "blogposts"}::get answers it under holds; left out when that is empty. The line then names only what the new text adds, changes or removes.`,
    of: [],
    read: (given, at) =>
      textNow(at, kind, idAt(given, "id")).pipe(
        Effect.map((storage) =>
          storage === undefined ? undefined : holdsOf(storage)
        )
      ),
  });
  return { ...held, needs: (given) => (hasText(given) ? undefined : 0) };
};

/**
 * What a text a call replaces has beside paragraphs, tables and the places of inline comments among
 * it: `read` asks for that text, and `from` says which function answers it so.
 */
export const formattingNow = (
  from: string,
  read: (
    given: Given,
    at: Site
  ) => Effect.Effect<string | undefined, Fails, Needs>,
  replaces: (given: Given) => boolean
): Reads => {
  const has = several<Site, Fails, Needs>({
    description: `What its text has beside plain paragraphs, as ${from} answers it under formatting, such as 2 tables, picture plan.png, comment 1f2e on the roof: needed with a new text, [] for nothing. The line then says what the new text loses of it.`,
    of: [],
    read: (given, at) =>
      read(given, at).pipe(
        Effect.map((storage) =>
          storage === undefined ? undefined : formattingOf(storage)
        )
      ),
  });
  return { ...has, needs: (given) => (replaces(given) ? undefined : 0) };
};

/** The stored text a call carries. */
export const storedIn = (given: Given) => textAt(given, "names", "stored");

const mentionedIn = (given: Given): readonly string[] => {
  const said = readStorage(storedIn(given) ?? "");
  return "problem" in said ? [] : said.people;
};

const stored = (
  read: (given: Given, at: Site) => ReturnType<typeof textNow>,
  needed: (given: Given) => boolean,
  from: string
): Reads =>
  one<Site, Fails, Needs>({
    description: `The text it holds, ${from}: needed when the call publishes that text or brings it back, since the person reads it first, and when it gives a draft another text, since a draft has no versions to tell a change by.`,
    of: [],
    read,
    when: needed,
  });

/** The text of what a call changes, where `needed` says so. Whom it mentions, the call names itself. */
export const storedNames = (
  kind: Written,
  needed: (given: Given) => boolean
) => ({
  stored: stored(
    (given, at) => textNow(at, kind, idAt(given, "id")),
    needed,
    `as confluence::${kind === "page" ? "pages" : "blogposts"}::get answers it under storage`
  ),
});

/** The text of the draft a call publishes without sending it, and everyone it tells. */
export const storedDraft = (field: string) => ({
  mentioned: several<Site, Fails, Needs>({
    count: (given) => mentionedIn(given).length,
    description:
      "The name of everyone names.stored mentions, each once, in its order; left out when it mentions nobody.",
    of: [],
    read: (given, at) =>
      Effect.all(mentionedIn(given).map((id) => personName(at, id))).pipe(
        Effect.map(all)
      ),
  }),
  stored: stored(
    (given, at) => textNow(at, "page", idAt(given, field), DRAFT),
    () => true,
    "body.storage.value of confluence::api::get-page-by-id with get-draft and body-format storage"
  ),
});

/** Refuses a call that puts out a stored text nobody was shown, or nobody could read. */
export const storedSaid =
  (
    needed: (given: Given) => boolean = () => true,
    goesOut: (given: Given) => boolean = needed
  ): Check =>
  (given) => {
    if (!needed(given)) {
      return;
    }
    const held = storedIn(given);
    if (held === undefined) {
      return "names.stored has to be the text it holds, which this call puts out or replaces";
    }
    const said = readStorage(held);
    return goesOut(given) && "problem" in said
      ? `the text it holds: ${said.problem}`
      : undefined;
  };

/** The stored text in a line and everyone it tells, whole; its length when the call replaces it. */
export const withStored = (call: LineOf<string>, goesOut: boolean) => {
  const held = storedIn(call.given);
  if (held === undefined) {
    return "";
  }
  if (!goesOut) {
    return `, in place of the ${held.length} characters it holds`;
  }
  const people = call.names("mentioned");
  const ids = mentionedIn(call.given);
  const label = call.counted ? "with its text" : "with the text it holds";
  const said = storageText(label)(held, {
    ...call,
    // A call that sends the text itself has everyone in it among its own people.
    called: (id) => people[ids.indexOf(id)] ?? call.called(id),
  });
  const anyone = people.filter((name) => name === ANYONE);
  const others = people.length - anyone.length;
  const everyone = call.counted
    ? numbers(others, 0, anyone)
    : wholeList(people);
  return `, ${said ?? ""}${people.length === 0 ? "" : `, naming ${everyone}`}`;
};
