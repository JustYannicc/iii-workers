// The contract of proposing edits, and the line the person approving them reads.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
import { Option, Schema } from "effect";
import { asking } from "google-suite/asking";
import { resets } from "google-suite/fields";
import { fitted, isShown, quoted, whole } from "google-suite/words";

import {
  account,
  documentId,
  documentTitle,
  Edited,
  Failure,
  requiredRevisionId,
  TabNotFound,
} from "./fields.ts";
import { resetBy, saysResets, whyNotRequest } from "./google-fields.ts";

/**
 * What can be suggested: the requests this worker's own content and formatting edits send. Not a
 * comment, an assignee or a person's chip, which reach people by themselves, nor deciding on what
 * others suggested.
 */
export const SUGGESTED = [
  "createFootnote",
  "createParagraphBullets",
  "deleteContentRange",
  "deleteParagraphBullets",
  "deleteTableColumn",
  "deleteTableRow",
  "insertDate",
  "insertDropdown",
  "insertInlineImage",
  "insertPageBreak",
  "insertRichLink",
  "insertSectionBreak",
  "insertTable",
  "insertTableColumn",
  "insertTableRow",
  "insertText",
  "mergeTableCells",
  "pinTableHeaderRows",
  "replaceAllText",
  "replaceNamedRangeContent",
  "unmergeTableCells",
  "updateDropdownProperties",
  "updateParagraphStyle",
  "updateTableCellStyle",
  "updateTableRowStyle",
  "updateTextStyle",
] as const;
const suggested: ReadonlySet<string> = new Set(SUGGESTED);

const SuggestedRequest = Schema.Record(Schema.String, Schema.Json).check(
  Schema.makeFilter((request) => {
    const kinds = Object.keys(request);
    if (kinds.length !== 1 || !kinds.every((kind) => suggested.has(kind))) {
      return `each request has one key, one of ${SUGGESTED.join(", ")}`;
    }
    return whyNotRequest(request) ?? true;
  })
);

const Worded = Schema.Struct({
  containsText: Schema.optionalKey(
    Schema.Struct({ text: Schema.optionalKey(Schema.String) })
  ),
  replaceText: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
});
const decodeWorded = Schema.decodeUnknownOption(Worded);
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isList = Schema.is(Schema.Array(Schema.Json));
const isText = Schema.is(Schema.String);

/** Where Google keeps an address that a link opens or an image comes from. */
const ADDRESSES: ReadonlySet<string> = new Set(["uri", "url"]);

/** Every address in a request, at any depth. */
const addressesIn = (asked: Schema.Json): readonly string[] => {
  if (isList(asked)) {
    return asked.flatMap(addressesIn);
  }
  return isObject(asked)
    ? Object.entries(asked).flatMap(([key, held]) =>
        ADDRESSES.has(key) && isText(held) ? [held] : addressesIn(held)
      )
    : [];
};

/** The same without them. */
const withoutAddresses = (asked: Schema.Json): Schema.Json => {
  if (isList(asked)) {
    return asked.map(withoutAddresses);
  }
  return isObject(asked)
    ? Object.fromEntries(
        Object.entries(asked).flatMap(([key, held]) =>
          ADDRESSES.has(key) ? [] : [[key, withoutAddresses(held)] as const]
        )
      )
    : asked;
};

/** Two may differ only at their ends, so each is said whole, those of edits not shown too. */
const leadingTo = (requests: readonly Schema.Json[]) => {
  const addresses = [...new Set(addressesIn(requests))].map(whole);
  return addresses.length === 0
    ? ""
    : `. With the address${addresses.length === 1 ? "" : "es"} ${addresses.join(", ")}`;
};

/** What is left of a request beside its words, such as where it goes: cut where it can be seen. */
const besides = (asked: Schema.Json, most: number) => {
  if (!isObject(asked)) {
    return "";
  }
  const rest = Object.fromEntries(
    Object.entries(asked).filter(
      ([key, value]) =>
        !["replaceText", "text", "uri"].includes(key) &&
        !(
          key === "containsText" &&
          isObject(value) &&
          Object.keys(value).every((each) => each === "text")
        )
    )
  );
  return Object.keys(rest).length === 0
    ? ""
    : quoted(JSON.stringify(withoutAddresses(rest)), most).replaceAll(
        '\\"',
        "'"
      );
};

/** A request as its kind, with what it looks for or writes, and then its other fields. */
const inWords = (
  request: Readonly<Record<string, Schema.Json>>,
  most: number
) =>
  Object.entries(request)
    .map(([kind, asked]) => {
      const said = Option.getOrElse(
        decodeWorded(asked),
        (): typeof Worded.Type => ({})
      );
      const words = [
        said.containsText?.text,
        said.replaceText,
        said.text,
      ].flatMap((each) => (each === undefined ? [] : [quoted(each, most)]));
      return [kind, words.join(" → "), besides(asked, most)]
        .filter((each) => each !== "")
        .join(" ");
    })
    .join("+");

const edits = (count: number) => (count === 1 ? "1 edit" : `${count} edits`);

/** The edits, as many as the line shows, how many more the call has, and all that it resets. */
export const suggestionLine = (input: {
  readonly account?: string;
  readonly document_title: string;
  readonly requests: readonly Readonly<Record<string, Schema.Json>>[];
}) => {
  const { requests } = input;
  const reset = resetBy(requests);
  // A call whose mask is not taken is refused before its line matters.
  const back = isText(reset) ? [] : [...reset];
  const resetting =
    back.length === 0
      ? ""
      : `. RESETS to the default ${back.map(([field, many]) => `${whole(field)}${many === 1 ? "" : ` in ${many} edits`}`).join(", ")}`;
  const lineOf = (shown: number) =>
    fitted(
      (most) =>
        `Suggest ${edits(requests.length)} in the Google Doc ${whole(input.document_title)}, whose owner Google may email: ${[
          ...requests.slice(0, shown).map((each) => inWords(each, most)),
          ...(shown === requests.length
            ? []
            : [`${requests.length - shown} more in the call`]),
        ].join(", ")}${resetting}${leadingTo(requests)}`,
      input.account
    );
  // Few fit at once, so a long call is not written out to its end.
  let shown = Math.min(requests.length, 12);
  while (shown > 0 && !isShown(lineOf(shown))) {
    shown -= 1;
  }
  return lineOf(shown);
};

/** The edits of a suggestion as Google spells them, as google-docs::documents::batch-update takes. */
export const { contract: createSuggestion, describe: describeSuggestion } =
  asking({
    description:
      "Proposes edits to a Google Doc as suggestions, as in Suggesting mode, for its editors to accept or reject; all or none. Those who may only view the document do not see them until one is accepted. Google may email the document's owner. Requests are Google's own, such as { insertText: { text, location: { index } } }. See developers.google.com/workspace/docs/api/reference/rest/v1/documents/request.",
    error: Schema.Union([Failure, TabNotFound]),
    id: "google-docs::suggestions::create",
    input: Schema.Struct({
      account,
      document_id: documentId,
      document_title: documentTitle,
      requests: Schema.Array(SuggestedRequest)
        .check(Schema.isMinLength(1))
        .annotate({
          description: `Google's requests, each with one key, one of ${SUGGESTED.join(", ")}.`,
        }),
      required_revision_id: requiredRevisionId,
      resets,
    }).check(saysResets),
    line: suggestionLine,
    output: Edited,
  });
