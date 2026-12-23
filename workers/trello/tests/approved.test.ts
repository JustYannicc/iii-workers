// The changes others on a board see: nothing is sent without the person's approval of exactly that
// call, nothing is changed when an id names something else than they read, and what goes to Trello
// once both hold. No engine, no gate, no Trello.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  copyCard,
  createAttachment,
  createBoard,
  invite,
  updateBoard,
  updateCheckItem,
  updateLabel,
  updateList,
} from "../src/contracts.ts";
import { changes } from "./changes.ts";
import {
  ATTACHMENT,
  ATTACHMENT_ANSWER,
  CARD,
  CHANGED_BOARD,
  CHECK_ITEM,
  fromSession,
  gate,
  LABEL,
  LIST_ID,
  ok,
  otherwise,
  SESSION,
  standIn,
  there,
  WHO,
} from "./fixtures.ts";

for (const one of changes) {
  test(`${one.id} sends nothing the person said no to`, async () => {
    assert.deepEqual(await one.denied(), { failure: "not_allowed", sent: [] });
  });

  test(`${one.id} changes nothing when the id names something else than the person read`, async () => {
    const { failure, said, sent } = await one.elsewhere();
    assert.equal(failure, "NotWhatWasApproved");
    // A failure ends up in traces: it never holds the words the person read.
    assert.doesNotMatch(
      said,
      /Roadmap|Quarterly report|To do|Before Friday|Ask Bentley|Can never go|Overdue|Deprecation|Organization Name/u
    );
    assert.deepEqual(
      sent.map(({ method }) => method),
      ["GET"]
    );
  });

  test(`${one.id} runs once when the person approved it, and keeps the contract's fields`, async () => {
    const { answer, failure, sent } = await one.approved();
    assert.deepEqual(answer, one.expected.answer);
    assert.equal(failure, "allow_used");
    assert.deepEqual(sent.at(-1)?.body, one.expected.body);
    assert.ok(sent.every(({ account }) => account === "work"));
  });

  test(`${one.id} hands Trello's refusal on without its words`, async () => {
    assert.deepEqual(await one.refused(), { code: "other", status: 403 });
  });

  test(`${one.id} tells the person approving it what it does`, async () => {
    assert.equal(await one.line(), one.expected.line);
  });
}

const board = { board_id: "dQHqCohZ", board_name: "Roadmap" };
const card = { card_id: "AbCd1234", card_name: CARD.name };

test("inviting by username adds the member behind it, in the role given", async () => {
  gate.clear();
  const input = { ...board, role: "observer" as const, username: WHO.username };
  gate.allow(invite, input, SESSION);
  const { run, sent } = standIn((asked) => ok(there(asked)));
  const result = await run(call(invite, input, fromSession));
  assert.ok(result._tag === "Success");
  assert.deepEqual(sent.map(wentTo), [
    "GET /1/boards/dQHqCohZ?fields=name",
    "GET /1/members/bentleycook?fields=username",
    "PUT /1/boards/dQHqCohZ/members/53baf533e697a982248cd73f",
  ]);
  // Never allowBillableGuest: a guest the person would pay for is refused by Trello.
  assert.deepEqual(sent[2]?.body, { type: "observer" });
});

test("a board is private, and in the Workspace Trello picks, unless said otherwise", async () => {
  gate.clear();
  const input = { name: "Roadmap" };
  gate.allow(createBoard, input, SESSION);
  const { run, sent } = standIn(ok(CHANGED_BOARD));
  const result = await run(call(createBoard, input, fromSession));
  assert.ok(result._tag === "Success");
  assert.deepEqual(sent, [
    {
      body: { name: "Roadmap", prefs_permissionLevel: "private" },
      method: "POST",
      path: "/1/boards/",
      service: "trello",
    },
  ]);
});

test("a copy keeps everything unless told, and goes only into the list the person read about", async () => {
  gate.clear();
  const input = { ...card, to_list_id: LIST_ID, to_list_name: "To do" };
  gate.allow(copyCard, input, SESSION);
  const whole = standIn((asked) => ok(there(asked)));
  await whole.run(call(copyCard, input, fromSession));
  assert.deepEqual(whole.sent.at(-1)?.body, {
    idCardSource: CARD.id,
    idList: LIST_ID,
    keepFromSource: "all",
  });

  gate.allow(copyCard, input, SESSION);
  const { run, sent } = standIn((asked) =>
    ok(asked.path.startsWith("/1/lists/") ? otherwise(asked) : there(asked))
  );
  const result = await run(call(copyCard, input, fromSession));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "NotWhatWasApproved");
  assert.ok(sent.every(({ method }) => method === "GET"));
});

test("a list moves only to the board, and a board only to the Workspace, the person read about", async () => {
  gate.clear();
  const list = {
    id: LIST_ID,
    name_now: "To do",
    to_board_id: "dQHqCohZ",
    to_board_name: "Roadmap",
  };
  gate.allow(updateList, list, SESSION);
  const lists = standIn((asked) =>
    ok(asked.path.startsWith("/1/boards/") ? otherwise(asked) : there(asked))
  );
  const moved = await lists.run(call(updateList, list, fromSession));
  assert.ok(moved._tag === "Failure");
  assert.equal(moved.failure._tag, "NotWhatWasApproved");
  assert.ok(lists.sent.every(({ method }) => method === "GET"));

  const move = {
    ...board,
    workspace_id: "5abbe4b7ddc1b351ef961419",
    workspace_name: "Organization Name",
  };
  gate.allow(updateBoard, move, SESSION);
  const boards = standIn((asked) =>
    ok(
      asked.path.startsWith("/1/organizations/")
        ? otherwise(asked)
        : there(asked)
    )
  );
  const taken = await boards.run(call(updateBoard, move, fromSession));
  assert.ok(taken._tag === "Failure");
  assert.equal(taken.failure._tag, "NotWhatWasApproved");
  assert.ok(boards.sent.every(({ method }) => method === "GET"));
});

test("a new attachment that comes back by itself is read as one in a list is", async () => {
  gate.clear();
  const input = { ...card, url: ATTACHMENT.url };
  gate.allow(createAttachment, input, SESSION);
  const { run } = standIn((asked) =>
    ok(asked.method === "GET" ? there(asked) : ATTACHMENT_ANSWER)
  );
  const result = await run(call(createAttachment, input, fromSession));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, ATTACHMENT);
});

test("a change that names nothing to change, or half of something, is refused before anything is sent", async () => {
  const { run, sent } = standIn(ok(null));
  const results = [
    await run(call(updateBoard, board)),
    await run(call(updateBoard, { ...board, workspace_id: "w1" })),
    await run(call(createBoard, { name: "Roadmap", workspace_id: "w1" })),
    await run(call(updateList, { id: LIST_ID, name_now: "To do" })),
    await run(
      call(updateList, {
        id: LIST_ID,
        name_now: "To do",
        to_board_id: "dQHqCohZ",
      })
    ),
    await run(
      call(updateCheckItem, {
        card_id: "AbCd1234",
        id: CHECK_ITEM.id,
        name_now: CHECK_ITEM.name,
      })
    ),
    await run(
      call(updateLabel, { color_now: "yellow", id: LABEL.id, name_now: "" })
    ),
    await run(call(invite, board)),
    await run(
      call(invite, { ...board, email: "a@example.com", username: "bo" })
    ),
    await run(call(createAttachment, { ...card, url: "file:///etc/hosts" })),
  ];
  assert.ok(results.every(({ _tag }) => _tag === "Failure"));
  assert.deepEqual(sent, []);
});
