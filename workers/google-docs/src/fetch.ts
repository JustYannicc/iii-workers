// Each read asks for one document. Only the six reads can use read_doc. An edit still checks
// what it is about to change through the same API that will make the change.
import { UnexpectedAnswer } from "connect/service";
import { byRoute, defineTools, onItsWay } from "connect/tools";
import { Effect, Predicate, Schema } from "effect";
import { toolContent } from "google-suite/tool-content";
import { EvlogLogger } from "iii-effect";

import {
  bodyOf,
  Elements,
  endOf,
  flatTabs,
  GoogleDocument,
  pickTab,
  tabSummary,
} from "./document.ts";
import type { Element, GoogleTab } from "./document.ts";
import { TabNotFound } from "./fields.ts";
import { service, TOOL_MARKS } from "./service.ts";

export const docsTools = defineTools(service.service, TOOL_MARKS);

interface Reading {
  readonly account?: string | undefined;
  readonly document_id: string;
  readonly tab_id?: string | undefined;
  readonly suggestions_view_mode?: string | undefined;
  readonly comments?: boolean;
}

// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/get
const requestDocument = (input: Reading) =>
  service.send({
    account: input.account,
    method: "GET",
    params: { document_id: input.document_id },
    path: "/v1/documents/{document_id}",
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

// The whole document as Google words it: `comments::list` hands parts of it on as they are.
const Answer = toolContent(Schema.Record(Schema.String, Schema.Json));

// read_doc has no includeTabsContent. Without tabs and their bodies we cannot tell which tab
// the words belong to, or whether an apparently empty document is empty at all.
const readable = (element: Element): boolean => {
  if (element.endIndex === undefined || element.endIndex < 1) {
    return false;
  }
  if (element.paragraph !== undefined) {
    return (
      element.paragraph.elements?.every(
        (part) =>
          part.textRun === undefined || part.textRun.content !== undefined
      ) === true
    );
  }
  if (element.table !== undefined) {
    return (
      element.table.tableRows?.every(
        (row) =>
          row.tableCells?.every(
            (cell) => cell.content?.every(readable) === true
          ) === true
      ) === true
    );
  }
  return (
    element.tableOfContents?.content?.every(readable) === true ||
    (Predicate.hasProperty(element, "sectionBreak") &&
      Predicate.isObject(element.sectionBreak))
  );
};

const isBody = Schema.is(Elements);
const isSegment = Schema.is(Schema.Struct({ content: Elements }));

const hasContents = ({ documentTab, tabProperties }: GoogleTab) => {
  const content = documentTab?.body?.content;
  if (!isBody(content) || !content.every(readable)) {
    return false;
  }
  const segments = [
    documentTab?.headers,
    documentTab?.footers,
    documentTab?.footnotes,
  ];
  return (
    tabProperties?.tabId !== undefined &&
    tabProperties.title !== undefined &&
    segments.every((collection) =>
      Object.values(collection ?? {}).every(
        (segment) => isSegment(segment) && segment.content.every(readable)
      )
    )
  );
};

const unreadable = () =>
  new UnexpectedAnswer({
    reason:
      "Google did not return the requested document with its tabs and their contents.",
    service: service.service.name,
  });

// Google defaults to DEFAULT_FOR_CURRENT_ACCESS. It accepts comments only with suggestions inline.
const argumentsFor = ({
  comments,
  document_id: documentId,
  suggestions_view_mode: suggestionsViewMode,
}: Reading) => {
  if (comments === true) {
    return {
      commentsIncluded: true,
      documentId,
      suggestionsViewMode: "SUGGESTIONS_INLINE",
    };
  }
  return suggestionsViewMode === undefined
    ? { documentId }
    : { documentId, suggestionsViewMode };
};

// https://developers.google.com/workspace/docs/api/reference/mcp/tools_list/read_doc
const byTools = (input: Reading) =>
  docsTools
    .callTool(
      "read_doc",
      {
        account: input.account,
        arguments: argumentsFor(input),
      },
      Answer
    )
    .pipe(Effect.map(({ content }) => content));

const select =
  (input: Reading, source: "api" | "tools") =>
  <E, R>(request: Effect.Effect<unknown, E, R>) =>
    Effect.gen(function* selectTab() {
      const log = yield* EvlogLogger;
      log.set({ document: { id: input.document_id } });
      const raw = yield* request;
      const document = yield* Effect.succeed(raw).pipe(
        service.as(GoogleDocument)
      );
      const all = flatTabs(document.tabs ?? []);
      if (
        source === "tools" &&
        (document.documentId !== input.document_id ||
          all.length === 0 ||
          !all.every(hasContents))
      ) {
        return yield* unreadable();
      }
      const tabs = all.map(tabSummary);
      const tab = pickTab(document, input.tab_id);
      if (tab === undefined) {
        return yield* new TabNotFound({
          tab_id: input.tab_id ?? "(first)",
          tabs: tabs.map((each) => each.tab_id),
        });
      }
      const content = bodyOf(tab);
      const tabId = tab.tabProperties?.tabId ?? "";
      log.set({
        document: { tab: tabId, tabs: tabs.length },
      });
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
        source,
        tab,
      };
    });

export const fetchByApi = (input: Reading) =>
  requestDocument(input).pipe(select(input, "api"));

export const fetchDocument = (input: Reading) =>
  byRoute({
    api: () => fetchByApi(input),
    tools: () => byTools(input).pipe(select(input, "tools")),
  }).pipe(onItsWay(service, input.account));
