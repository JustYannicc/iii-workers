// The writes on a test worker with a stand-in for connect: exactly what they ask Trello to change,
// and nothing that was not given. No engine, no connect, no Trello.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import { createCardLive, updateCardLive } from "../src/cards.ts";
import { createCard, updateCard } from "../src/contracts.ts";
import { CARD } from "./fixtures.ts";

const functions = serve(createCardLive, updateCardLive);
const LABEL = "5abbe4b7ddc1b351ef961430";
const OTHER_LABEL = "5abbe4b7ddc1b351ef961431";

test("creating a card sends only the given fields, with Trello's names and joined ids", async () => {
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

test("a card without a title is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions, { body: CARD, status: 200 });
  const result = await run(
    call(createCard, { list_id: CARD.idList, name: "" })
  );
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});

test("updating a card moves, archives and clears only what was asked", async () => {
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
  // The card and the list are on one board, which is looked at first, then what is replaced.
  assert.deepEqual(sent.slice(0, 3).map(wentTo), [
    "GET /1/lists/5abbe4b7ddc1b351ef961416?fields=idBoard",
    `GET /1/cards/${CARD.id}?fields=idBoard`,
    `GET /1/cards/${CARD.id}?fields=desc%2Cdue%2CidLabels%2CidList%2Cname`,
  ]);
  assert.deepEqual(sent.slice(3), [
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

test("an update that changes nothing is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions, { body: CARD, status: 200 });
  const result = await run(call(updateCard, { account: "work", id: CARD.id }));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});
