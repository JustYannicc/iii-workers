// The contract of proposing edits, and the line the person approving them reads.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
import { Option, Schema } from "effect";
import { askingWithTotals } from "google-suite/asking";
import { resets } from "google-suite/fields";
import { between } from "google-suite/words";
import {
  address,
  approvalLine,
  count,
  cut,
  elseTotals,
  exact,
  isOddAddress,
  joined,
  line,
  named,
  nothing,
  own,
} from "person-approval/line";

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

/** Whether there is anything in it, for what only an address was taken from. */
const isEmpty = (held: Schema.Json) =>
  isObject(held) && Object.keys(held).length === 0;

/** The same without them, and without what held nothing else. */
const withoutAddresses = (asked: Schema.Json): Schema.Json => {
  if (isList(asked)) {
    return asked.map(withoutAddresses);
  }
  return isObject(asked)
    ? Object.fromEntries(
        Object.entries(asked).flatMap(([key, held]) => {
          const rest = withoutAddresses(held);
          return ADDRESSES.has(key) || (isEmpty(rest) && !isEmpty(held))
            ? []
            : [[key, rest] as const];
        })
      )
    : asked;
};

/** Only signs of a keyboard, and no @. */
const PLAIN = /^[!-?A-~]*$/u;
/** A place in the document, a telephone number and such, with no web address behind it: no host to judge. */
const NO_HOST =
  /^(?:#|(?!https?:|ftp:|wss?:|mailto:)[a-z][a-z\d+-]*:(?!.*\/\/))/iu;

/** Where a link leads, whole, with what is odd about it. */
const leading = (link: string) => {
  if (PLAIN.test(link) && NO_HOST.test(link)) {
    return exact(link);
  }
  // Behind its ? a mail link has the subject and such, which is no part of the address.
  const [mail = link] = /^mailto:[^?]*/iu.exec(link) ?? [];
  const rest = link.slice(mail.length);
  if (rest === "") {
    return address(link);
  }
  return isOddAddress(mail)
    ? line`${address(mail)} with ${exact(rest)}`
    : exact(link);
};

/** Two may differ only at their ends, so each is said whole, those of edits not shown too. */
const leadingTo = (requests: readonly Schema.Json[]) => {
  const addresses = [...new Set(addressesIn(requests))].map(leading);
  return addresses.length === 0
    ? nothing
    : line`. With the address${addresses.length === 1 ? nothing : line`es`} ${joined(addresses)}`;
};

/** What is left of a request beside its words, such as where it goes. */
const besides = (asked: Schema.Json): readonly string[] => {
  if (!isObject(asked)) {
    return [];
  }
  const rest = withoutAddresses(
    Object.fromEntries(
      Object.entries(asked).filter(
        ([key, value]) =>
          !["replaceText", "text", "uri"].includes(key) &&
          !(
            key === "containsText" &&
            isObject(value) &&
            Object.keys(value).every((each) => each === "text")
          )
      )
    )
  );
  return isEmpty(rest) ? [] : [JSON.stringify(rest).replaceAll('"', "'")];
};

/** A request as its kind, what it looks for or writes, and its other fields. */
const partsOf = (request: Readonly<Record<string, Schema.Json>>) => {
  const kind = SUGGESTED.find((each) => Object.hasOwn(request, each));
  const asked = kind === undefined ? null : (request[kind] ?? null);
  const { containsText, replaceText, text } = Option.getOrElse(
    decodeWorded(asked),
    (): typeof Worded.Type => ({})
  );
  return {
    kind,
    rest: besides(asked),
    takesOut: replaceText === "",
    words: [containsText?.text, replaceText, text].flatMap((each) =>
      each === undefined ? [] : [each]
    ),
  };
};
type Edit = ReturnType<typeof partsOf>;

const inWords = ({ kind, rest, words }: Edit) =>
  between(
    [
      kind === undefined ? nothing : own(kind),
      ...(words.length === 0 ? [] : [between(words.map(cut), line` → `)]),
      ...rest.map(cut),
    ],
    line` `
  );

/** The same as one text, for a call with too many of them to say each in the line. */
const asName = ({ kind, rest, words }: Edit) =>
  [kind ?? "", words.join(" → "), ...rest]
    .filter((each) => each !== "")
    .join(" ");

/** A replacement by nothing takes its text out too; what takes only bullets off leaves the text. */
const isDeletion = ({ kind, takesOut }: Edit) =>
  takesOut ||
  (kind?.startsWith("delete") === true && kind !== "deleteParagraphBullets");

/** Every edit, or, where they do not fit, how many there are, deletions first; and all that it resets. */
export const suggestionLine = (input: {
  readonly account?: string;
  readonly document_title: string;
  readonly requests: readonly Readonly<Record<string, Schema.Json>>[];
}) => {
  const { requests } = input;
  const actsFor = { account: input.account };
  const where = line`in the Google Doc ${exact(input.document_title)}, whose owner Google may email`;
  const edits = requests.map(partsOf);
  const reset = resetBy(requests);
  // A call whose mask is not taken is refused before its line matters.
  const back = isText(reset) ? [] : [...reset];
  const resetting =
    back.length === 0
      ? nothing
      : line`. RESETS to the default ${joined(back.map(([field, many]) => line`${exact(field)}${many === 1 ? nothing : line` in ${many} edits`}`))}`;
  // Whatever else the line has no room for, this stands in it.
  const follows = line`${resetting}${leadingTo(requests)}`;
  return elseTotals(
    approvalLine(
      line`Suggest ${count(edits.length, "edit")} ${where}: ${joined(edits.map(inWords))}${follows}`,
      actsFor
    ),
    {
      actsFor,
      always: line`Suggest them ${where}${follows}`,
      parts: [
        named(edits.filter(isDeletion).map(asName), "deletion"),
        named(
          edits.filter((edit) => !isDeletion(edit)).map(asName),
          edits.some(isDeletion) ? "other edit" : "edit"
        ),
      ],
    }
  );
};

/** The edits of a suggestion as Google spells them, as google-docs::documents::batch-update takes. */
export const { contract: createSuggestion, describe: describeSuggestion } =
  askingWithTotals({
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
