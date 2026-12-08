/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The parts of a Google Doc this worker reads, as Google answers documents.get with
// includeTabsContent, and how they become the functions' answers: tabs flattened, paragraphs with
// their indexes, and content cut into parts no larger than a setting.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#Document
import { Predicate, Schema } from "effect";

const Int = Schema.optionalKey(Schema.Int);

// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#StructuralElement
export interface Element {
  readonly startIndex?: number;
  readonly endIndex?: number;
  readonly paragraph?: {
    readonly elements?: readonly {
      readonly startIndex?: number;
      readonly endIndex?: number;
      readonly textRun?: { readonly content?: string };
    }[];
    readonly paragraphStyle?: { readonly namedStyleType?: string };
  };
  readonly table?: {
    readonly tableRows?: readonly {
      readonly tableCells?: readonly {
        readonly content?: readonly Element[];
      }[];
    }[];
  };
  readonly tableOfContents?: { readonly content?: readonly Element[] };
}
export const Elements: Schema.Codec<readonly Element[], unknown> = Schema.Array(
  Schema.suspend(() => ElementSchema)
);
const ElementSchema: Schema.Codec<Element, unknown> = Schema.Struct({
  endIndex: Int,
  paragraph: Schema.optionalKey(
    Schema.Struct({
      elements: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            endIndex: Int,
            startIndex: Int,
            textRun: Schema.optionalKey(
              Schema.Struct({ content: Schema.optionalKey(Schema.String) })
            ),
          })
        )
      ),
      paragraphStyle: Schema.optionalKey(
        Schema.Struct({ namedStyleType: Schema.optionalKey(Schema.String) })
      ),
    })
  ),
  startIndex: Int,
  table: Schema.optionalKey(
    Schema.Struct({
      tableRows: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            tableCells: Schema.optionalKey(
              Schema.Array(
                Schema.Struct({ content: Schema.optionalKey(Elements) })
              )
            ),
          })
        )
      ),
    })
  ),
  tableOfContents: Schema.optionalKey(
    Schema.Struct({ content: Schema.optionalKey(Elements) })
  ),
});

// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#NamedRanges
const NamedRanges = Schema.Struct({
  namedRanges: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        namedRangeId: Schema.String,
        ranges: Schema.optionalKey(
          Schema.Array(Schema.Struct({ endIndex: Int, startIndex: Int }))
        ),
      })
    )
  ),
});

const Ids = Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown));

// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#DocumentTab
const DocumentTab = Schema.Struct({
  body: Schema.optionalKey(
    Schema.Struct({
      content: Schema.optionalKey(Schema.Array(Schema.Unknown)),
    })
  ),
  documentStyle: Schema.optionalKey(Schema.Unknown),
  footers: Ids,
  footnotes: Ids,
  headers: Ids,
  namedRanges: Schema.optionalKey(Schema.Record(Schema.String, NamedRanges)),
});

// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#Tab
export interface GoogleTab {
  readonly tabProperties?: {
    readonly tabId?: string;
    readonly title?: string;
    readonly parentTabId?: string;
    readonly nestingLevel?: number;
  };
  readonly documentTab?: typeof DocumentTab.Type;
  readonly childTabs?: readonly GoogleTab[];
}
const GoogleTabSchema: Schema.Codec<GoogleTab, unknown> = Schema.Struct({
  childTabs: Schema.optionalKey(
    Schema.Array(Schema.suspend(() => GoogleTabSchema))
  ),
  documentTab: Schema.optionalKey(DocumentTab),
  tabProperties: Schema.optionalKey(
    Schema.Struct({
      nestingLevel: Int,
      parentTabId: Schema.optionalKey(Schema.String),
      tabId: Schema.optionalKey(Schema.String),
      title: Schema.optionalKey(Schema.String),
    })
  ),
});

export const GoogleDocument = Schema.Struct({
  documentId: Schema.String,
  revisionId: Schema.optionalKey(Schema.String),
  tabs: Schema.optionalKey(Schema.Array(GoogleTabSchema)),
  title: Schema.String,
});
export type GoogleDocument = typeof GoogleDocument.Type;

/** Every tab, depth first, so nested tabs follow their parent. */
export const flatTabs = (tabs: readonly GoogleTab[]): GoogleTab[] =>
  tabs.flatMap((tab) => [tab, ...flatTabs(tab.childTabs ?? [])]);

export const tabSummary = (tab: GoogleTab) => ({
  nesting_level: tab.tabProperties?.nestingLevel ?? 0,
  parent_tab_id: tab.tabProperties?.parentTabId ?? null,
  tab_id: tab.tabProperties?.tabId ?? "",
  title: tab.tabProperties?.title ?? "",
});

/** The tab asked for, or the first one; undefined when the document has no such tab. */
export const pickTab = (
  document: GoogleDocument,
  tabId: string | undefined
): GoogleTab | undefined => {
  const tabs = flatTabs(document.tabs ?? []);
  return tabId === undefined
    ? tabs[0]
    : tabs.find((tab) => tab.tabProperties?.tabId === tabId);
};

export const bodyOf = (tab: GoogleTab): readonly unknown[] =>
  tab.documentTab?.body?.content ?? [];

const indexOf = (element: unknown, name: string) => {
  const value = Predicate.hasProperty(element, name) ? element[name] : 0;
  return typeof value === "number" ? value : 0;
};

/** Where the body ends: the end of its last element. */
export const endOf = (content: readonly unknown[]) => {
  const last = content.at(-1);
  return last === undefined ? 1 : Math.max(1, indexOf(last, "endIndex"));
};

const OBJECT = "￼";

interface Line {
  readonly start_index: number;
  readonly end_index: number;
  readonly style: string | null;
  readonly text: string;
}

const linesOf = (elements: readonly Element[]): Line[] =>
  elements.flatMap((element): Line[] => {
    if (element.paragraph !== undefined) {
      const text = (element.paragraph.elements ?? [])
        .map(
          (each) =>
            each.textRun?.content ??
            OBJECT.repeat(
              Math.max(0, (each.endIndex ?? 0) - (each.startIndex ?? 0))
            )
        )
        .join("");
      return [
        {
          end_index: element.endIndex ?? 0,
          start_index: element.startIndex ?? 0,
          style: element.paragraph.paragraphStyle?.namedStyleType ?? null,
          text,
        },
      ];
    }
    if (element.table !== undefined) {
      return (element.table.tableRows ?? []).flatMap((row) =>
        (row.tableCells ?? []).flatMap((cell) => linesOf(cell.content ?? []))
      );
    }
    return linesOf(element.tableOfContents?.content ?? []);
  });

/** How much of `text` fits in `room` code units without cutting a surrogate pair in two. */
const fitting = (text: string, room: number) => {
  if (room <= 0 || room >= text.length) {
    return room;
  }
  const last = text.codePointAt(room - 1) ?? 0;
  return last > 0xff_ff ? room - 1 : room;
};

/**
 * The paragraphs from `from` on, at most `most` characters of text, and where to read on. A
 * paragraph that `from` falls inside, or that the limit cuts, is given from or up to that index.
 */
export const paragraphsFrom = (
  content: readonly Element[],
  from: number,
  most: number
) => {
  const lines = linesOf(content);
  const paragraphs: Line[] = [];
  let used = 0;
  for (const line of lines) {
    if (line.end_index > from) {
      const start = Math.max(line.start_index, from);
      const text = line.text.slice(start - line.start_index);
      const room = fitting(text, most - used);
      if (text.length > room) {
        if (room > 0) {
          paragraphs.push({
            ...line,
            end_index: start + room,
            start_index: start,
            text: text.slice(0, room),
          });
        }
        return { next_index: start + Math.max(0, room), paragraphs };
      }
      paragraphs.push({ ...line, start_index: start, text });
      used += text.length;
    }
  }
  return { next_index: null, paragraphs };
};

/**
 * The body's elements from `from` on, as Google gave them, at most `most` characters of JSON,
 * and where to read on. An element larger than `most` alone is replaced by a note of where it is.
 */
export const contentFrom = (
  content: readonly unknown[],
  from: number,
  most: number
) => {
  const out: unknown[] = [];
  // The array's brackets; each element adds its own length and a comma.
  let used = 2;
  for (const element of content) {
    const startIndex = indexOf(element, "startIndex");
    const endIndex = indexOf(element, "endIndex");
    if (endIndex > from) {
      const size = JSON.stringify(element).length;
      // Alone in an answer it would need the array's brackets as well.
      const carried =
        size + 2 > most
          ? {
              endIndex,
              omitted:
                "too large for one answer: read its text with google-docs::documents::text, or raise the getMaxChars setting",
              startIndex,
            }
          : element;
      const carriedSize =
        (carried === element ? size : JSON.stringify(carried).length) + 1;
      if (used + carriedSize > most && out.length > 0) {
        return { content: out, next_index: startIndex };
      }
      out.push(carried);
      used += carriedSize;
    }
  }
  return { content: out, next_index: null };
};

export const namedRangesOf = (tab: GoogleTab) =>
  Object.values(tab.documentTab?.namedRanges ?? {}).flatMap((group) =>
    (group.namedRanges ?? []).map((range) => ({
      name: range.name,
      named_range_id: range.namedRangeId,
      ranges: (range.ranges ?? []).map((each) => ({
        end_index: each.endIndex ?? 0,
        start_index: each.startIndex ?? 0,
      })),
    }))
  );

export const idsOf = (ids: Readonly<Record<string, unknown>> | undefined) =>
  Object.keys(ids ?? {});

/** The first items whose JSON together stays within `most` characters, and whether any were left. */
export const within = <A>(items: readonly A[], most: number) => {
  const kept: A[] = [];
  let used = 2;
  for (const item of items) {
    used += JSON.stringify(item).length + 1;
    if (used > most) {
      return { cut: true, kept };
    }
    kept.push(item);
  }
  return { cut: false, kept };
};
