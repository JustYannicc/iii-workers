// How a page or a post looks at its top: its title emoji, its header image and its width. Confluence
// keeps each as a property anybody who may edit can write, in a form it does not document; the keys and
// values are those its editor writes. Every other property belongs to an app, and is refused by its key.
// https://jira.atlassian.com/browse/CONFCLOUD-79912
// https://community.developer.atlassian.com/t/how-to-get-the-cover-picture-url/56469
// https://community.developer.atlassian.com/t/make-layout-full-width-when-creating-page/40461
import { exact, one, textAt, valueAt, whole, words } from "atlassian";
import type { Given, LineOf } from "atlassian";
import { Effect, Option, Predicate, Schema } from "effect";

import { kept } from "../before.ts";
import { firstOf, lacks } from "../lacks.ts";
import type { Check } from "../lacks.ts";
import { asks, idAt, known, maybe, text } from "../names/reads.ts";
import type { Fails, Needs, Reads, Site } from "../names/reads.ts";
import type { Written } from "../names/stored.ts";
import { PLACES, read, titled } from "../names/things.ts";
import { service } from "../service.ts";
import { hasOnly } from "../shows.ts";
import { the } from "./pages.ts";
import type { ConfluenceMarks } from "./refusing.ts";

type Value = Schema.Json | undefined;
/** A value in words, `picture` being what a file is called; undefined for one nobody could say. */
type Said = (value: Value, picture: string) => string | undefined;

const CODES = /^[0-9a-f]{2,6}(?:-[0-9a-f]{2,6}){0,9}$/u;
const EMOJI = /^(?:\p{Emoji}|\u200D|\uFE0F)+$/u;
const LAST_CHARACTER = 0x10_ff_ff;
/** Standard emoji only, which Confluence keeps by their characters' numbers: `1f3e0`. */
const emoji: Said = (value) => {
  if (!Predicate.isString(value) || !CODES.test(value)) {
    return;
  }
  const codes = value.split("-").map((code) => Number.parseInt(code, 16));
  if (codes.some((code) => code > LAST_CHARACTER)) {
    return;
  }
  const shown = String.fromCodePoint(...codes);
  return EMOJI.test(shown) ? `${shown} (${value})` : undefined;
};

const WIDTHS = new Map([
  ["default", "narrow (default)"],
  ["fixed-width", "narrow (fixed-width)"],
  ["full-width", "as wide as the window (full-width)"],
]);
const width: Said = (value) =>
  Predicate.isString(value) ? WIDTHS.get(value) : undefined;

const FILE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
/** The one site Confluence takes pictures from; any other would learn who opens the page. */
const PICTURES = "https://images.unsplash.com/";
const WHOLE = 100;
const fromJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.JsonObject)
);
/** The picture of a header: a file's id or an address, and how far down it is cut. */
const pictureOf = (value: Value) => {
  const held = Predicate.isString(value)
    ? Option.getOrUndefined(fromJson(value))
    : value;
  const id = textAt(held, "id");
  const position = valueAt(held, "position");
  return hasOnly(held, ["id", "position"]) &&
    id !== undefined &&
    (FILE.test(id) || (id.startsWith(PICTURES) && URL.canParse(id))) &&
    (position === undefined ||
      (Predicate.isNumber(position) && position >= 0 && position <= WHOLE))
    ? { id, position: textAt(held, "position") }
    : undefined;
};
const header: Said = (value, picture) => {
  const held = pictureOf(value);
  if (held === undefined) {
    return;
  }
  const { id, position } = held;
  return `${FILE.test(id) ? `the file ${whole(picture)}` : whole(id)}${position === undefined ? "" : `, ${position}% down`}`;
};

/** What can be changed here, by the key Confluence keeps it under; each has one for the open draft. */
const LOOKS: ReadonlyMap<
  string,
  { readonly said: Said; readonly what: string }
> = new Map([
  ["content-appearance", { said: width, what: "width" }],
  ["cover-picture-id", { said: header, what: "header image" }],
  ["emoji-title", { said: emoji, what: "title emoji" }],
]);
const KEY = /^(?<look>[a-z-]+)-(?<of>draft|published)$/u;
const lookOf = (key: string | undefined) => {
  const parts = KEY.exec(key ?? "")?.groups;
  const look = LOOKS.get(parts?.look ?? "");
  return look === undefined
    ? undefined
    : { ...look, isDraft: parts?.of === "draft" };
};
const KEYS = [...LOOKS.keys()].map((look) => `${look}-published`).join(", ");
const aLook =
  (path: string): Check =>
  (given) => {
    const key = idAt(given, path);
    return lookOf(key) === undefined
      ? `${path} is taken as ${KEYS} only, or the same with draft: ${key === "" ? "any other" : whole(key.slice(0, 60))} belongs to an app, and no line can say what follows`
      : undefined;
  };
const aValue: Check = (given) =>
  lookOf(textAt(given, "body", "key"))?.said(
    valueAt(given, "body", "value"),
    ""
  ) === undefined
    ? "body.value has to be what Confluence's editor writes there: an emoji as 1f3e0; full-width, fixed-width or default; or { id, position } of a file on the page or a picture from images.unsplash.com"
    : undefined;

const isFile = (given: Given) =>
  FILE.test(pictureOf(valueAt(given, "body", "value"))?.id ?? "");

const Files = Schema.Struct({
  results: maybe(Schema.Array(Schema.Struct({ fileId: text, title: text }))),
});
const MOST = 250;

const looksOf = (
  kind: Written,
  what: string,
  word: string
): ConfluenceMarks => {
  const id = `${word}-id`;
  const names = titled(read(kind, id), [id]);
  const place = PLACES[kind];
  const picture: Reads = one<Site, Fails, Needs>({
    description:
      "What the file of a header image is called: title of the one with that fileId among the files of the page. Left out for anything else.",
    of: ["body.value.id"],
    read: (given, at) =>
      at
        .send({
          method: "GET",
          params: { id: idAt(given, id), place },
          path: `${at.v2}/{place}/{id}/attachments`,
          query: { limit: MOST },
        })
        .pipe(
          service.as(Files),
          Effect.map(({ results }) =>
            known(
              results?.find(
                ({ fileId }) =>
                  fileId === pictureOf(valueAt(given, "body", "value"))?.id
              )?.title
            )
          )
        ),
    when: isFile,
  });
  const propertyNow = (at: Site, given: Given) =>
    at.send({
      method: "GET",
      params: {
        id: idAt(given, id),
        place,
        property: idAt(given, "property-id"),
      },
      path: `${at.v2}/{place}/{id}/properties/{property}`,
    });
  const property: Reads = one<Site, Fails, Needs>({
    description: `The key of the property, as confluence::api::get-${kind === "page" ? "page" : "blogpost"}-content-properties-by-id answers it.`,
    of: ["property-id"],
    read: (given, at) =>
      propertyNow(at, given).pipe(
        service.as(Schema.Struct({ key: text })),
        Effect.map(({ key }) => known(key))
      ),
  });
  const ofIt = (
    call: Pick<LineOf<"space" | "title">, "most" | "name">,
    key: string
  ) => {
    const look = lookOf(key);
    return `the ${look?.what ?? ""} of ${the(look?.isDraft === true ? `open draft of the ${what}` : what, call)}`;
  };
  const changes = (
    call: Pick<
      LineOf<"picture" | "space" | "title">,
      "given" | "most" | "name" | "text"
    >
  ) => {
    const key = call.text("body.key");
    const said = lookOf(key)?.said(
      valueAt(call.given, "body", "value"),
      call.name("picture")
    );
    return `Change ${ofIt(call, key)}, for everyone who reads it, to ${said ?? ""}`;
  };
  const before = kept(propertyNow, ["key", "value", "version"]);
  const why = "Everyone who reads the page sees it.";
  return {
    [`api::create-${word}-property`]: {
      asks: asks({
        names: { ...names, picture },
        said: ["body.key", "body.value", id],
        says: changes,
      }),
      mark: "sends",
      refusedFor: firstOf(aLook("body.key"), aValue),
      why,
    },
    [`api::delete-${word}-property-by-id`]: {
      asks: asks({
        names: { ...names, property },
        said: [id, "property-id"],
        says: (call) =>
          `Take ${ofIt(call, call.name("property"))} away, for everyone who reads it`,
      }),
      before,
      mark: "sends",
      refusedFor: aLook("names.property"),
      why,
    },
    [`api::update-${word}-property-by-id`]: {
      asks: asks<"picture" | "property" | "space" | "title">({
        also: {
          "body.version.message": words("noting"),
          "body.version.number": exact("as version"),
        },
        names: { ...names, picture, property },
        said: ["body.key", "body.value", id, "property-id"],
        says: changes,
      }),
      before,
      mark: "sends",
      refusedFor: firstOf(
        aLook("body.key"),
        (given) =>
          textAt(given, "names", "property") === textAt(given, "body", "key")
            ? undefined
            : "body.key has to be the key the property has, names.property",
        aValue,
        lacks("body.version.number", "has to be one more than its version now")
      ),
      why,
    },
  };
};

export const looks: ConfluenceMarks = {
  ...looksOf("blog-post", "blog post", "blogpost"),
  ...looksOf("page", "page", "page"),
};
