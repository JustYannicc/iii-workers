// A text Confluence holds and a call puts before others without sending it: a draft published as it
// stands, a page brought back from the trash. The call carries it as it was read, the line says its
// words and everyone it mentions, who are told at that moment, and both are held to what is there.
import { one, several, textAt, wholeList } from "atlassian";
import type { Given, LineOf } from "atlassian";
import { Effect, Schema } from "effect";

import type { Check } from "../lacks.ts";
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

/** The stored text a call carries. */
export const storedIn = (given: Given) => textAt(given, "names", "stored");

const mentionedIn = (given: Given): readonly string[] => {
  const said = readStorage(storedIn(given) ?? "");
  return "problem" in said ? [] : said.people;
};

const names = (
  read: (given: Given, at: Site) => ReturnType<typeof textNow>,
  needed: (given: Given) => boolean,
  goesOut: (given: Given) => boolean,
  from: string
): Readonly<Record<"mentioned" | "stored", Reads>> => ({
  mentioned: several<Site, Fails, Needs>({
    count: (given) => (goesOut(given) ? mentionedIn(given).length : 0),
    description:
      "The name of everyone names.stored mentions, each once, in its order; left out when it mentions nobody, or when the call replaces that text.",
    of: [],
    read: (given, at) =>
      Effect.all(mentionedIn(given).map((id) => personName(at, id))).pipe(
        Effect.map(all)
      ),
  }),
  stored: one<Site, Fails, Needs>({
    description: `The text it holds, ${from}: needed when the call publishes that text or brings it back, since the person reads it first, and when it gives a draft another text, since a draft has no versions to tell a change by.`,
    of: [],
    read,
    when: needed,
  }),
});

/** The text of what a call changes, where `needed` says so; `goesOut` when it is put out as it stands. */
export const storedNames = (
  kind: Written,
  needed: (given: Given) => boolean,
  goesOut: (given: Given) => boolean
) =>
  names(
    (given, at) => textNow(at, kind, idAt(given, "id")),
    needed,
    goesOut,
    `as confluence::${kind === "page" ? "pages" : "blogposts"}::get answers it under storage`
  );

/** The text of the draft a call publishes, which can stand beside a published page. */
export const storedDraft = (field: string) =>
  names(
    (given, at) => textNow(at, "page", idAt(given, field), DRAFT),
    () => true,
    () => true,
    "body.storage.value of confluence::api::get-page-by-id with get-draft and body-format storage"
  );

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
    const stored = storedIn(given);
    if (stored === undefined) {
      return "names.stored has to be the text it holds, which this call puts out or replaces";
    }
    const said = readStorage(stored);
    return goesOut(given) && "problem" in said
      ? `the text it holds: ${said.problem}`
      : undefined;
  };

/** The stored text in a line and everyone it tells, whole; its length when the call replaces it. */
export const withStored = (call: LineOf<string>, goesOut: boolean) => {
  const stored = storedIn(call.given);
  if (stored === undefined) {
    return "";
  }
  if (!goesOut) {
    return `, in place of the ${stored.length} characters it holds`;
  }
  const people = call.names("mentioned");
  const ids = mentionedIn(call.given);
  const said = storageText("with the text it holds")(stored, {
    ...call,
    // The same reader found the ids and meets them here, so each has its name.
    called: (id) => people[ids.indexOf(id)] ?? id,
  });
  return `, ${said ?? ""}${people.length === 0 ? "" : `, naming ${wholeList(people)}`}`;
};
