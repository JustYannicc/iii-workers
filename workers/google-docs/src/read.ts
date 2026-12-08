// Reading a document: one documents.get with every tab's content, then the tab asked for, cut to
// what one answer may carry. The wide event gets ids and counts, never a title or text.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { getDocument, getText, TabNotFound } from "./contracts.ts";
import {
  bodyOf,
  contentFrom,
  Elements,
  endOf,
  flatTabs,
  GoogleDocument,
  idsOf,
  namedRangesOf,
  paragraphsFrom,
  pickTab,
  tabSummary,
  within,
} from "./document.ts";
import type { GoogleTab } from "./document.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const fetchDocument = (input: {
  readonly account?: string | undefined;
  readonly document_id: string;
  readonly tab_id?: string | undefined;
  readonly suggestions_view_mode?: string | undefined;
}) =>
  Effect.gen(function* fetch() {
    const log = yield* EvlogLogger;
    log.set({ document: { id: input.document_id } });
    // https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/get
    const document = yield* service
      .send({
        account: input.account,
        method: "GET",
        path: `/v1/documents/${encodeURIComponent(input.document_id)}`,
        query: {
          includeTabsContent: true,
          suggestionsViewMode: input.suggestions_view_mode,
        },
      })
      .pipe(service.as(GoogleDocument));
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
      tab,
    };
  });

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
    const { content, read } = yield* fetchDocument(input);
    const elements = yield* Effect.succeed(content).pipe(service.as(Elements));
    const part = paragraphsFrom(elements, input.from_index ?? 0, textMaxChars);
    log.set({
      document: {
        more: part.next_index !== null,
        paragraphs: part.paragraphs.length,
      },
    });
    return {
      ...read,
      next_index: part.next_index,
      paragraphs: part.paragraphs,
    };
  })
);
