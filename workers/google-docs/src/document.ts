/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The parts of a Google Doc this worker reads, as Google answers documents.get with
// includeTabsContent: the body's elements, tabs, named ranges, and the ids of headers, footers and
// footnotes. parts.ts makes answers of them.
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
    readonly rows?: number;
    readonly columns?: number;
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
      columns: Int,
      rows: Int,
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

/** A header's, footer's or footnote's elements, or undefined when the tab has none by that id. */
export const segmentOf = (
  tab: GoogleTab,
  id: string
): readonly unknown[] | undefined => {
  const found = [
    tab.documentTab?.headers,
    tab.documentTab?.footers,
    tab.documentTab?.footnotes,
  ]
    .map((each) => each?.[id])
    .find((each) => each !== undefined);
  if (found === undefined) {
    return undefined;
  }
  const content = Predicate.hasProperty(found, "content")
    ? found.content
    : undefined;
  return Array.isArray(content) ? (content as unknown[]) : [];
};

export const indexOf = (element: unknown, name: string) => {
  const value = Predicate.hasProperty(element, name) ? element[name] : 0;
  return typeof value === "number" ? value : 0;
};

/** Where the body ends: the end of its last element. */
export const endOf = (content: readonly unknown[]) => {
  const last = content.at(-1);
  return last === undefined ? 1 : Math.max(1, indexOf(last, "endIndex"));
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
