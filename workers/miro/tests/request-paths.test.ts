// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import type { Effect } from "effect";
import { call, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  createStickyNote,
  createText,
  getBoard,
  getItem,
  listItems,
  readBoard,
} from "../src/contracts.ts";
import {
  createStickyNoteLive,
  createTextLive,
  getBoardLive,
  getItemLive,
  listItemsLive,
  readBoardLive,
} from "../src/functions.ts";

const functions = serve(
  getBoardLive,
  readBoardLive,
  listItemsLive,
  getItemLive,
  createStickyNoteLive,
  createTextLive
);

// Board ids hold `+` and `=` (BoardId), each sent encoded in one segment; item ids are digits.
const BOARD = "uX+jVOD6Lu8c=";
const SENT_BOARD = "uX%2BjVOD6Lu8c%3D";

const board = {
  createdAt: "2026-11-02T09:00:00Z",
  description: "",
  id: BOARD,
  modifiedAt: "2026-12-01T10:00:00Z",
  name: "Retro",
  type: "board",
  viewLink: "https://miro.com/app/board/uX+jVOD6Lu8c=",
};

// The board, then a first page of items that names a next one, then a last page.
const answer = (sent: Sent): Answer => {
  if (sent.path === `/v2/boards/${SENT_BOARD}`) {
    return { body: board, status: 200 };
  }
  return sent.query?.cursor === undefined
    ? { body: { cursor: "c 2/+", data: [] }, status: 200 }
    : { body: { data: [] }, status: 200 };
};

type Call = Effect.Effect<unknown, unknown, IIIWorker>;

const cases: readonly (readonly [string, Call, readonly string[]])[] = [
  [
    "getting a board",
    call(getBoard, { account: "work", board_id: BOARD }),
    [`GET /v2/boards/${SENT_BOARD}`],
  ],
  [
    "reading a board, page by page",
    call(readBoard, { account: "work", board_id: BOARD }),
    [
      `GET /v2/boards/${SENT_BOARD}`,
      `GET /v2/boards/${SENT_BOARD}/items?limit=50`,
      `GET /v2/boards/${SENT_BOARD}/items?cursor=c+2%2F%2B&limit=50`,
    ],
  ],
  [
    "listing a board's items",
    call(listItems, { account: "work", board_id: BOARD }),
    [`GET /v2/boards/${SENT_BOARD}/items?limit=50`],
  ],
  [
    "listing a board's notes after a cursor",
    call(listItems, {
      account: "work",
      board_id: BOARD,
      cursor: "c 2/+",
      limit: 10,
      type: "sticky_note",
    }),
    [
      `GET /v2/boards/${SENT_BOARD}/items?cursor=c+2%2F%2B&limit=10&type=sticky_note`,
    ],
  ],
  [
    "getting an item",
    call(getItem, { account: "work", board_id: BOARD, item_id: "3458764" }),
    [`GET /v2/boards/${SENT_BOARD}/items/3458764`],
  ],
  [
    "adding a sticky note",
    call(createStickyNote, {
      account: "work",
      board_id: BOARD,
      content: "Q3 plan/draft",
    }),
    [`POST /v2/boards/${SENT_BOARD}/sticky_notes`],
  ],
  [
    "adding a text",
    call(createText, {
      account: "work",
      board_id: BOARD,
      content: "a.b+c@example.com",
    }),
    [`POST /v2/boards/${SENT_BOARD}/texts`],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(functions, answer);
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
