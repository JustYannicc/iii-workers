// The fake's document: a body kept as text, one character standing for each thing that is not
// text, so indexes move as Google's do; headers, footers and footnotes as texts of their own; and
// the comments, suggestions, tabs, chips and dropdowns Google keeps beside them.
import { Schema } from "effect";

// Characters from Unicode's private use area stand for what is not text.
export const IMAGE = String.fromCodePoint(0xe0_00);
export const BREAK = String.fromCodePoint(0xe0_01);
export const TABLE = String.fromCodePoint(0xe0_02);
export const CHIP = String.fromCodePoint(0xe0_03);
export const SECTION = String.fromCodePoint(0xe0_04);

export class RefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RefusedError";
  }
}

export interface Post {
  postId: string;
  content: string;
  commentAction?: string;
  assigneeEmail?: string;
}

export interface Doc {
  title: string;
  revision: number;
  /** The body; the character at position i has index i + 1, and it always ends in a line break. */
  text: string;
  ranges: {
    readonly id: string;
    readonly name: string;
    start: number;
    end: number;
  }[];
  /** Each table's size, in the order the tables appear. */
  tables: { rows: number; columns: number }[];
  /** Each image's object id, in the order the images appear. */
  images: string[];
  /** Each chip's element, as Google spells it, in the order the chips appear. */
  chips: Record<string, unknown>[];
  /** Headers, footers and footnotes: their text from index 0. */
  segments: Record<
    string,
    { kind: "header" | "footer" | "footnote"; text: string }
  >;
  positioned: string[];
  tabs: {
    tabId: string;
    title: string;
    index: number;
    parentTabId?: string;
    iconEmoji?: string;
  }[];
  documentStyle: Record<string, unknown>;
  dropdowns: Record<
    string,
    { title?: string; options: { optionId: string; displayValue: string }[] }
  >;
  comments: {
    commentId: string;
    start: number;
    end: number;
    quote: string;
    status: string;
    posts: Post[];
  }[];
  suggestions: {
    suggestionId: string;
    status: string;
    summary: string;
    requests: Record<string, unknown>[];
    posts: Post[];
  }[];
  styled: number;
}

let counter = 0;
/** A new id, unique while the fake runs. */
export const fresh = (prefix: string) => {
  counter += 1;
  return `${prefix}${counter}`;
};

export const blank = (title: string, text: string): Doc => ({
  chips: [],
  comments: [],
  documentStyle: { pageSize: { height: { magnitude: 792, unit: "PT" } } },
  dropdowns: {},
  images: [],
  positioned: [],
  ranges: [],
  revision: 1,
  segments: {},
  styled: 0,
  suggestions: [],
  tables: [],
  tabs: [{ index: 0, tabId: "t.0", title: "Tab 1" }],
  text,
  title,
});

export const count = (text: string, mark: string, before: number) =>
  text.slice(0, before).split(mark).length - 1;

export const end = (doc: Doc) => doc.text.length + 1;

/** Replace `length` characters at `index` of the body with `insert`, moving named ranges after it. */
export const splice = (
  doc: Doc,
  index: number,
  length: number,
  insert: string
) => {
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

/** The same in a header, footer or footnote, whose text starts at index 0. */
const spliceSegment = (
  doc: Doc,
  id: string,
  index: number,
  length: number,
  insert: string
) => {
  const segment = doc.segments[id];
  if (segment === undefined) {
    throw new RefusedError(`No header, footer or footnote ${id}.`);
  }
  // Never past, nor over, the segment's last line break.
  if (index < 0 || index + length > segment.text.length - 1) {
    throw new RefusedError(`Index ${index} is outside ${id}.`);
  }
  segment.text =
    segment.text.slice(0, index) + insert + segment.text.slice(index + length);
};

export const Where = Schema.Struct({
  endOfSegmentLocation: Schema.optionalKey(
    Schema.Struct({
      segmentId: Schema.optionalKey(Schema.String),
      tabId: Schema.optionalKey(Schema.String),
    })
  ),
  location: Schema.optionalKey(
    Schema.Struct({
      index: Schema.Int,
      segmentId: Schema.optionalKey(Schema.String),
      tabId: Schema.optionalKey(Schema.String),
    })
  ),
});

export const Range = Schema.Struct({
  endIndex: Schema.Int,
  segmentId: Schema.optionalKey(Schema.String),
  startIndex: Schema.Int,
  tabId: Schema.optionalKey(Schema.String),
});

export const checkTab = (tabId: string | undefined) => {
  if (tabId !== undefined && tabId !== "t.0") {
    throw new RefusedError(`The fake edits the first tab only, not ${tabId}.`);
  }
};

/** Insert `text` where a request says; answer the body index it went to (-1 in a segment). */
export const insertAt = (doc: Doc, body: unknown, text: string): number => {
  const where = Schema.decodeUnknownSync(Where)(body);
  const place = where.location ?? where.endOfSegmentLocation;
  checkTab(place?.tabId);
  const segmentId = place?.segmentId;
  if (segmentId !== undefined && segmentId !== "") {
    const segment = doc.segments[segmentId];
    const index = where.location?.index ?? (segment?.text.length ?? 1) - 1;
    spliceSegment(doc, segmentId, index, 0, text);
    return -1;
  }
  const index = where.location?.index ?? end(doc) - 1;
  if (index < 1 || index >= end(doc)) {
    throw new RefusedError(
      `Index ${index} must be less than the end index of the referenced segment, ${end(doc)}.`
    );
  }
  splice(doc, index, 0, text);
  return index;
};

/** A request's range, checked against the body or its segment. */
export const rangeIn = (doc: Doc, raw: unknown) => {
  const range = Schema.decodeUnknownSync(Range)(raw);
  checkTab(range.tabId);
  const limit =
    range.segmentId === undefined || range.segmentId === ""
      ? end(doc)
      : (doc.segments[range.segmentId]?.text.length ?? 0);
  const floor = range.segmentId === undefined || range.segmentId === "" ? 1 : 0;
  if (
    range.startIndex < floor ||
    range.endIndex <= range.startIndex ||
    range.endIndex > limit
  ) {
    throw new RefusedError(
      `Invalid range ${range.startIndex}..${range.endIndex}.`
    );
  }
  return range;
};

/** Delete a range of the body or of a segment. */
export const deleteIn = (doc: Doc, raw: unknown) => {
  const range = rangeIn(doc, raw);
  if (range.segmentId !== undefined && range.segmentId !== "") {
    spliceSegment(
      doc,
      range.segmentId,
      range.startIndex,
      range.endIndex - range.startIndex,
      ""
    );
    return;
  }
  if (range.endIndex === end(doc)) {
    throw new RefusedError(
      "The range cannot include the newline character at the end of the segment."
    );
  }
  splice(doc, range.startIndex, range.endIndex - range.startIndex, "");
};

/** The table starting at a body index, by its place among the tables. */
export const tableAt = (doc: Doc, index: number) => {
  const at = index - 1;
  if (doc.text.slice(at, at + 2) !== `${TABLE}\n`) {
    throw new RefusedError(`There is no table starting at ${index}.`);
  }
  const table = doc.tables[count(doc.text, TABLE, at)];
  if (table === undefined) {
    throw new RefusedError(`There is no table starting at ${index}.`);
  }
  return table;
};
