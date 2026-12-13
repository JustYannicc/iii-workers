// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in answered by the fake of Google
// Slides. A change that reads the deck first, or reads it back after, shows every request.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  alignText,
  batchUpdate,
  createImage,
  createLine,
  createSlide,
  createTable,
  createVideo,
  deleteObject,
  deleteText,
  duplicateObject,
  getPage,
  getPresentation,
  getThumbnail,
  groupObjects,
  insertText,
  moveSlides,
  orderObjects,
  readPresentation,
  replaceText,
  setAltText,
  setBackground,
  setBullets,
  skipSlide,
  styleText,
  transformObject,
  ungroupObjects,
  updateNotes,
} from "../src/contracts.ts";
import { slides } from "./harness.ts";

// Each case has an account of its own, so a deck of its own in the fake: deck-<account>, with
// slides p and slide_two, p's title p_title, and slide_two's table table_one.
const on = (account: string) => ({
  account,
  presentation_id: `deck-${account}`,
});

// One function's call and the requests it sends, in order.
type Case = readonly [
  name: string,
  effect: Effect.Effect<unknown, unknown, IIIWorker>,
  expected: readonly string[],
];

const cases: readonly Case[] = [
  [
    "getting a presentation",
    call(getPresentation, on("get")),
    [
      "GET /v1/presentations/deck-get?fields=presentationId%2Ctitle%2Clocale%2CrevisionId%2CpageSize%2Clayouts%28objectId%2ClayoutProperties%29%2Cslides",
    ],
  ],
  [
    "reading a presentation",
    call(readPresentation, on("read")),
    [
      "GET /v1/presentations/deck-read?fields=presentationId%2Ctitle%2Cslides%28objectId%2CpageElements%2CslideProperties%29",
    ],
  ],
  [
    "getting a page",
    call(getPage, { ...on("page"), page_id: "p" }),
    ["GET /v1/presentations/deck-page/pages/p"],
  ],
  [
    "getting a page whose id has a colon",
    call(getPage, { ...on("page-colon"), page_id: "g1:x" }),
    ["GET /v1/presentations/deck-page-colon/pages/g1%3Ax"],
  ],
  [
    "a thumbnail",
    call(getThumbnail, { ...on("thumb"), page_id: "p" }),
    [
      "GET /v1/presentations/deck-thumb/pages/p/thumbnail?thumbnailProperties.mimeType=PNG",
    ],
  ],
  [
    "a small thumbnail of a page whose id has a colon",
    call(getThumbnail, {
      ...on("thumb-small"),
      page_id: "g1:x",
      size: "small",
    }),
    [
      "GET /v1/presentations/deck-thumb-small/pages/g1%3Ax/thumbnail?thumbnailProperties.mimeType=PNG&thumbnailProperties.thumbnailSize=SMALL",
    ],
  ],
  [
    "a batch update",
    call(batchUpdate, {
      ...on("batch"),
      requests: [{ deleteObject: { objectId: "table_one" } }],
    }),
    ["POST /v1/presentations/deck-batch:batchUpdate"],
  ],
  [
    "a new slide",
    call(createSlide, on("slide")),
    ["POST /v1/presentations/deck-slide:batchUpdate"],
  ],
  [
    "moving slides",
    call(moveSlides, {
      ...on("move"),
      insertion_index: 0,
      slide_ids: ["slide_two"],
    }),
    ["POST /v1/presentations/deck-move:batchUpdate"],
  ],
  [
    "deleting an object",
    call(deleteObject, { ...on("delete"), object_id: "table_one" }),
    ["POST /v1/presentations/deck-delete:batchUpdate"],
  ],
  [
    "duplicating an object",
    call(duplicateObject, { ...on("duplicate"), object_id: "table_one" }),
    ["POST /v1/presentations/deck-duplicate:batchUpdate"],
  ],
  [
    "moving an object",
    call(transformObject, {
      ...on("transform"),
      object_id: "p_title",
      x_pt: 100,
    }),
    [
      "GET /v1/presentations/deck-transform?fields=presentationId%2CrevisionId%2Cslides.pageElements",
      "POST /v1/presentations/deck-transform:batchUpdate",
    ],
  ],
  [
    "an image",
    call(createImage, {
      ...on("image"),
      page_id: "p",
      url: "https://example.com/a b/c+d.png",
    }),
    ["POST /v1/presentations/deck-image:batchUpdate"],
  ],
  [
    "a table",
    call(createTable, { ...on("table"), columns: 2, page_id: "p", rows: 2 }),
    ["POST /v1/presentations/deck-table:batchUpdate"],
  ],
  [
    "a line",
    call(createLine, {
      ...on("line"),
      category: "bent",
      height_pt: 50,
      page_id: "p",
      width_pt: 100,
      x_pt: 10,
      y_pt: 20,
    }),
    ["POST /v1/presentations/deck-line:batchUpdate"],
  ],
  [
    "a video",
    call(createVideo, {
      ...on("video"),
      page_id: "p",
      youtube_id: "dQw4w9WgXcQ",
    }),
    ["POST /v1/presentations/deck-video:batchUpdate"],
  ],
  [
    "inserting text",
    call(insertText, {
      ...on("insert"),
      object_id: "p_title",
      text: "Q3 plan/draft",
    }),
    ["POST /v1/presentations/deck-insert:batchUpdate"],
  ],
  [
    "deleting text",
    call(deleteText, { ...on("delete-text"), object_id: "p_title" }),
    ["POST /v1/presentations/deck-delete-text:batchUpdate"],
  ],
  [
    "replacing text",
    call(replaceText, {
      ...on("replace"),
      find: "Quarterly",
      replace_with: "a.b+c@example.com",
    }),
    ["POST /v1/presentations/deck-replace:batchUpdate"],
  ],
  [
    "styling text",
    call(styleText, {
      ...on("style"),
      object_id: "p_title",
      style: { bold: true },
    }),
    ["POST /v1/presentations/deck-style:batchUpdate"],
  ],
  [
    "updating notes",
    call(updateNotes, {
      ...on("notes"),
      slide_id: "p",
      text: "Start with the demo.",
    }),
    [
      "GET /v1/presentations/deck-notes?fields=presentationId%2CrevisionId%2Cslides%28objectId%2CslideProperties%29",
      "POST /v1/presentations/deck-notes:batchUpdate",
    ],
  ],
  [
    "skipping a slide",
    call(skipSlide, { ...on("skip"), skipped: true, slide_id: "slide_two" }),
    ["POST /v1/presentations/deck-skip:batchUpdate"],
  ],
  [
    "a background",
    call(setBackground, {
      ...on("background"),
      color: "#FF0000",
      slide_id: "p",
    }),
    ["POST /v1/presentations/deck-background:batchUpdate"],
  ],
  [
    "grouping objects",
    call(groupObjects, {
      ...on("group"),
      object_ids: ["p_title", "table_one"],
    }),
    ["POST /v1/presentations/deck-group:batchUpdate"],
  ],
  [
    "ungrouping objects",
    call(ungroupObjects, { ...on("ungroup"), group_ids: ["group_one"] }),
    ["POST /v1/presentations/deck-ungroup:batchUpdate"],
  ],
  [
    "alt text",
    call(setAltText, {
      ...on("alt"),
      description: "A red box",
      object_id: "table_one",
    }),
    ["POST /v1/presentations/deck-alt:batchUpdate"],
  ],
  [
    "ordering objects",
    call(orderObjects, {
      ...on("order"),
      object_ids: ["table_one"],
      operation: "back",
    }),
    ["POST /v1/presentations/deck-order:batchUpdate"],
  ],
  [
    "bullets",
    call(setBullets, {
      ...on("bullets"),
      object_id: "p_title",
      preset: "NUMBERED_DIGIT_ALPHA_ROMAN",
    }),
    ["POST /v1/presentations/deck-bullets:batchUpdate"],
  ],
  [
    "aligning text",
    call(alignText, {
      ...on("align"),
      alignment: "center",
      object_id: "p_title",
    }),
    ["POST /v1/presentations/deck-align:batchUpdate"],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = slides();
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
