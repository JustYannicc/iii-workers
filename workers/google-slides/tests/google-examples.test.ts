// Google's own examples of batches go through as they are, with ids filled in.
// https://developers.google.com/workspace/slides/api/samples/elements
// https://developers.google.com/workspace/slides/api/samples/slides
// https://developers.google.com/workspace/slides/api/samples/tables
// https://developers.google.com/workspace/slides/api/guides/styling
import assert from "node:assert/strict";

import { untyped } from "google-suite/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { batchUpdate } from "../src/contracts.ts";
import { slides } from "./harness.ts";

const DECK = "deck-work";
const pt = (magnitude: number) => ({ magnitude, unit: "PT" });
const ALL = { type: "ALL" };
const part = (startIndex: number, endIndex: number) => ({
  endIndex,
  startIndex,
  type: "FIXED_RANGE",
});
const themed = (themeColor: string, alpha: number) => ({
  solidFill: { alpha, color: { themeColor } },
});
const outline = (dashStyle: string, themeColor: string, alpha: number) => ({
  dashStyle,
  outlineFill: themed(themeColor, alpha),
  weight: pt(3),
});
const header = {
  objectId: "table1",
  tableRange: {
    columnSpan: 3,
    location: { columnIndex: 0, rowIndex: 0 },
    rowSpan: 1,
  },
};

const EXAMPLES = {
  "a copied element, moved and written anew": [
    { duplicateObject: { objectId: "box1", objectIds: { box1: "copy1" } } },
    {
      updatePageElementTransform: {
        applyMode: "RELATIVE",
        objectId: "copy1",
        transform: {
          scaleX: 1,
          scaleY: 1,
          translateX: 0,
          translateY: 1_250_000,
          unit: "EMU",
        },
      },
    },
    {
      updateTextStyle: {
        fields: "fontFamily,fontSize",
        objectId: "copy1",
        style: { fontFamily: "Georgia", fontSize: pt(18) },
        textRange: ALL,
      },
    },
    { deleteText: { objectId: "copy1", textRange: ALL } },
    {
      insertText: { insertionIndex: 0, objectId: "copy1", text: "My Copy" },
    },
  ],
  "a picture behind a slide": [
    {
      updatePageProperties: {
        fields: "pageBackgroundFill",
        objectId: "p",
        pageProperties: {
          pageBackgroundFill: {
            stretchedPictureFill: { contentUrl: "https://example.com/a.png" },
          },
        },
      },
    },
  ],
  "a table's header, filled and styled": [
    {
      updateTableCellProperties: {
        ...header,
        fields: "tableCellBackgroundFill.solidFill.color",
        tableCellProperties: {
          tableCellBackgroundFill: {
            solidFill: { color: { rgbColor: { blue: 0, green: 0, red: 0 } } },
          },
        },
      },
    },
    {
      updateTextStyle: {
        cellLocation: { columnIndex: 0, rowIndex: 0 },
        fields: "foregroundColor,bold,fontFamily,fontSize",
        objectId: "table1",
        style: {
          bold: true,
          fontFamily: "Cambria",
          fontSize: pt(18),
          foregroundColor: {
            opaqueColor: { rgbColor: { blue: 1, green: 1, red: 1 } },
          },
        },
        textRange: ALL,
      },
    },
  ],
  "bold and italic, a font and a link": [
    {
      updateTextStyle: {
        fields: "bold,italic",
        objectId: "box1",
        style: { bold: true, italic: true },
        textRange: part(0, 5),
      },
    },
    {
      updateTextStyle: {
        fields: "foregroundColor,fontFamily,fontSize",
        objectId: "box1",
        style: {
          fontFamily: "Times New Roman",
          fontSize: pt(14),
          foregroundColor: {
            opaqueColor: { rgbColor: { blue: 1, green: 0, red: 0 } },
          },
        },
        textRange: part(5, 10),
      },
    },
    {
      updateTextStyle: {
        fields: "link",
        objectId: "box1",
        style: { link: { url: "www.example.com" } },
        textRange: part(10, 15),
      },
    },
  ],
  "outlines of an image and a video": [
    {
      updateImageProperties: {
        fields: "outline",
        imageProperties: { outline: outline("SOLID", "ACCENT5", 0.8) },
        objectId: "image1",
      },
    },
    {
      updateVideoProperties: {
        fields: "outline",
        objectId: "video1",
        videoProperties: { outline: outline("DASH_DOT", "ACCENT1", 0.8) },
      },
    },
  ],
  "six settings of a text": [
    {
      updateTextStyle: {
        fields: "foregroundColor,bold,italic,fontFamily,fontSize,underline",
        objectId: "box1",
        style: {
          bold: true,
          fontFamily: "Corsiva",
          fontSize: pt(18),
          foregroundColor: { opaqueColor: { themeColor: "ACCENT5" } },
          italic: true,
          underline: true,
        },
        textRange: ALL,
      },
    },
  ],
};

for (const [what, requests] of Object.entries(EXAMPLES)) {
  test(`${what}: goes to Google unchanged`, async () => {
    const { run, sent } = slides({
      body: { presentationId: DECK, replies: [] },
      status: 200,
    });
    const result = await run(
      call(untyped(batchUpdate), { presentation_id: DECK, requests })
    );
    assert.deepEqual(
      sent.map(({ body }) => body),
      [{ requests }],
      JSON.stringify(result)
    );
  });
}
