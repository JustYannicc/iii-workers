/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Google Docs in memory, for the stand-in (packages/google-suite/live/stand-in.ts): documents.get,
// documents.create and documents.batchUpdate, per account, in the shapes Google documents. A body
// is kept as text with one character for each image, page break and table, so indexes move as
// Google's do; styles and bullets are checked and counted, not drawn.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents
import { Schema } from "effect";
import type { Answer } from "signalbox-connect/testing";

import type { Fake } from "../../../packages/google-suite/live/fake.ts";

// Characters from Unicode's private use area stand for what is not text.
const IMAGE = String.fromCodePoint(0xe0_00);
const BREAK = String.fromCodePoint(0xe0_01);
const TABLE = String.fromCodePoint(0xe0_02);

interface NamedRange {
  readonly id: string;
  readonly name: string;
  start: number;
  end: number;
}
interface Doc {
  title: string;
  revision: number;
  /** The body; the character at position i has index i + 1, and it always ends in a line break. */
  text: string;
  ranges: NamedRange[];
  /** Each table's size, in the order the tables appear. */
  tables: { rows: number; columns: number }[];
  /** Each image's object id, in the order the images appear. */
  images: string[];
  styled: number;
}

// The parts of Google's requests the fake reads.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
const Tabbed = Schema.optionalKey(
  Schema.Struct({ tabId: Schema.optionalKey(Schema.String) })
);
const Place = {
  endOfSegmentLocation: Tabbed,
  location: Schema.optionalKey(
    Schema.Struct({
      index: Schema.Int,
      tabId: Schema.optionalKey(Schema.String),
    })
  ),
};
const Range = Schema.Struct({
  endIndex: Schema.Int,
  startIndex: Schema.Int,
  tabId: Schema.optionalKey(Schema.String),
});
const Styled = Schema.Struct({ fields: Schema.String, range: Range });
const ByName = {
  name: Schema.optionalKey(Schema.String),
  namedRangeId: Schema.optionalKey(Schema.String),
  namedRangeName: Schema.optionalKey(Schema.String),
};
const Request = Schema.Struct({
  createNamedRange: Schema.optionalKey(
    Schema.Struct({ name: Schema.String, range: Range })
  ),
  createParagraphBullets: Schema.optionalKey(Schema.Struct({ range: Range })),
  deleteContentRange: Schema.optionalKey(Schema.Struct({ range: Range })),
  deleteNamedRange: Schema.optionalKey(Schema.Struct(ByName)),
  insertInlineImage: Schema.optionalKey(
    Schema.Struct({ ...Place, uri: Schema.String })
  ),
  insertPageBreak: Schema.optionalKey(Schema.Struct(Place)),
  insertTable: Schema.optionalKey(
    Schema.Struct({ ...Place, columns: Schema.Int, rows: Schema.Int })
  ),
  insertText: Schema.optionalKey(
    Schema.Struct({ ...Place, text: Schema.String })
  ),
  replaceAllText: Schema.optionalKey(
    Schema.Struct({
      containsText: Schema.Struct({
        matchCase: Schema.optionalKey(Schema.Boolean),
        searchByRegex: Schema.optionalKey(Schema.Boolean),
        text: Schema.String,
      }),
      replaceText: Schema.String,
    })
  ),
  replaceNamedRangeContent: Schema.optionalKey(
    Schema.Struct({ ...ByName, text: Schema.String })
  ),
  updateParagraphStyle: Schema.optionalKey(Styled),
  updateTextStyle: Schema.optionalKey(Styled),
});
type Request = typeof Request.Type;
const Batch = Schema.Struct({
  requests: Schema.Array(Request),
  writeControl: Schema.optionalKey(
    Schema.Struct({ requiredRevisionId: Schema.optionalKey(Schema.String) })
  ),
});

class RefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RefusedError";
  }
}

let made = 0;
const blank = (title: string, text: string): Doc => ({
  images: [],
  ranges: [],
  revision: 1,
  styled: 0,
  tables: [],
  text,
  title,
});
const accounts = new Map<string, Map<string, Doc>>();
const docsOf = (account: string) => {
  const docs =
    accounts.get(account) ??
    new Map([
      [
        "welcome",
        blank(
          "Welcome",
          `Welcome\nThis is the ${account} account's first document.\n`
        ),
      ],
    ]);
  accounts.set(account, docs);
  return docs;
};

const refuse = (status: number, message: string): Answer => ({
  body: { error: { code: status, message, status: "INVALID_ARGUMENT" } },
  status,
});

const count = (text: string, mark: string, before: number) =>
  text.slice(0, before).split(mark).length - 1;

const end = (doc: Doc) => doc.text.length + 1;

/** Replace `length` characters at `index` with `insert`, moving named ranges after it. */
const splice = (doc: Doc, index: number, length: number, insert: string) => {
  const at = index - 1;
  const delta = insert.length - length;
  doc.text = doc.text.slice(0, at) + insert + doc.text.slice(at + length);
  // After the change: moved by it. Inside what was deleted: where it was.
  const move = (point: number) =>
    point >= index + length ? point + delta : Math.min(point, index);
  for (const range of doc.ranges) {
    range.start = move(range.start);
    range.end = move(range.end);
  }
  doc.ranges = doc.ranges.filter((range) => range.end > range.start);
};

const checkTab = (tabId: string | undefined) => {
  if (tabId !== undefined && tabId !== "t.0") {
    throw new RefusedError(`The tab ${tabId} does not exist.`);
  }
};

const insertAt = (
  doc: Doc,
  where: {
    readonly location?: { readonly index: number; readonly tabId?: string };
    readonly endOfSegmentLocation?: { readonly tabId?: string };
  },
  text: string
): number => {
  checkTab(where.location?.tabId ?? where.endOfSegmentLocation?.tabId);
  const index = where.location?.index ?? end(doc) - 1;
  if (index < 1 || index >= end(doc)) {
    throw new RefusedError(
      `Index ${index} must be less than the end index of the referenced segment, ${end(doc)}.`
    );
  }
  splice(doc, index, 0, text);
  return index;
};

const rangeOf = (doc: Doc, range: typeof Range.Type) => {
  checkTab(range.tabId);
  if (
    range.startIndex < 1 ||
    range.endIndex <= range.startIndex ||
    range.endIndex > end(doc)
  ) {
    throw new RefusedError(
      `Invalid range ${range.startIndex}..${range.endIndex}.`
    );
  }
  return range;
};

const replaceAll = (doc: Doc, body: NonNullable<Request["replaceAllText"]>) => {
  const { matchCase, searchByRegex, text } = body.containsText;
  const pattern = new RegExp(
    searchByRegex === true
      ? text
      : text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&"),
    matchCase === true ? "gu" : "giu"
  );
  const hits = [...doc.text.matchAll(pattern)].toReversed();
  for (const hit of hits) {
    splice(doc, hit.index + 1, hit[0].length, body.replaceText);
  }
  return hits.length === 0
    ? { replaceAllText: {} }
    : { replaceAllText: { occurrencesChanged: hits.length } };
};

const namedBy =
  (body: { name?: string; namedRangeId?: string; namedRangeName?: string }) =>
  (range: NamedRange) =>
    body.namedRangeId === undefined
      ? range.name === (body.name ?? body.namedRangeName)
      : range.id === body.namedRangeId;

const replaceNamed = (
  doc: Doc,
  body: NonNullable<Request["replaceNamedRangeContent"]>
) => {
  const hits = doc.ranges.filter(namedBy(body));
  if (body.namedRangeId !== undefined && hits.length === 0) {
    throw new RefusedError(`No named range with id ${body.namedRangeId}.`);
  }
  for (const range of hits.toReversed()) {
    const { start } = range;
    splice(doc, start, range.end - start, body.text);
    range.start = start;
    range.end = start + body.text.length;
  }
  return {};
};

const insertImage = (
  doc: Doc,
  body: NonNullable<Request["insertInlineImage"]>
) => {
  if (!/^https?:\/\//u.test(body.uri)) {
    throw new RefusedError("The image could not be retrieved.");
  }
  const index = insertAt(doc, body, IMAGE);
  made += 1;
  const objectId = `kix.image${made}`;
  doc.images.splice(count(doc.text, IMAGE, index - 1), 0, objectId);
  return { insertInlineImage: { objectId } };
};

const insertTable = (doc: Doc, body: NonNullable<Request["insertTable"]>) => {
  const index = insertAt(doc, body, `\n${TABLE}`);
  doc.tables.splice(count(doc.text, TABLE, index), 0, {
    columns: body.columns,
    rows: body.rows,
  });
  return {};
};

const deleteRange = (doc: Doc, range: typeof Range.Type) => {
  const { endIndex, startIndex } = rangeOf(doc, range);
  if (endIndex === end(doc)) {
    throw new RefusedError(
      "The range cannot include the newline character at the end of the segment."
    );
  }
  splice(doc, startIndex, endIndex - startIndex, "");
  return {};
};

const style = (
  doc: Doc,
  body: { range: typeof Range.Type; fields?: string }
) => {
  rangeOf(doc, body.range);
  if (body.fields === "") {
    throw new RefusedError("At least one field must be listed in 'fields'.");
  }
  doc.styled += 1;
  return {};
};

const createNamed = (
  doc: Doc,
  body: NonNullable<Request["createNamedRange"]>
) => {
  const { endIndex, startIndex } = rangeOf(doc, body.range);
  made += 1;
  const id = `kix.range${made}`;
  doc.ranges.push({ end: endIndex, id, name: body.name, start: startIndex });
  return { createNamedRange: { namedRangeId: id } };
};

/** One request of a batchUpdate, and its reply. */
const apply = (doc: Doc, request: Request): unknown => {
  if (request.insertText !== undefined) {
    insertAt(doc, request.insertText, request.insertText.text);
    return {};
  }
  if (request.insertPageBreak !== undefined) {
    insertAt(doc, request.insertPageBreak, `${BREAK}\n`);
    return {};
  }
  if (request.insertTable !== undefined) {
    return insertTable(doc, request.insertTable);
  }
  if (request.insertInlineImage !== undefined) {
    return insertImage(doc, request.insertInlineImage);
  }
  if (request.deleteContentRange !== undefined) {
    return deleteRange(doc, request.deleteContentRange.range);
  }
  if (request.replaceAllText !== undefined) {
    return replaceAll(doc, request.replaceAllText);
  }
  const styled =
    request.updateTextStyle ??
    request.updateParagraphStyle ??
    request.createParagraphBullets;
  if (styled !== undefined) {
    return style(doc, styled);
  }
  if (request.createNamedRange !== undefined) {
    return createNamed(doc, request.createNamedRange);
  }
  if (request.deleteNamedRange !== undefined) {
    const named = namedBy(request.deleteNamedRange);
    doc.ranges = doc.ranges.filter((range) => !named(range));
    return {};
  }
  if (request.replaceNamedRangeContent !== undefined) {
    return replaceNamed(doc, request.replaceNamedRangeContent);
  }
  throw new RefusedError(`Unknown request ${Object.keys(request).join(", ")}.`);
};

/** One paragraph's elements: runs of text, and an element for each image and page break. */
const elementsOf = (
  doc: Doc,
  line: string,
  start: number,
  seen: { images: number }
) => {
  const elements: unknown[] = [];
  let index = start;
  for (const piece of line.split(
    new RegExp(`(?<mark>[${IMAGE}${BREAK}])`, "u")
  )) {
    if (piece === IMAGE) {
      elements.push({
        endIndex: index + 1,
        inlineObjectElement: { inlineObjectId: doc.images[seen.images] },
        startIndex: index,
      });
      seen.images += 1;
    } else if (piece === BREAK) {
      elements.push({ endIndex: index + 1, pageBreak: {}, startIndex: index });
    } else if (piece !== "") {
      elements.push({
        endIndex: index + piece.length,
        startIndex: index,
        textRun: { content: piece, textStyle: {} },
      });
    }
    index += piece.length;
  }
  return elements;
};

/** The body as Google's structural elements. */
const bodyOf = (doc: Doc) => {
  const content: unknown[] = [
    { endIndex: 1, sectionBreak: { sectionStyle: {} } },
  ];
  const seen = { images: 0, tables: 0 };
  let start = 1;
  for (const line of doc.text.match(/[^\n]*\n/gu) ?? []) {
    const span = { endIndex: start + line.length, startIndex: start };
    if (line === `${TABLE}\n`) {
      const size = doc.tables[seen.tables] ?? { columns: 1, rows: 1 };
      seen.tables += 1;
      content.push({
        ...span,
        table: {
          ...size,
          tableRows: Array.from({ length: size.rows }, () => ({
            tableCells: Array.from({ length: size.columns }, () => ({
              content: [],
            })),
          })),
        },
      });
    } else {
      content.push({
        ...span,
        paragraph: {
          elements: elementsOf(doc, line, start, seen),
          paragraphStyle: { namedStyleType: "NORMAL_TEXT" },
        },
      });
    }
    start += line.length;
  }
  return { content };
};

const documentOf = (id: string, doc: Doc, tabs: boolean) => {
  const names = [...new Set(doc.ranges.map((range) => range.name))];
  const documentTab = {
    body: bodyOf(doc),
    documentStyle: { pageSize: { height: { magnitude: 792, unit: "PT" } } },
    namedRanges: Object.fromEntries(
      names.map((name) => [
        name,
        {
          name,
          namedRanges: doc.ranges
            .filter((range) => range.name === name)
            .map((range) => ({
              name,
              namedRangeId: range.id,
              ranges: [
                { endIndex: range.end, startIndex: range.start, tabId: "t.0" },
              ],
            })),
        },
      ])
    ),
  };
  const tab = { index: 0, tabId: "t.0", title: "Tab 1" };
  return {
    documentId: id,
    revisionId: `rev-${doc.revision}`,
    title: doc.title,
    ...(tabs ? { tabs: [{ documentTab, tabProperties: tab }] } : documentTab),
  };
};

const batchUpdate = (
  docs: Map<string, Doc>,
  id: string,
  doc: Doc,
  sent: unknown
): Answer => {
  const batch = Schema.decodeUnknownSync(Batch)(sent);
  const required = batch.writeControl?.requiredRevisionId;
  if (required !== undefined && required !== `rev-${doc.revision}`) {
    return refuse(
      400,
      `The required revision ID '${required}' does not match the latest revision.`
    );
  }
  // All or none: work on a copy and keep it only when every request applied.
  const copy = structuredClone(doc);
  try {
    const replies = batch.requests.map((request) => apply(copy, request));
    copy.revision += 1;
    docs.set(id, copy);
    return {
      body: {
        documentId: id,
        replies,
        writeControl: { requiredRevisionId: `rev-${copy.revision}` },
      },
      status: 200,
    };
  } catch (error) {
    if (error instanceof RefusedError) {
      return refuse(400, `Invalid requests: ${error.message}`);
    }
    throw error;
  }
};

// A route the fake does not know; the stand-in answers 404.
const UNKNOWN: Answer | undefined = undefined;

const Created = Schema.Struct({ title: Schema.optionalKey(Schema.String) });

const fake: Fake = {
  answer: (sent) => {
    const docs = docsOf(sent.account);
    if (sent.method === "POST" && sent.path === "/v1/documents") {
      made += 1;
      const id = `made${made}`;
      const { title = "" } = Schema.decodeUnknownSync(Created)(sent.body);
      const doc = blank(title === "" ? "Untitled document" : title, "\n");
      docs.set(id, doc);
      return { body: documentOf(id, doc, false), status: 200 };
    }
    const match =
      /^\/v1\/documents\/(?<id>[^/:]+)(?<batch>:batchUpdate)?$/u.exec(
        sent.path
      );
    const id = decodeURIComponent(match?.groups?.id ?? "");
    const doc = docs.get(id);
    if (match === null) {
      return UNKNOWN;
    }
    if (doc === undefined) {
      return refuse(404, "Requested entity was not found.");
    }
    if (match.groups?.batch === undefined) {
      return sent.method === "GET"
        ? {
            body: documentOf(
              id,
              doc,
              sent.query?.includeTabsContent === "true"
            ),
            status: 200,
          }
        : UNKNOWN;
    }
    return sent.method === "POST"
      ? batchUpdate(docs, id, doc, sent.body)
      : UNKNOWN;
  },
  service: "google-docs",
};

export default fake;
