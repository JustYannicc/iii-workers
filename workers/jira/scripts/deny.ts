// Writes Jira's part of agent-guard's default deny list: the person's own click on a page, and from
// src/marks.ts every function marked "administers". No agent ever calls either. The rest of the list
// stays as it is.
// tests/permissions.test.ts fails when one is missing.
//   pnpm --filter jira deny
import { readFileSync, writeFileSync } from "node:fs";

import { Schema } from "effect";

import { changeItem, listClicks } from "../src/contracts/items-click.ts";
import { marks } from "../src/marks.ts";

const LIST = new URL(
  "../../agent-guard/src/default-deny.json",
  import.meta.url
);
const Entry = Schema.Struct({ glob: Schema.String, why: Schema.String });
const Entries = Schema.fromJsonString(Schema.Array(Entry));

/** The click on a page, which asks for no approval. */
const CLICK = {
  glob: changeItem.id,
  why: "A person's own click on the issues page: it moves, changes and comments without an approval. It answers only a page of the console anyway; an agent calls the function itself, which asks.",
};

/** What was changed that way. */
const CLICKS = {
  glob: listClicks.id,
  why: "What the person changed by their own clicks on the issues page, for their own eyes there.",
};

/** What administers, in order. */
export const denied = () =>
  Object.entries(marks)
    .flatMap(([key, mark]) =>
      mark.mark === "administers"
        ? [{ glob: `jira::${key}`, why: `${mark.why} It always refuses.` }]
        : []
    )
    .toSorted((one, other) => (one.glob < other.glob ? -1 : 1));

/** All of Jira's entries, as the list holds them. */
export const listed = () => [CLICK, CLICKS, ...denied()];

/** The list as it is. */
export const denyList = () =>
  Schema.decodeUnknownSync(Entries)(readFileSync(LIST, "utf-8"));

const asText = ({ glob, why }: typeof Entry.Type) =>
  `  {\n    "glob": ${JSON.stringify(glob)},\n    "why": ${JSON.stringify(why)}\n  }`;

/** An entry of Jira's as the list holds one, with the comma before it. */
const OURS =
  /,\n {2}\{\n {4}"glob": "jira::[^\n]*\n {4}"why": [^\n]*\n {2}\}/gu;

/** The list's text with Jira's entries at its end and nobody else's line touched. */
export const withDenied = (text: string) =>
  `${text.replaceAll(OURS, "").replace(/\n\]\n$/u, "")},\n${listed().map(asText).join(",\n")}\n]\n`;

if (import.meta.main) {
  writeFileSync(LIST, withDenied(readFileSync(LIST, "utf-8")));
}
