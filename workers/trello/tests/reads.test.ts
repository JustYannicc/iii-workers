// The reads on a test worker with a stand-in for connect: what they ask connect to send, and what
// they make of the answer. No engine, no connect, no Trello. The answers are shaped like the ones
// in Trello's REST reference.
import assert from "node:assert/strict";

import { refusedWith, withConnect } from "connect/testing";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import { getMemberLive, listBoardsLive, listListsLive } from "../src/boards.ts";
import { getCardLive, listCardsLive } from "../src/cards.ts";
import {
  getCard,
  getMember,
  listBoards,
  listCards,
  listLists,
  ServiceRefused,
  UnexpectedAnswer,
} from "../src/contracts.ts";
import { BOARD_ID, CARD, LIST_ID } from "./fixtures.ts";

const functions = serve(
  getMemberLive,
  listBoardsLive,
  listListsLive,
  listCardsLive,
  getCardLive
);

const { badges: _badges, ...card } = CARD;
const keptCard = {
  ...card,
  labels: [{ color: "green", id: "5abbe4b7ddc1b351ef961430", name: "" }],
};

test("who the account is: the connected member, and only the fields the contract keeps", async () => {
  const { run, sent } = withConnect(functions, {
    body: {
      fullName: "Ada Lovelace",
      id: "5abbe4b7ddc1b351ef961401",
      initials: "AL",
      url: "https://trello.com/ada",
      username: "ada",
    },
    status: 200,
  });
  const result = await run(call(getMember, { account: "work" }));
  assert.deepEqual(sent, [
    {
      account: "work",
      method: "GET",
      path: "/1/members/me",
      query: { fields: "fullName,url,username" },
      service: "trello",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    fullName: "Ada Lovelace",
    id: "5abbe4b7ddc1b351ef961401",
    url: "https://trello.com/ada",
    username: "ada",
  });
});

test("boards are the account's open ones unless asked otherwise", async () => {
  const board = {
    closed: false,
    dateLastActivity: null,
    desc: "",
    id: BOARD_ID,
    idOrganization: null,
    name: "Roadmap",
    url: "https://trello.com/b/AbCd1234/roadmap",
  };
  const { run, sent } = withConnect(functions, {
    body: [board],
    status: 200,
  });
  const result = await run(call(listBoards, {}));
  assert.equal(sent[0]?.path, "/1/members/me/boards");
  assert.equal(sent[0]?.query?.filter, "open");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { boards: [board] });

  await run(call(listBoards, { filter: "starred" }));
  assert.equal(sent[1]?.query?.filter, "starred");
});

test("a board's lists come from the board", async () => {
  const { run, sent } = withConnect(functions, {
    body: [
      { closed: false, id: LIST_ID, idBoard: BOARD_ID, name: "To do", pos: 1 },
    ],
    status: 200,
  });
  const result = await run(call(listLists, { board_id: BOARD_ID }));
  assert.deepEqual(sent, [
    {
      method: "GET",
      path: `/1/boards/${BOARD_ID}/lists`,
      query: { fields: "closed,idBoard,name,pos", filter: "open" },
      service: "trello",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.lists[0]?.name, "To do");
});

test("cards come from a board, by filter, or from a list", async () => {
  const { run, sent } = withConnect(functions, { body: [CARD], status: 200 });
  const ofBoard = await run(call(listCards, { board_id: BOARD_ID }));
  await run(call(listCards, { board_id: BOARD_ID, filter: "closed" }));
  await run(call(listCards, { list_id: LIST_ID }));
  assert.deepEqual(
    sent.map(({ path }) => path),
    [
      `/1/boards/${BOARD_ID}/cards/open`,
      `/1/boards/${BOARD_ID}/cards/closed`,
      `/1/lists/${LIST_ID}/cards`,
    ]
  );
  assert.ok(ofBoard._tag === "Success");
  assert.deepEqual(ofBoard.success, {
    cards: [keptCard],
    more: false,
    next_cursor: null,
  });
});

test("cards of neither or both a board and a list are refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions, { body: [], status: 200 });
  const neither = await run(call(listCards, {}));
  const both = await run(
    call(listCards, { board_id: BOARD_ID, list_id: LIST_ID })
  );
  const filtered = await run(
    call(listCards, { filter: "all", list_id: LIST_ID })
  );
  assert.ok(neither._tag === "Failure");
  assert.ok(both._tag === "Failure");
  assert.ok(filtered._tag === "Failure");
  assert.deepEqual(sent, []);
});

test("a card by its short link, and an id that is not one never reaches the address", async () => {
  const { run, sent } = withConnect(functions, { body: CARD, status: 200 });
  const result = await run(call(getCard, { id: "AbCd1234" }));
  assert.ok(result._tag === "Success");
  assert.equal(sent[0]?.path, "/1/cards/AbCd1234");
  const sneaky = await run(call(getCard, { id: "../members/me" }));
  assert.ok(sneaky._tag === "Failure");
  assert.equal(sent.length, 1);
});

test("Trello's refusal, in plain text as Trello sends it, reaches the caller with its status alone", async () => {
  const { run } = withConnect(functions, {
    body: "The requested resource was not found.",
    status: 404,
  });
  const result = await run(call(getCard, { id: "AbCd1234" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  // Its status in connect's words, never "requested resource" as the service said it.
  assert.deepEqual(refusedWith(result.failure), {
    code: "other",
    status: 404,
  });
  assert.ok(!result.failure.message.includes("requested resource"));
});

test("a label without a name, as Trello may send it, still reads as a card", async () => {
  const unnamed = {
    ...CARD,
    labels: [{ color: null, id: "5abbe4b7ddc1b351ef961431", name: null }],
  };
  const { run } = withConnect(functions, { body: unnamed, status: 200 });
  const result = await run(call(getCard, { id: CARD.id }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.labels[0]?.name, null);
});

test("another member by username goes into the address as given", async () => {
  const { run, sent } = withConnect(functions, {
    body: {
      fullName: "Bo",
      id: "5abbe4b7ddc1b351ef961402",
      url: "https://trello.com/bo_1",
      username: "bo_1",
    },
    status: 200,
  });
  await run(call(getMember, { id: "bo_1" }));
  assert.equal(sent[0]?.path, "/1/members/bo_1");
});

test("an answer that is not a card is an unexpected answer, not a card", async () => {
  const { run } = withConnect(functions, {
    body: { id: "x" },
    status: 200,
  });
  const result = await run(call(getCard, { id: "AbCd1234" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
  );
});

test("a board at Trello's card limit may have more", async () => {
  const { run } = withConnect(functions, {
    body: Array.from({ length: 1000 }, () => CARD),
    status: 200,
  });
  const result = await run(call(listCards, { board_id: BOARD_ID }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.more, true);
});

test("a list continues through long descriptions without losing a card", async () => {
  const cards = ["c1", "c2", "c3"].map((id) => ({
    ...CARD,
    desc: "x".repeat(55_000),
    id,
  }));
  const { run } = withConnect(functions, { body: cards, status: 200 });
  const first = await run(call(listCards, { list_id: LIST_ID, limit: 3 }));
  assert.ok(first._tag === "Success" && first.success.next_cursor !== null);
  assert.deepEqual(
    first.success.cards.map(({ id }) => id),
    ["c1"]
  );
  assert.equal(first.success.more, true);
  const second = await run(
    call(listCards, {
      cursor: first.success.next_cursor,
      limit: 1,
      list_id: LIST_ID,
    })
  );
  assert.ok(second._tag === "Success" && second.success.next_cursor !== null);
  assert.deepEqual(
    second.success.cards.map(({ id }) => id),
    ["c2"]
  );
  const last = await run(
    call(listCards, { cursor: second.success.next_cursor, list_id: LIST_ID })
  );
  assert.ok(last._tag === "Success");
  assert.deepEqual(
    last.success.cards.map(({ id }) => id),
    ["c3"]
  );
  assert.equal(last.success.next_cursor, null);
  assert.equal(last.success.more, false);
});

test("a full Trello window continues before its oldest id, even in board order", async () => {
  const cards = Array.from({ length: 1000 }, (_, index) => ({
    ...CARD,
    id: index.toString(16).padStart(24, "0"),
  }));
  const { run, sent } = withConnect(functions, ({ query }) => ({
    body: query?.before === undefined ? cards : [],
    status: 200,
  }));
  const page = await run(
    call(listCards, { board_id: BOARD_ID, cursor: ":999" })
  );
  assert.ok(page._tag === "Success" && page.success.next_cursor !== null);
  assert.equal(page.success.cards[0]?.id, cards.at(-1)?.id);
  const last = await run(
    call(listCards, { board_id: BOARD_ID, cursor: page.success.next_cursor })
  );
  assert.ok(last._tag === "Success");
  assert.equal(last.success.more, false);
  assert.equal(sent.at(-1)?.query?.before, cards[0]?.id);
});

test("a repeated card window says more without sending the caller in circles", async () => {
  const { run } = withConnect(functions, { body: [CARD], status: 200 });
  const result = await run(
    call(listCards, { cursor: `${CARD.id}:0`, list_id: LIST_ID })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    cards: [],
    more: true,
    next_cursor: null,
  });
});
