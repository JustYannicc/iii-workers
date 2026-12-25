// The texts a call sends, which Confluence takes as strings: its storage format, or Atlassian's
// document format written as JSON. The person reads what they say, and by name what a line cannot
// show of them; whoever they mention is counted among the call's people. One that cannot be read at
// all, or mentions somebody nobody could name, is refused.
import { cut, listAt, textAt, textsAt, valueAt } from "atlassian";
import type { Given, Show } from "atlassian";
import { Option, Predicate, Schema } from "effect";

import { documentSays } from "./document-says.ts";
import type { Said } from "./document-says.ts";
import { formattingOf, formattingOfDocument } from "./formatting.ts";
import { asEntry, fromEntries, holdsSaid } from "./holds-said.ts";
import { isAnyone } from "./lists.ts";
import { heldIn, peopleIn } from "./storage-holds.ts";
import { storageSays } from "./storage-says.ts";
import { storageTree } from "./storage-tree.ts";
import type { Problem } from "./storage-tree.ts";
import { textToStorage } from "./storage.ts";

type Value = Schema.Json | undefined;

const isRecord = (value: Value): value is Schema.JsonObject =>
  Predicate.isObject(value);
const asDocument = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.JsonObject)
);

const asItIs = (accountId: string) => accountId;

/** What a storage-format text says, and holds beside its words. */
export const readStorage = (
  storage: string,
  called: (id: string) => string = asItIs
): Said | Problem => {
  const tree = storageTree(storage);
  if ("problem" in tree) {
    return tree;
  }
  const people = peopleIn(tree);
  if ("problem" in people) {
    return people;
  }
  const { pictures, unknown, words } = storageSays(tree, called);
  return { holds: heldIn(tree, unknown), people, pictures, words };
};

/**
 * What a page's text holds as it stands, as a call hands it back under `names.holds`; undefined when
 * it cannot be read. Whom it mentions does not matter here: they are told of nothing by a text that
 * is there already.
 */
export const holdsOf = (storage: string): readonly string[] | undefined => {
  const tree = storageTree(storage);
  return "problem" in tree
    ? undefined
    : heldIn(tree, storageSays(tree, asItIs).unknown).map(asEntry);
};

/** What a text of a call says; without `called`, before its people's names are known. */
export const bodySays = (
  body: Value,
  called?: (id: string) => string
): Said | Problem => {
  const value = textAt(body, "value");
  if (
    !isRecord(body) ||
    value === undefined ||
    Object.keys(body).some((key) => key !== "representation" && key !== "value")
  ) {
    return { problem: "has to be one text: { representation, value }" };
  }
  const representation = textAt(body, "representation");
  if (representation === "storage") {
    return readStorage(value, called);
  }
  if (representation !== "atlas_doc_format") {
    return { problem: "is taken as storage or atlas_doc_format only" };
  }
  return Option.match(asDocument(value), {
    onNone: () => ({ problem: "is no document written as JSON" }),
    onSome: (document) => documentSays(document, called),
  });
};

/** The name a call carries what its page holds now under, for its text to be held against. */
export const HOLDS = "holds";

/** A text in one of Confluence's formats, for a line; `changes` a page, whose text it replaces. */
export const bodyText =
  (label: string, changes = false): Show =>
  (value, { called, most, names }) => {
    const said = bodySays(value, called);
    const before = changes ? fromEntries(names(HOLDS)) : [];
    if ("problem" in said || before === undefined) {
      return;
    }
    const { holds, pictures, words } = said;
    return [
      `${label} ${cut(words, most)}`,
      ...(pictures === 0
        ? []
        : [
            `with ${pictures} ${pictures === 1 ? "picture" : "pictures"} unseen here`,
          ]),
      ...holdsSaid(holds, most, changes ? before : undefined),
    ].join(", ");
  };

/** A storage-format text that stands alone, for a line. */
export const storageText =
  (label: string, changes = false): Show =>
  (value, call) =>
    Predicate.isString(value)
      ? bodyText(label, changes)({ representation: "storage", value }, call)
      : undefined;

/** A plain text as it goes out, blank lines and all: what is dropped on the way does not show. */
export const plainText =
  (label: string, changes = false): Show =>
  (value, call) =>
    Predicate.isString(value)
      ? storageText(label, changes)(textToStorage(value), call)
      : undefined;

/** What a text of a call has beside paragraphs; undefined for one that cannot be read. */
export const formattingIn = (body: Value): readonly string[] | undefined => {
  const value = textAt(body, "value") ?? "";
  return textAt(body, "representation") === "storage"
    ? formattingOf(value)
    : Option.getOrUndefined(
        Option.map(asDocument(value), formattingOfDocument)
      );
};

/** Why the text at `path` is refused; undefined when it can be read, or is not there. */
export const badText =
  (path: string, representation?: "storage") =>
  (given: Given): string | undefined => {
    const value = valueAt(given, ...path.split("."));
    if (value === undefined) {
      return;
    }
    const said = bodySays(
      representation === undefined ? value : { representation, value }
    );
    if ("problem" in said) {
      return `${path}: ${said.problem}`;
    }
    return fromEntries(textsAt(given, "names", HOLDS)) === undefined
      ? `names.${HOLDS} is what confluence::pages::get or confluence::blogposts::get answers as holds`
      : undefined;
  };

/** The texts of a call that can mention somebody: a page's or a comment's, a space's, a text alone. */
const textsOf = (call: Given): readonly Schema.Json[] => {
  const { storage } = call;
  const body = valueAt(call, "body", "body");
  const isOnly = (field: string) =>
    isRecord(body) && Object.keys(body).every((key) => key === field);
  return [
    // What blacks out passages names their places there, and no words.
    ...(isOnly("redactions")
      ? []
      : [isOnly("storage") ? valueAt(body, "storage") : body]),
    storage === undefined
      ? undefined
      : { representation: "storage", value: storage },
  ].filter((text) => text !== undefined);
};

const userIn = (whom: Value, type: string, id: string) =>
  textAt(whom, type)?.toLowerCase() === "user" && !isAnyone(textAt(whom, id))
    ? (textAt(whom, id) ?? [])
    : [];

/**
 * Whom a call names where the shared package does not look: in Confluence's texts, and as somebody
 * who is let in or taken off, whose id stands under a name of its own. Undefined when one of the
 * texts cannot be read: whom it mentions is then unknown, not nobody.
 */
export const mentions = (call: Given): readonly string[] | undefined => {
  const mentioned: string[] = [];
  for (const text of textsOf(call)) {
    const said = bodySays(text);
    if ("problem" in said) {
      return;
    }
    mentioned.push(...said.people);
  }
  return [
    ...mentioned,
    ...listAt(call, "body", "permissions").flatMap((permission) =>
      listAt(permission, "principals").flatMap((principal) =>
        userIn(principal, "principalType", "principalId")
      )
    ),
    ...listAt(call, "body").flatMap((assignment) =>
      userIn(valueAt(assignment, "principal"), "principalType", "principalId")
    ),
    ...[userIn(call, "principal-type", "principal-id")].flat(),
    ...[userIn(valueAt(call, "body", "subject"), "type", "identifier")].flat(),
  ];
};
