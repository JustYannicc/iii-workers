// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Effect } from "effect";
import { call, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { getMemberLive, listListsLive } from "../src/boards.ts";
import {
  createCommentLive,
  getCardLive,
  listCardsLive,
  updateCardLive,
} from "../src/cards.ts";
import {
  createComment,
  getCard,
  getMember,
  listAttachments,
  listBoardMembers,
  listCards,
  listChecklists,
  listComments,
  listLabels,
  listLists,
  updateCard,
} from "../src/contracts.ts";
import { changes } from "./changes.ts";
import { ok, standIn } from "./fixtures.ts";

const functions = serve(
  getMemberLive,
  listListsLive,
  listCardsLive,
  getCardLive,
  updateCardLive,
  createCommentLive
);

// Ids and short links are letters, digits, _ and - (connect/service's Id), so nothing in them
// needs encoding; a username is one too.
const BOARD = "AbCd_12-x";
const LIST = "5abbe4b7ddc1b351ef961415";
const CARD = "Card_1-a";

const CARD_FIELDS =
  "fields=closed%2CdateLastActivity%2Cdesc%2Cdue%2CdueComplete%2CidBoard%2CidLabels%2CidList%2CidMembers%2Clabels%2Cname%2Cpos%2Curl";

type Case = readonly [
  name: string,
  effect: Effect.Effect<unknown, unknown, IIIWorker>,
  expected: readonly string[],
];

const cases: readonly Case[] = [
  [
    "getting the connected member",
    call(getMember, { account: "work" }),
    ["GET /1/members/me?fields=fullName%2Curl%2Cusername"],
  ],
  [
    "getting a member by username",
    call(getMember, { account: "work", id: "ada_l-1" }),
    ["GET /1/members/ada_l-1?fields=fullName%2Curl%2Cusername"],
  ],
  [
    "listing a board's lists",
    call(listLists, { account: "work", board_id: BOARD }),
    [
      "GET /1/boards/AbCd_12-x/lists?fields=closed%2CidBoard%2Cname%2Cpos&filter=open",
    ],
  ],
  [
    "listing a board's open cards",
    call(listCards, { account: "work", board_id: BOARD }),
    [`GET /1/boards/AbCd_12-x/cards/open?${CARD_FIELDS}`],
  ],
  [
    "listing a board's archived cards",
    call(listCards, { account: "work", board_id: BOARD, filter: "closed" }),
    [`GET /1/boards/AbCd_12-x/cards/closed?${CARD_FIELDS}`],
  ],
  [
    "listing a list's cards",
    call(listCards, { account: "work", list_id: LIST }),
    [`GET /1/lists/5abbe4b7ddc1b351ef961415/cards?${CARD_FIELDS}`],
  ],
  [
    "getting a card",
    call(getCard, { account: "work", id: CARD }),
    [`GET /1/cards/Card_1-a?${CARD_FIELDS}`],
  ],
  [
    "updating a card",
    call(updateCard, { account: "work", closed: true, id: CARD }),
    ["PUT /1/cards/Card_1-a"],
  ],
  [
    "commenting on a card",
    call(createComment, { account: "work", card_id: CARD, text: "a b/c" }),
    ["POST /1/cards/Card_1-a/actions/comments"],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(functions, { body: {}, status: 200 });
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}

const reads: readonly Case[] = [
  [
    "a card's checklists",
    call(listChecklists, { card_id: CARD }),
    [
      "GET /1/cards/Card_1-a/checklists?checkItem_fields=due%2Cname%2Cstate&fields=name",
    ],
  ],
  [
    "a card's comments, the second page",
    call(listComments, { card_id: CARD, page: 1 }),
    [
      "GET /1/cards/Card_1-a/actions?fields=data%2Cdate&filter=commentCard&memberCreator_fields=fullName%2Cusername&page=1",
    ],
  ],
  [
    "a card's attachments",
    call(listAttachments, { card_id: CARD }),
    ["GET /1/cards/Card_1-a/attachments?fields=date%2CisUpload%2Cname%2Curl"],
  ],
  [
    "a board's labels",
    call(listLabels, { board_id: BOARD }),
    ["GET /1/boards/AbCd_12-x/labels?fields=color%2Cname&limit=1000"],
  ],
  [
    "a board's members",
    call(listBoardMembers, { board_id: BOARD }),
    [
      "GET /1/boards/AbCd_12-x/memberships?member=true&member_fields=fullName%2Cusername",
    ],
  ],
];

for (const [name, effect, expected] of reads) {
  test(`${name}: ${expected.join(", ")}`, async () => {
    const { run, sent } = standIn(ok([]));
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}

for (const one of changes) {
  test(`${one.id} sends ${one.expected.paths.join(", ")}`, async () => {
    const { sent } = await one.approved();
    assert.deepEqual(sent.map(wentTo), one.expected.paths);
  });
}
