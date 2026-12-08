// A document as Google answers documents.get with includeTabsContent: a heading, a paragraph with
// an image in it, a one-cell table, a last empty line, a named range, a header, and a nested tab.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#Document
import { Layer, Schema } from "effect";
import { call, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import { allHandlers } from "../src/functions.ts";
import { settings } from "../src/settings.ts";
import type { GoogleDocsSettings } from "../src/settings.ts";

export const textRun = (start: number, content: string) => ({
  endIndex: start + content.length,
  startIndex: start,
  textRun: { content, textStyle: {} },
});

export const BODY = [
  { endIndex: 1, sectionBreak: { sectionStyle: {} } },
  {
    endIndex: 7,
    paragraph: {
      elements: [textRun(1, "Hello\n")],
      paragraphStyle: { namedStyleType: "HEADING_1" },
    },
    startIndex: 1,
  },
  {
    endIndex: 10,
    paragraph: {
      elements: [
        {
          endIndex: 8,
          inlineObjectElement: { inlineObjectId: "kix.image1" },
          startIndex: 7,
        },
        textRun(8, "x\n"),
      ],
      paragraphStyle: { namedStyleType: "NORMAL_TEXT" },
    },
    startIndex: 7,
  },
  {
    endIndex: 20,
    startIndex: 10,
    table: {
      columns: 1,
      rows: 1,
      tableRows: [
        {
          endIndex: 19,
          startIndex: 11,
          tableCells: [
            {
              content: [
                {
                  endIndex: 19,
                  paragraph: { elements: [textRun(13, "cell!\n")] },
                  startIndex: 13,
                },
              ],
              endIndex: 19,
              startIndex: 12,
            },
          ],
        },
      ],
    },
  },
  {
    endIndex: 21,
    paragraph: { elements: [textRun(20, "\n")] },
    startIndex: 20,
  },
];

export const DOCUMENT = {
  documentId: "doc1",
  revisionId: "rev1",
  tabs: [
    {
      childTabs: [
        {
          documentTab: {
            body: {
              content: [
                { endIndex: 1, sectionBreak: {} },
                {
                  endIndex: 4,
                  paragraph: { elements: [textRun(1, "ab\n")] },
                  startIndex: 1,
                },
              ],
            },
          },
          tabProperties: {
            index: 0,
            nestingLevel: 1,
            parentTabId: "t.0",
            tabId: "t.notes",
            title: "Notes",
          },
        },
      ],
      documentTab: {
        body: { content: BODY },
        documentStyle: { marginTop: { magnitude: 72, unit: "PT" } },
        headers: { "kix.header1": { content: [], headerId: "kix.header1" } },
        namedRanges: {
          greeting: {
            name: "greeting",
            namedRanges: [
              {
                name: "greeting",
                namedRangeId: "kix.range1",
                ranges: [{ endIndex: 6, startIndex: 1, tabId: "t.0" }],
              },
            ],
          },
        },
      },
      tabProperties: { index: 0, tabId: "t.0", title: "Tab 1" },
    },
  ],
  title: "Garden plans",
};

/** Every function, on fixed settings. */
export const functions = (given: Partial<GoogleDocsSettings> = {}) =>
  serve(...allHandlers).pipe(
    Layer.provide(
      settings.of({ getMaxChars: 100_000, textMaxChars: 100_000, ...given })
    )
  );

/** What batchUpdate answers, with the revision after the edit. */
export const edited = (replies: unknown[] = [{}]) => ({
  body: {
    documentId: "doc1",
    replies,
    writeControl: { requiredRevisionId: "rev2" },
  },
  status: 200,
});

/** A one-tab document with this body and these named ranges, as Google answers it. */
export const documentWith = (
  content: readonly unknown[],
  namedRanges: Readonly<Record<string, unknown>> = {}
) => ({
  body: {
    documentId: "doc2",
    revisionId: "rev1",
    tabs: [
      {
        documentTab: { body: { content }, namedRanges },
        tabProperties: { index: 0, tabId: "t.0", title: "Tab 1" },
      },
    ],
    title: "Long",
  },
  status: 200,
});

const Batch = Schema.Struct({
  requests: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
});

/**
 * Call one function with Google answering every batchUpdate with `replies`, and answer what it
 * returned, the one request it sent and the whole body sent.
 */
export const once = async <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  replies: unknown[] = [{}]
) => {
  const { run, sent } = withConnect(functions(), edited(replies));
  const result = await run(call(contract, input));
  const body = sent[0]?.body;
  return {
    body,
    request:
      body === undefined
        ? undefined
        : Schema.decodeUnknownSync(Batch)(body).requests[0],
    result,
    sent,
  };
};
