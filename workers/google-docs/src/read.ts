// Reading a document: one documents.get with every tab's content, then the tab asked for, cut to
// what one answer may carry. The wide event gets ids and counts, never a title or text.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  countDocument,
  findText,
  getDocument,
  getText,
  SegmentNotFound,
  TabNotFound,
} from "./contracts.ts";
import {
  bodyOf,
  Elements,
  endOf,
  flatTabs,
  GoogleDocument,
  idsOf,
  namedRangesOf,
  pickTab,
  segmentOf,
  tabSummary,
} from "./document.ts";
import type { GoogleTab } from "./document.ts";
import {
  contentFrom,
  countOf,
  findIn,
  linesOf,
  paragraphsFrom,
  tablesOf,
  within,
} from "./parts.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

/**
 * One documents.get with every tab's content, and the tab asked for. With `comments`, the comment
 * and suggestion threads come too, which Google gives only with suggestions shown inline.
 */
export const fetchDocument = (input: {
  readonly account?: string | undefined;
  readonly document_id: string;
  readonly tab_id?: string | undefined;
  readonly suggestions_view_mode?: string | undefined;
  readonly comments?: boolean;
}) =>
  Effect.gen(function* fetch() {
    const log = yield* EvlogLogger;
    log.set({ document: { id: input.document_id } });
    // https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/get
    const raw = yield* service.send({
      account: input.account,
      method: "GET",
      params: { document_id: input.document_id },
      path: `/v1/documents/{document_id}`,
      query:
        input.comments === true
          ? {
              commentsViewMode: "COMMENTS_VIEW_MODE_INCLUDED",
              includeTabsContent: true,
              suggestionsViewMode: "SUGGESTIONS_INLINE",
            }
          : {
              includeTabsContent: true,
              suggestionsViewMode: input.suggestions_view_mode,
            },
    });
    const document = yield* Effect.succeed(raw).pipe(
      service.as(GoogleDocument)
    );
    const tabs = flatTabs(document.tabs ?? []).map(tabSummary);
    const tab = pickTab(document, input.tab_id);
    if (tab === undefined) {
      return yield* new TabNotFound({
        tab_id: input.tab_id ?? "(first)",
        tabs: tabs.map((each) => each.tab_id),
      });
    }
    const content = bodyOf(tab);
    const tabId = tab.tabProperties?.tabId ?? "";
    log.set({ document: { tab: tabId, tabs: tabs.length } });
    return {
      read: {
        document_id: document.documentId,
        end_index: endOf(content),
        revision_id: document.revisionId ?? null,
        tab_id: tabId,
        tabs,
        title: document.title,
      },
      content,
      raw,
      tab,
    };
  });

/** The body, or the header, footer or footnote named, of a tab. */
const partOf = (tab: GoogleTab, segmentId: string | undefined) => {
  if (segmentId === undefined) {
    return Effect.succeed(bodyOf(tab));
  }
  const found = segmentOf(tab, segmentId);
  return found === undefined
    ? Effect.fail(new SegmentNotFound({ segment_id: segmentId }))
    : Effect.succeed(found);
};

/** The tab's paragraphs, tables' included. */
const linesFrom = (content: readonly unknown[]) =>
  Effect.succeed(content).pipe(
    service.as(Elements),
    Effect.map((elements) => ({ elements, lines: linesOf(elements) }))
  );

/**
 * What the first part of a document carries beside its content: the tab's style, named ranges and
 * header, footer and footnote ids. The two lists get at most a quarter of an answer each.
 */
const extrasOf = (tab: GoogleTab, most: number) => {
  const named = within(namedRangesOf(tab), most / 4);
  const footnotes = within(idsOf(tab.documentTab?.footnotes), most / 4);
  return {
    extras: {
      document_style: tab.documentTab?.documentStyle ?? null,
      footer_ids: idsOf(tab.documentTab?.footers),
      footnote_ids: footnotes.kept,
      header_ids: idsOf(tab.documentTab?.headers),
      named_ranges: named.kept,
    },
    lists_cut: named.cut || footnotes.cut,
  };
};

const LATER = {
  extras: {
    document_style: null,
    footer_ids: [],
    footnote_ids: [],
    header_ids: [],
    named_ranges: [],
  },
  lists_cut: false,
};

export const getDocumentLive = implement(getDocument, (input) =>
  Effect.gen(function* get() {
    const log = yield* EvlogLogger;
    const { getMaxChars } = yield* settings.get;
    const { content, read, tab } = yield* fetchDocument(input);
    const { extras, lists_cut } =
      input.from_index === undefined ? extrasOf(tab, getMaxChars) : LATER;
    const part = contentFrom(
      content,
      input.from_index ?? 0,
      getMaxChars - JSON.stringify(extras).length
    );
    log.set({
      document: {
        elements: part.content.length,
        lists_cut,
        more: part.next_index !== null,
      },
    });
    return {
      ...read,
      ...extras,
      content: part.content,
      lists_cut,
      next_index: part.next_index,
    };
  })
);

export const getTextLive = implement(getText, (input) =>
  Effect.gen(function* text() {
    const log = yield* EvlogLogger;
    const { textMaxChars } = yield* settings.get;
    const { read, tab } = yield* fetchDocument(input);
    const content = yield* partOf(tab, input.segment_id);
    const { elements, lines } = yield* linesFrom(content);
    const part = paragraphsFrom(lines, input.from_index ?? 0, textMaxChars);
    log.set({
      document: {
        more: part.next_index !== null,
        paragraphs: part.paragraphs.length,
      },
    });
    return {
      ...read,
      // In a header, footer or footnote, where it ends, not where the body does.
      end_index:
        input.segment_id === undefined ? read.end_index : endOf(content),
      next_index: part.next_index,
      paragraphs: part.paragraphs,
      tables: tablesOf(elements),
    };
  })
);

const MOST_MATCHES = 1000;

export const findTextLive = implement(findText, (input) =>
  Effect.gen(function* find() {
    const log = yield* EvlogLogger;
    const { read, tab } = yield* fetchDocument(input);
    const { lines } = yield* linesFrom(yield* partOf(tab, input.segment_id));
    const source =
      input.regex === true
        ? input.find
        : input.find.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const { textMaxChars } = yield* settings.get;
    const found = yield* findIn(
      lines,
      { flags: input.match_case === true ? "gu" : "giu", source },
      { most: MOST_MATCHES, mostChars: textMaxChars }
    );
    log.set({ document: { cut: found.cut, matches: found.matches.length } });
    return { ...found, revision_id: read.revision_id };
  })
);

export const countDocumentLive = implement(countDocument, (input) =>
  Effect.gen(function* count() {
    const log = yield* EvlogLogger;
    const { content } = yield* fetchDocument(input);
    const { lines } = yield* linesFrom(content);
    const counted = countOf(lines);
    log.set({ document: { words: counted.words } });
    return counted;
  })
);
