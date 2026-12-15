// The functions on a test worker with a stand-in for connect: what they ask connect to send, and
// what they make of Miro's answer. No engine, no connect, no Miro. The answers follow the shapes
// Miro's REST API v2 documents.
import assert from "node:assert/strict";

import { refusedWith, withConnect } from "connect/testing";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import {
  createStickyNote,
  getBoard,
  getItem,
  listBoards,
  listItems,
  readBoard,
  ServiceRefused,
} from "../src/contracts.ts";
import {
  createStickyNoteLive,
  createTextLive,
  getBoardLive,
  getItemLive,
  listBoardsLive,
  listItemsLive,
  readBoardLive,
} from "../src/functions.ts";

const functions = serve(
  listBoardsLive,
  getBoardLive,
  readBoardLive,
  listItemsLive,
  getItemLive,
  createStickyNoteLive,
  createTextLive
);

const BOARD = {
  createdAt: "2026-11-02T09:00:00Z",
  createdBy: { id: "u1", name: "Ada", type: "user" },
  description: "",
  id: "uXjVOD6Lu8c=",
  links: { self: "not part of the contract" },
  modifiedAt: "2026-12-01T10:00:00Z",
  name: "Retro",
  owner: { id: "u1", name: "Ada", type: "user" },
  team: { id: "t1", name: "Team", type: "team" },
  type: "board",
  viewLink: "https://miro.com/app/board/uXjVOD6Lu8c=",
};

const note = (id: string, content: string, parent?: string) => ({
  createdAt: "2026-12-01T10:00:00Z",
  data: { content, shape: "square" },
  geometry: { height: 200, width: 200 },
  id,
  modifiedAt: "2026-12-01T10:00:00Z",
  ...(parent === undefined ? {} : { parent: { id: parent } }),
  position: { origin: "center", x: 10, y: -5 },
  type: "sticky_note",
});

const FRAME = {
  data: { format: "custom", title: "Went well", type: "freeform" },
  id: "100",
  position: { x: 0, y: 0 },
  type: "frame",
};

test("listing boards passes the search on and says where the next page starts", async () => {
  const { run, sent } = withConnect(functions, {
    body: {
      data: [BOARD],
      limit: 1,
      offset: 0,
      size: 1,
      total: 3,
      type: "list",
    },
    status: 200,
  });
  const result = await run(
    call(listBoards, { account: "work", limit: 1, query: "retro" })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      method: "GET",
      path: "/v2/boards",
      query: { limit: "1", query: "retro" },
      service: "miro",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    boards: [
      {
        created_at: "2026-11-02T09:00:00Z",
        description: "",
        id: "uXjVOD6Lu8c=",
        modified_at: "2026-12-01T10:00:00Z",
        name: "Retro",
        owner: { id: "u1", name: "Ada" },
        team: { id: "t1", name: "Team" },
        view_link: "https://miro.com/app/board/uXjVOD6Lu8c=",
      },
    ],
    next_offset: 1,
    total: 3,
  });
});

test("the last page of boards has no next offset", async () => {
  const { run } = withConnect(functions, {
    body: { data: [BOARD], offset: 2, size: 1, total: 3 },
    status: 200,
  });
  const result = await run(call(listBoards, { offset: 2 }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.next_offset, null);
});

test("a board id ending in = is encoded into the path", async () => {
  const { run, sent } = withConnect(functions, { body: BOARD, status: 200 });
  const result = await run(call(getBoard, { board_id: "uXjVOD6Lu8c=" }));
  assert.ok(result._tag === "Success");
  assert.equal(sent[0]?.path, "/v2/boards/uXjVOD6Lu8c%3D");
});

test("an id that is not an id never becomes part of the address", async () => {
  const { run, sent } = withConnect(functions, { body: BOARD, status: 200 });
  const board = await run(call(getBoard, { board_id: "../v1" }));
  const item = await run(
    call(getItem, { board_id: "uXjVOD6Lu8c=", item_id: "1/../2" })
  );
  assert.ok(board._tag === "Failure" && item._tag === "Failure");
  assert.deepEqual(sent, []);
});

test("items come back as plain text with their frame, and the cursor carries over", async () => {
  const { run, sent } = withConnect(functions, {
    body: {
      cursor: "c2",
      data: [
        note(
          "1",
          "<p>Ship &amp; <strong>celebrate</strong></p><p>soon</p>",
          "100"
        ),
      ],
      limit: 10,
      size: 1,
      type: "cursor-list",
    },
    status: 200,
  });
  const result = await run(
    call(listItems, {
      board_id: "uXjVOD6Lu8c=",
      limit: 10,
      type: "sticky_note",
    })
  );
  assert.deepEqual(sent[0]?.query, { limit: "10", type: "sticky_note" });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    items: [
      {
        created_at: "2026-12-01T10:00:00Z",
        id: "1",
        modified_at: "2026-12-01T10:00:00Z",
        parent_id: "100",
        text: "Ship & celebrate\nsoon",
        type: "sticky_note",
        url: null,
        x: 10,
        y: -5,
      },
    ],
    next_cursor: "c2",
  });
});

test("reading a board follows every page and writes it out frame by frame", async () => {
  const { run, sent } = withConnect(functions, (request) => {
    if (request.path === "/v2/boards/uXjVOD6Lu8c%3D") {
      return { body: BOARD, status: 200 };
    }
    return request.query?.cursor === undefined
      ? {
          body: {
            cursor: "c2",
            data: [FRAME, note("1", "<p>Pairing</p>", "100")],
          },
          status: 200,
        }
      : {
          body: {
            data: [
              note("2", "<p>Loose idea</p>"),
              {
                data: { url: "https://example.com/v" },
                id: "3",
                type: "embed",
              },
            ],
          },
          status: 200,
        };
  });
  const result = await run(
    call(readBoard, { account: "work", board_id: "uXjVOD6Lu8c=" })
  );
  assert.deepEqual(
    sent.map((request) => request.query?.cursor ?? null),
    [null, null, "c2"]
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.items.length, 4);
  assert.equal(result.success.truncated, false);
  assert.equal(
    result.success.text,
    [
      "# Retro",
      "- sticky note: Loose idea\n- embed: https://example.com/v",
      "## Went well\n- sticky note: Pairing",
    ].join("\n\n")
  );
});

test("reading a board stops at max_items and says it did", async () => {
  const { run, sent } = withConnect(functions, (request) =>
    request.path.endsWith("/items")
      ? {
          body: { cursor: "more", data: [note("1", "a"), note("2", "b")] },
          status: 200,
        }
      : { body: BOARD, status: 200 }
  );
  const result = await run(
    call(readBoard, { board_id: "uXjVOD6Lu8c=", max_items: 3 })
  );
  assert.equal(sent.length, 3);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.items.length, 3);
  assert.equal(result.success.truncated, true);
});

test("a sticky note goes up as escaped HTML with only what was given", async () => {
  const { run, sent } = withConnect(functions, {
    body: note("7", "<p>a &lt;b&gt;</p>"),
    status: 201,
  });
  const result = await run(
    call(createStickyNote, {
      board_id: "uXjVOD6Lu8c=",
      color: "yellow",
      content: "a <b>",
      frame_id: "100",
      x: 5,
    })
  );
  assert.deepEqual(sent, [
    {
      body: {
        data: { content: "<p>a &lt;b&gt;</p>" },
        parent: { id: "100" },
        position: { x: 5, y: 0 },
        style: { fillColor: "yellow" },
      },
      method: "POST",
      path: "/v2/boards/uXjVOD6Lu8c%3D/sticky_notes",
      service: "miro",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.text, "a <b>");
});

test("an answer Miro refuses reaches the caller as a typed failure with its status", async () => {
  const { run } = withConnect(functions, {
    body: {
      code: "2.0703",
      message: "Board not found",
      status: 404,
      type: "error",
    },
    status: 404,
  });
  const result = await run(call(getBoard, { board_id: "uXjVOD6Lu8c=" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  // Its status in connect's words, never "Board not found" as the service said it.
  assert.deepEqual(refusedWith(result.failure), {
    code: "other",
    status: 404,
  });
  assert.ok(!result.failure.message.includes("Board not found"));
});

test("a team's boards are asked for the last changed first", async () => {
  const { run, sent } = withConnect(functions, {
    body: { data: [] },
    status: 200,
  });
  const result = await run(call(listBoards, { team_id: "t1" }));
  assert.deepEqual(sent[0]?.query, {
    limit: "20",
    sort: "last_modified",
    team_id: "t1",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { boards: [], next_offset: null, total: 0 });
});

test("numeric and named entities become characters, and an empty cursor ends the list", async () => {
  const { run } = withConnect(functions, {
    body: {
      cursor: "",
      data: [
        note("1", "<p>it&#x27;s &apos;fine&apos; &#8212; &amp;lt;b&gt;</p>"),
      ],
    },
    status: 200,
  });
  const result = await run(call(listItems, { board_id: "uXjVOD6Lu8c=" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.items[0]?.text, "it's 'fine' — &lt;b>");
  assert.equal(result.success.next_cursor, null);
});
