// The contract of proposing edits, and the line the person approving them reads.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
import { Option, Schema } from "effect";
import { asking } from "google-suite/asking";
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
    return (
      (kinds.length === 1 && kinds.every((kind) => suggested.has(kind))) ||
      `each request has one key, one of ${SUGGESTED.join(", ")}`
    );
  })
);

const Worded = Schema.Struct({
  containsText: Schema.optionalKey(
    Schema.Struct({ text: Schema.optionalKey(Schema.String) })
  ),
  replaceText: Schema.optionalKey(Schema.String),
  richLinkProperties: Schema.optionalKey(
    Schema.Struct({ uri: Schema.optionalKey(Schema.String) })
  ),
  text: Schema.optionalKey(Schema.String),
  uri: Schema.optionalKey(Schema.String),
});
const decodeWorded = Schema.decodeUnknownOption(Worded);
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));

/** What is left of a request beside its words, such as where it goes: cut where it can be seen. */
const besides = (asked: Schema.Json, most: number) => {
  if (!isObject(asked)) {
    return "";
  }
  const rest = Object.fromEntries(
    Object.entries(asked).filter(
      ([key, value]) =>
        !["replaceText", "richLinkProperties", "text", "uri"].includes(key) &&
        !(
          key === "containsText" &&
          isObject(value) &&
          Object.keys(value).every((each) => each === "text")
        )
    )
  );
  return Object.keys(rest).length === 0
    ? ""
    : quoted(JSON.stringify(rest), most).replaceAll('\\"', "'");
};

/** A request as its kind, with what it looks for, writes or links to, and then its other fields. */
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
        said.uri,
        said.richLinkProperties?.uri,
      ].flatMap((each) => (each === undefined ? [] : [quoted(each, most)]));
      return [kind, words.join(" → "), besides(asked, most)]
        .filter((each) => each !== "")
        .join(" ");
    })
    .join("+");

const edits = (count: number) => (count === 1 ? "1 edit" : `${count} edits`);

/** The edits, as many as the line shows, and how many more the call has. */
export const suggestionLine = (input: {
  readonly account?: string;
  readonly document_title: string;
  readonly requests: readonly Readonly<Record<string, Schema.Json>>[];
}) => {
  const { requests } = input;
  const lineOf = (shown: number) =>
    fitted(
      (most) =>
        `Suggest ${edits(requests.length)} in the Google Doc ${whole(input.document_title)}, whose owner Google may email: ${[
          ...requests.slice(0, shown).map((each) => inWords(each, most)),
          ...(shown === requests.length
            ? []
            : [`${requests.length - shown} more in the call`]),
        ].join(", ")}`,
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
      "Proposes edits to a Google Doc as suggestions, as in Suggesting mode, for its editors to accept or reject; all or none. Google may email the document's owner. Requests are Google's own, such as { insertText: { text, location: { index } } }. See developers.google.com/workspace/docs/api/reference/rest/v1/documents/request.",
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
    }),
    line: suggestionLine,
    output: Edited,
  });
