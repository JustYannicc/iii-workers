// The handlers: each is one request through connect, decoded with what Miro answers and shaped
// into the function's output. Reading a board is the one that pages.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  board,
  BoardPage,
  item,
  ItemPage,
  markdown,
  MiroBoard,
  MiroItem,
} from "./answers.ts";
import {
  createStickyNote,
  createText,
  getBoard,
  getItem,
  listBoards,
  listItems,
  readBoard,
} from "./contracts.ts";
import type { Item } from "./contracts.ts";
import { service } from "./service.ts";

const boardPath = (id: string) => ({
  params: { board: id },
  path: `/v2/boards/{board}`,
});
const READ_ITEMS = 1000;
const PAGE = 50;

export const listBoardsLive = implement(listBoards, (input) =>
  service
    .send({
      account: input.account,
      method: "GET",
      path: "/v2/boards",
      query: {
        limit: input.limit ?? 20,
        offset: input.offset,
        query: input.query,
        // Miro sorts only a team's boards; without a team it lists the last opened first.
        sort: input.team_id === undefined ? undefined : "last_modified",
        team_id: input.team_id,
      },
    })
    .pipe(
      service.as(BoardPage),
      Effect.map((page) => {
        const size = page.size ?? page.data.length;
        const next = (page.offset ?? input.offset ?? 0) + size;
        const total = page.total ?? next;
        return {
          boards: page.data.map(board),
          next_offset: size > 0 && next < total ? next : null,
          total,
        };
      })
    )
);

const fetchBoard = (account: string | undefined, id: string) =>
  service
    .send({ account, method: "GET", ...boardPath(id) })
    .pipe(service.as(MiroBoard), Effect.map(board));

export const getBoardLive = implement(getBoard, ({ account, board_id }) =>
  fetchBoard(account, board_id)
);

const itemPage = (
  account: string | undefined,
  boardId: string,
  query: {
    readonly cursor?: string | undefined;
    readonly limit: number;
    readonly type?: string | undefined;
  }
) =>
  service
    .send({
      account,
      method: "GET",
      params: boardPath(boardId).params,
      path: `${boardPath(boardId).path}/items`,
      query,
    })
    .pipe(
      service.as(ItemPage),
      Effect.map((page) => ({
        items: page.data.map(item),
        // An empty cursor would start again from the first page.
        next_cursor:
          page.cursor === undefined ||
          page.cursor === null ||
          page.cursor === ""
            ? null
            : page.cursor,
      }))
    );

export const listItemsLive = implement(listItems, (input) =>
  itemPage(input.account, input.board_id, {
    cursor: input.cursor,
    limit: input.limit ?? PAGE,
    type: input.type,
  })
);

export const getItemLive = implement(
  getItem,
  ({ account, board_id, item_id }) =>
    service
      .send({
        account,
        method: "GET",
        params: { ...boardPath(board_id).params, item_id },
        path: `${boardPath(board_id).path}/items/{item_id}`,
      })
      .pipe(service.as(MiroItem), Effect.map(item))
);

export const readBoardLive = implement(readBoard, (input) =>
  Effect.gen(function* read() {
    const log = yield* EvlogLogger;
    const most = input.max_items ?? READ_ITEMS;
    const found = yield* fetchBoard(input.account, input.board_id);
    const items: Item[] = [];
    let cursor: string | undefined;
    let more = true;
    while (more && items.length < most) {
      const page = yield* itemPage(input.account, input.board_id, {
        cursor,
        limit: PAGE,
      });
      items.push(...page.items);
      cursor = page.next_cursor ?? undefined;
      more = cursor !== undefined;
    }
    const kept = items.slice(0, most);
    const truncated = more || items.length > most;
    log.set({ miro: { board: input.board_id, items: kept.length, truncated } });
    return {
      board: found,
      items: kept,
      text: markdown(found.name, kept),
      truncated,
    };
  })
);

// Miro takes a note's words as HTML; plain text is escaped so it says what was given.
const html = (words: string) =>
  words
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .split(/\r?\n/u)
    .map((part) => `<p>${part}</p>`)
    .join("");

interface Placement {
  readonly frame_id?: string | undefined;
  readonly x?: number | undefined;
  readonly y?: number | undefined;
}
const placed = ({ frame_id, x, y }: Placement) => ({
  ...(frame_id === undefined ? {} : { parent: { id: frame_id } }),
  ...(x === undefined && y === undefined
    ? {}
    : { position: { x: x ?? 0, y: y ?? 0 } }),
});

const created = (
  account: string | undefined,
  boardId: string,
  kind: "sticky_notes" | "texts",
  body: Record<string, unknown>
) =>
  Effect.gen(function* create() {
    const log = yield* EvlogLogger;
    const made = yield* service
      .send({
        account,
        body,
        method: "POST",
        params: { ...boardPath(boardId).params, kind },
        path: `${boardPath(boardId).path}/{kind}`,
      })
      .pipe(service.as(MiroItem), Effect.map(item));
    log.set({ miro: { board: boardId, created: made.id } });
    return made;
  });

export const createStickyNoteLive = implement(createStickyNote, (input) =>
  created(input.account, input.board_id, "sticky_notes", {
    data: { content: html(input.content) },
    ...(input.color === undefined ? {} : { style: { fillColor: input.color } }),
    ...placed(input),
  })
);

export const createTextLive = implement(createText, (input) =>
  created(input.account, input.board_id, "texts", {
    data: { content: html(input.content) },
    ...placed(input),
  })
);
