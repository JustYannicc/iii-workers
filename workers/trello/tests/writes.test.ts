// The writes on a test worker with a stand-in for connect: exactly what they ask Trello to change,
// and nothing that was not given. No engine, no connect, no Trello.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call, serve } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import {
  createCardLive,
  createCommentLive,
  updateCardLive,
} from "../src/cards.ts";
import { createCard, createComment, updateCard } from "../src/contracts.ts";
import { CARD } from "./fixtures.ts";

const functions = serve(createCardLive, updateCardLive, createCommentLive);
const LABEL = "5abbe4b7ddc1b351ef961430";
const OTHER_LABEL = "5abbe4b7ddc1b351ef961431";

await test("creating a card sends only the given fields, with Trello's names and joined ids", async () => {
  const { run, sent } = withConnect(functions, { body: CARD, status: 200 });
  const result = await run(
    call(createCard, {
      account: "work",
      label_ids: [LABEL, OTHER_LABEL],
      list_id: CARD.idList,
      name: "Quarterly report",
      pos: "top",
    })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      body: {
        idLabels: `${LABEL},${OTHER_LABEL}`,
        idList: CARD.idList,
        name: "Quarterly report",
        pos: "top",
      },
      method: "POST",
      path: "/1/cards",
      service: "trello",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.id, CARD.id);
});

await test("a card without a title is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions, { body: CARD, status: 200 });
  const result = await run(
    call(createCard, { list_id: CARD.idList, name: "" })
  );
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});

await test("updating a card moves, archives and clears only what was asked", async () => {
  const { run, sent } = withConnect(functions, { body: CARD, status: 200 });
  await run(
    call(updateCard, {
      closed: true,
      due: null,
      due_complete: true,
      id: CARD.id,
      label_ids: [],
      list_id: "5abbe4b7ddc1b351ef961416",
    })
  );
  assert.deepEqual(sent, [
    {
      body: {
        closed: true,
        due: null,
        dueComplete: true,
        idLabels: "",
        idList: "5abbe4b7ddc1b351ef961416",
      },
      method: "PUT",
      path: `/1/cards/${CARD.id}`,
      service: "trello",
    },
  ]);
});

await test("an update that changes nothing is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions, { body: CARD, status: 200 });
  const result = await run(call(updateCard, { account: "work", id: CARD.id }));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});

await test("a comment goes on the card, and comes back as its text, time and id", async () => {
  const { run, sent } = withConnect(functions, {
    body: {
      data: { card: { id: CARD.id }, text: "Looks good" },
      date: "2026-12-08T10:00:00.000Z",
      id: "5abbe4b7ddc1b351ef961440",
      idMemberCreator: "5abbe4b7ddc1b351ef961401",
      type: "commentCard",
    },
    status: 200,
  });
  const result = await run(
    call(createComment, { card_id: CARD.id, text: "Looks good" })
  );
  assert.deepEqual(sent, [
    {
      body: { text: "Looks good" },
      method: "POST",
      path: `/1/cards/${CARD.id}/actions/comments`,
      service: "trello",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    date: "2026-12-08T10:00:00.000Z",
    id: "5abbe4b7ddc1b351ef961440",
    text: "Looks good",
  });
});
