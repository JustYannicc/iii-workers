// The changes that run without asking, since they can be taken back and show nobody anything new:
// what goes to Trello, what comes back, and what each refuses because it belongs to a function that
// asks. A refusal names that function and nothing is changed. What Trello tells people of is in
// https://support.atlassian.com/trello/docs/receiving-trello-notifications/. No engine, no Trello.
import assert from "node:assert/strict";

import { refusedWith, wentTo } from "connect/testing";
import type { Sent } from "connect/testing";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  AsksFirst,
  createBoard,
  createCard,
  createCheckItem,
  createChecklist,
  createLabel,
  createList,
  createOwnAttachment,
  updateBoard,
  updateCard,
  updateCheckItem,
  updateLabel,
  updateList,
} from "../src/contracts.ts";
import {
  ATTACHMENT,
  ATTACHMENT_ANSWER,
  BOARD,
  BOARD_ID,
  CARD,
  CARD_KEPT,
  CHANGED_BOARD,
  CHECK_ITEM,
  CHECK_ITEM_ANSWER,
  CHECKLIST,
  gate,
  LABEL,
  LIST,
  LIST_ID,
  ok,
  standIn,
  there,
  WHO,
  WORKSPACE,
} from "./fixtures.ts";
import type { Json } from "./fixtures.ts";

type Run = Effect.Effect<unknown, { readonly _tag: string }, IIIWorker>;

const account = "work";
const board = { account, board_id: "dQHqCohZ" };
const card = { account, card_id: "AbCd1234" };
const item = { ...card, id: CHECK_ITEM.id };
const DUE = "2026-12-24T17:00:00Z";
const ITEM = "/1/cards/AbCd1234/checkItem/5dc9b509f02f4314edc4303a";

interface Runs {
  readonly name: string;
  readonly effect: Run;
  readonly answered: Json;
  readonly kept: Json;
  readonly body: Json;
  readonly paths: readonly string[];
}

const runs: readonly Runs[] = [
  {
    answered: CHANGED_BOARD,
    body: {
      defaultLists: false,
      desc: BOARD.desc,
      idOrganization: WORKSPACE.id,
      name: "Roadmap",
      prefs_permissionLevel: "private",
    },
    effect: call(createBoard, {
      account,
      default_lists: false,
      desc: BOARD.desc,
      name: "Roadmap",
      visibility: "private",
      workspace_id: WORKSPACE.id,
    }),
    kept: CHANGED_BOARD,
    name: "a private board",
    paths: ["POST /1/boards/"],
  },
  {
    answered: { ...BOARD, name: "Old roadmap" },
    body: { name: "Old roadmap" },
    effect: call(updateBoard, { ...board, name: "Old roadmap" }),
    kept: { ...CHANGED_BOARD, name: "Old roadmap" },
    name: "a board's new name",
    paths: ["PUT /1/boards/dQHqCohZ"],
  },
  {
    answered: { ...BOARD, closed: true },
    body: { closed: true },
    effect: call(updateBoard, { ...board, closed: true }),
    kept: { ...CHANGED_BOARD, closed: true },
    name: "archiving a board",
    paths: ["PUT /1/boards/dQHqCohZ"],
  },
  {
    answered: BOARD,
    body: {},
    effect: call(updateBoard, { ...board, visibility: "private" }),
    kept: CHANGED_BOARD,
    name: "making a board private",
    paths: ["PUT /1/boards/dQHqCohZ?prefs%2FpermissionLevel=private"],
  },
  {
    answered: { ...LIST, limits: {} },
    body: { idBoard: BOARD_ID, name: "To do", pos: "bottom" },
    effect: call(createList, { ...board, name: "To do", pos: "bottom" }),
    kept: LIST,
    name: "a new list",
    paths: [
      "GET /1/boards/dQHqCohZ?fields=idOrganization%2Cname",
      "POST /1/lists",
    ],
  },
  {
    answered: { ...LIST, closed: true, name: "Next", subscribed: false },
    body: { closed: true, name: "Next", pos: "top" },
    effect: call(updateList, {
      account,
      closed: true,
      id: LIST_ID,
      name: "Next",
      pos: "top",
    }),
    kept: { ...LIST, closed: true, name: "Next" },
    name: "a list renamed, placed and archived",
    paths: ["PUT /1/lists/5abbe4b7ddc1b351ef961415"],
  },
  {
    answered: {
      id: CHECKLIST.id,
      idBoard: BOARD_ID,
      idCard: CARD.id,
      name: "Before Friday",
      pos: 16_384,
    },
    body: { name: "Before Friday" },
    effect: call(createChecklist, { ...card, name: "Before Friday" }),
    kept: { checkItems: [], id: CHECKLIST.id, name: "Before Friday" },
    name: "a new checklist",
    paths: ["POST /1/cards/AbCd1234/checklists"],
  },
  {
    answered: { ...CHECK_ITEM_ANSWER, state: "complete" },
    body: { checked: true, name: "Ask Bentley", pos: "bottom" },
    effect: call(createCheckItem, {
      account,
      checked: true,
      checklist_id: CHECKLIST.id,
      name: "Ask Bentley",
      pos: "bottom",
    }),
    kept: { ...CHECK_ITEM, state: "complete" },
    name: "a new item",
    paths: ["POST /1/checklists/5dc9b507756e182c76007621/checkItems"],
  },
  {
    answered: { ...CHECK_ITEM_ANSWER, name: "Mail bo@example.com" },
    body: { name: "Mail bo@example.com", pos: "top" },
    effect: call(updateCheckItem, {
      ...item,
      name: "Mail bo@example.com",
      pos: "top",
    }),
    kept: { ...CHECK_ITEM, name: "Mail bo@example.com" },
    name: "an item reworded with an address, which mentions nobody",
    paths: [`PUT ${ITEM}`],
  },
  {
    answered: { ...CHECK_ITEM_ANSWER, state: "complete" },
    body: { state: "complete" },
    effect: call(updateCheckItem, { ...item, checked: true }),
    kept: { ...CHECK_ITEM, state: "complete" },
    name: "an item ticked",
    paths: [`PUT ${ITEM}`],
  },
  {
    answered: { ...CHECK_ITEM_ANSWER, due: "2026-12-24T17:00:00.000Z" },
    body: { due: DUE },
    effect: call(updateCheckItem, { ...item, due: DUE }),
    kept: { ...CHECK_ITEM, due: "2026-12-24T17:00:00.000Z" },
    name: "a new date on an item",
    paths: [`PUT ${ITEM}`],
  },
  {
    answered: { ...LABEL, idBoard: BOARD_ID, limits: {} },
    body: { color: "yellow", idBoard: BOARD_ID, name: "Overdue" },
    effect: call(createLabel, { ...board, color: "yellow", name: "Overdue" }),
    kept: LABEL,
    name: "a new label",
    paths: [
      "GET /1/boards/dQHqCohZ?fields=idOrganization%2Cname",
      "POST /1/labels",
    ],
  },
  {
    answered: { ...LABEL, color: null, idBoard: BOARD_ID, name: "Late" },
    body: { color: null, name: "Late" },
    effect: call(updateLabel, {
      account,
      color: null,
      id: LABEL.id,
      name: "Late",
    }),
    kept: { ...LABEL, color: null, name: "Late" },
    name: "a label changed",
    paths: ["PUT /1/labels/5abbe4b7ddc1b351ef961431"],
  },
  {
    answered: [ATTACHMENT_ANSWER],
    body: { name: ATTACHMENT.name, url: ATTACHMENT.url },
    effect: call(createOwnAttachment, {
      ...card,
      name: ATTACHMENT.name,
      url: ATTACHMENT.url,
    }),
    kept: ATTACHMENT,
    name: "a link on a private board only the person is on",
    paths: [
      "GET /1/cards/AbCd1234?fields=idBoard",
      "GET /1/boards/5abbe4b7ddc1b351ef961414?fields=prefs",
      "GET /1/boards/5abbe4b7ddc1b351ef961414/memberships?member=true&member_fields=fullName%2Cusername",
      "POST /1/cards/AbCd1234/attachments",
    ],
  },
  {
    answered: CARD,
    body: { idList: LIST_ID, name: "Quarterly report" },
    effect: call(createCard, {
      account,
      list_id: LIST_ID,
      member_ids: [],
      name: "Quarterly report",
    }),
    kept: CARD_KEPT,
    name: "a new card with nobody on it",
    paths: ["POST /1/cards"],
  },
  {
    answered: CARD,
    body: { idList: LIST_ID, pos: "top" },
    effect: call(updateCard, {
      account,
      id: "AbCd1234",
      list_id: LIST_ID,
      pos: "top",
    }),
    kept: CARD_KEPT,
    name: "a card moved within its board",
    paths: [
      "GET /1/lists/5abbe4b7ddc1b351ef961415?fields=idBoard",
      "GET /1/cards/AbCd1234?fields=idBoard",
      "PUT /1/cards/AbCd1234",
    ],
  },
];

for (const { answered, body, effect, kept, name, paths } of runs) {
  test(`${name} goes out without asking, and keeps the contract's fields`, async () => {
    gate.clear();
    const { run, sent } = standIn((asked) =>
      ok(asked.method === "GET" ? there(asked) : answered)
    );
    const result = await run(effect);
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success, kept);
    assert.deepEqual(sent.map(wentTo), paths);
    assert.deepEqual(sent.at(-1)?.body, body);
    assert.ok(sent.every((asked) => asked.account === "work"));
  });

  test(`${name}: Trello's refusal comes back without its words`, async () => {
    const { run } = standIn((asked) =>
      asked.method === "GET"
        ? ok(there(asked))
        : { body: "words of the service", status: 403 }
    );
    const result = await run(effect);
    assert.ok(result._tag === "Failure");
    assert.deepEqual(refusedWith(result.failure), {
      code: "other",
      status: 403,
    });
    assert.ok(!JSON.stringify(result.failure).includes("words of the service"));
  });
}

const ADA = {
  fullName: "Ada",
  id: "5abbe4b7ddc1b351ef961499",
  username: "ada",
};
const on = (who: typeof ADA, memberType: string) => ({
  id: `m-${who.id}`,
  member: who,
  memberType,
  unconfirmed: true,
});

/** Trello with `json` at paths that end so, and the usual elsewhere. */
const having =
  (end: string, json: Json, fields?: string) =>
  (sent: Sent): Json =>
    sent.path.endsWith(end) &&
    (fields === undefined || sent.query?.fields === fields)
      ? json
      : there(sent);

const shared = having("/memberships", [on(WHO, "admin"), on(ADA, "normal")]);
const seen = (permissionLevel: string) =>
  having("", { prefs: { permissionLevel } }, "prefs");

const refusals: readonly (readonly [
  name: string,
  effect: Run,
  has: (sent: Sent) => Json,
  function_id: string,
  reason: AsksFirst["reason"],
])[] = [
  [
    "making a public board",
    call(createBoard, { account, name: "Roadmap", visibility: "public" }),
    there,
    "trello::boards::open-up",
    "opens_up",
  ],
  [
    "making a board its Workspace sees",
    call(createBoard, { account, name: "Roadmap", visibility: "org" }),
    there,
    "trello::boards::open-up",
    "opens_up",
  ],
  [
    "showing a private board to its Workspace",
    call(updateBoard, { ...board, visibility: "org" }),
    seen("private"),
    "trello::boards::open-up",
    "opens_up",
  ],
  [
    "showing a board seen by nobody Trello names to its Workspace",
    call(updateBoard, { ...board, visibility: "org" }),
    seen("enterprise"),
    "trello::boards::open-up",
    "opens_up",
  ],
  [
    "making a Workspace's board public",
    call(updateBoard, { ...board, visibility: "public" }),
    seen("org"),
    "trello::boards::open-up",
    "opens_up",
  ],
  [
    "bringing a board back",
    call(updateBoard, { ...board, closed: false }),
    there,
    "trello::boards::reopen",
    "reopens",
  ],
  [
    "moving a board to a Workspace",
    call(updateBoard, { ...board, workspace_id: WORKSPACE.id }),
    there,
    "trello::boards::move",
    "moves_workspace",
  ],
  [
    "moving a list to another board",
    call(updateList, { account, id: LIST_ID, to_board_id: "Other123" }),
    there,
    "trello::lists::move",
    "other_board",
  ],
  [
    "moving a card to a list of another board",
    call(updateCard, { account, id: "AbCd1234", list_id: LIST_ID }),
    having(LIST_ID, { idBoard: ADA.id }),
    "trello::cards::move",
    "other_board",
  ],
  [
    "putting someone on a card",
    call(updateCard, { account, id: "AbCd1234", member_ids: [ADA.id] }),
    there,
    "trello::cards::set-members",
    "members",
  ],
  [
    "taking everyone off a card",
    call(updateCard, { account, id: "AbCd1234", member_ids: [] }),
    there,
    "trello::cards::set-members",
    "members",
  ],
  [
    "making a card for someone",
    call(createCard, {
      account,
      list_id: LIST_ID,
      member_ids: [ADA.id],
      name: "Quarterly report",
    }),
    there,
    "trello::cards::set-members",
    "members",
  ],
  [
    "making an item for someone",
    call(createCheckItem, {
      account,
      checklist_id: CHECKLIST.id,
      name: "Ask",
      username: "ada",
    }),
    there,
    "trello::check-items::update-telling",
    "assigns",
  ],
  [
    "making an item that mentions someone",
    call(createCheckItem, {
      account,
      checklist_id: CHECKLIST.id,
      name: "@ada to look",
    }),
    there,
    "trello::check-items::update-telling",
    "mentions",
  ],
  [
    "rewording an item to mention someone",
    call(updateCheckItem, { ...item, name: "Ask (@ada)" }),
    there,
    "trello::check-items::update-telling",
    "mentions",
  ],
  [
    "taking an item from someone",
    call(updateCheckItem, { ...item, username: null }),
    there,
    "trello::check-items::update-telling",
    "assigns",
  ],
  [
    "a link on a board others are on",
    call(createOwnAttachment, { ...card, url: ATTACHMENT.url }),
    shared,
    "trello::attachments::create",
    "shared_board",
  ],
  [
    "a link on a public board only the person is on",
    call(createOwnAttachment, { ...card, url: ATTACHMENT.url }),
    seen("public"),
    "trello::attachments::create",
    "shared_board",
  ],
];

for (const [name, effect, has, function_id, reason] of refusals) {
  test(`${name} is left to ${function_id}, and nothing is changed`, async () => {
    const { run, sent } = standIn((asked) => ok(has(asked)));
    const result = await run(effect);
    assert.ok(
      result._tag === "Failure" && result.failure instanceof AsksFirst,
      JSON.stringify(result)
    );
    const { failure } = result;
    assert.deepEqual(
      { function_id: failure.function_id, reason: failure.reason },
      { function_id, reason }
    );
    assert.ok(failure.message.includes(function_id));
    // A failure ends up in traces: it never holds what was asked for in words.
    assert.doesNotMatch(
      `${failure.message}${JSON.stringify(failure)}`,
      /Roadmap|Quarterly|@ada|to look|\bada\b/u
    );
    assert.ok(sent.every(({ method }) => method === "GET"));
  });
}

test("a public board is shown to its Workspace alone without asking", async () => {
  const { run } = standIn((asked) =>
    ok(
      asked.method === "GET"
        ? { prefs: { permissionLevel: "public" } }
        : { ...CHANGED_BOARD, prefs: { permissionLevel: "org" } }
    )
  );
  const result = await run(call(updateBoard, { ...board, visibility: "org" }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
});
