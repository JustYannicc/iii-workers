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
  FIRST_SCOPES,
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
    kept: {
      ...CHANGED_BOARD,
      before: { name: "Roadmap" },
      name: "Old roadmap",
    },
    name: "a board's new name",
    paths: [
      "GET /1/boards/dQHqCohZ?fields=desc%2Cname",
      "PUT /1/boards/dQHqCohZ",
    ],
  },
  {
    answered: { ...BOARD, closed: true },
    body: { closed: true },
    effect: call(updateBoard, { ...board, closed: true }),
    kept: { ...CHANGED_BOARD, closed: true },
    name: "archiving a board only the person sees",
    paths: [
      "GET /1/boards/dQHqCohZ?fields=prefs",
      "GET /1/boards/dQHqCohZ/memberships?member=true&member_fields=fullName%2Cusername",
      "GET /1/boards/dQHqCohZ?fields=enterpriseOwned%2CidOrganization",
      "GET /1/organizations/5abbe4b7ddc1b351ef961419?fields=idEnterprise",
      "GET /1/organizations/5abbe4b7ddc1b351ef961419/memberships?member=true",
      "PUT /1/boards/dQHqCohZ",
    ],
  },
  {
    answered: { ...BOARD, closed: false },
    body: { closed: false },
    effect: call(updateBoard, { ...board, closed: false }),
    kept: { ...CHANGED_BOARD, closed: false },
    name: "bringing back a board only the person sees",
    paths: [
      "GET /1/boards/dQHqCohZ?fields=prefs",
      "GET /1/boards/dQHqCohZ/memberships?member=true&member_fields=fullName%2Cusername",
      "GET /1/boards/dQHqCohZ?fields=enterpriseOwned%2CidOrganization",
      "GET /1/organizations/5abbe4b7ddc1b351ef961419?fields=idEnterprise",
      "GET /1/organizations/5abbe4b7ddc1b351ef961419/memberships?member=true",
      "PUT /1/boards/dQHqCohZ",
    ],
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
    kept: { ...LIST, before: { name: "To do" }, closed: true, name: "Next" },
    name: "a list renamed, placed and archived",
    paths: [
      "GET /1/lists/5abbe4b7ddc1b351ef961415?fields=name",
      "PUT /1/lists/5abbe4b7ddc1b351ef961415",
    ],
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
    kept: {
      ...CHECK_ITEM,
      before: { name: "Ask Bentley" },
      name: "Mail bo@example.com",
    },
    name: "an item reworded with an address, which mentions nobody",
    paths: [`GET ${ITEM}?fields=due%2Cname`, `PUT ${ITEM}`],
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
    kept: {
      ...CHECK_ITEM,
      before: { due: null },
      due: "2026-12-24T17:00:00.000Z",
    },
    name: "a new date on an item",
    paths: [`GET ${ITEM}?fields=due%2Cname`, `PUT ${ITEM}`],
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
    kept: {
      ...LABEL,
      before: { color: "yellow", name: "Overdue" },
      color: null,
      name: "Late",
    },
    name: "a label changed",
    paths: [
      "GET /1/labels/5abbe4b7ddc1b351ef961431?fields=color%2Cname%2CidBoard",
      "PUT /1/labels/5abbe4b7ddc1b351ef961431",
    ],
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
    name: "a link on a private board only the person can see",
    paths: [
      "GET /1/cards/AbCd1234?fields=idBoard",
      "GET /1/boards/5abbe4b7ddc1b351ef961414?fields=prefs",
      "GET /1/boards/5abbe4b7ddc1b351ef961414/memberships?member=true&member_fields=fullName%2Cusername",
      "GET /1/boards/5abbe4b7ddc1b351ef961414?fields=enterpriseOwned%2CidOrganization",
      "GET /1/organizations/5abbe4b7ddc1b351ef961419?fields=idEnterprise",
      "GET /1/organizations/5abbe4b7ddc1b351ef961419/memberships?member=true",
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
    kept: { ...CARD_KEPT, before: { list_id: LIST_ID } },
    name: "a card moved within its board",
    paths: [
      "GET /1/lists/5abbe4b7ddc1b351ef961415?fields=idBoard",
      "GET /1/cards/AbCd1234?fields=idBoard",
      "GET /1/cards/AbCd1234?fields=desc%2Cdue%2CidLabels%2CidList%2Cname",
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

const link: Run = call(createOwnAttachment, { ...card, url: ATTACHMENT.url });
// With a new name and description beside it, which a refusal leaves as they are too.
const archive: Run = call(updateBoard, {
  account,
  board_id: BOARD_ID,
  closed: true,
  desc: "Done",
  name: "Old roadmap",
});

/** Boards others see, or of which Trello does not say. */
const notAlone: readonly (readonly [
  where: string,
  has: (sent: Sent) => Json,
])[] = [
  ["a board others are on, invited ones included", shared],
  ["a board Trello lists nobody on", having("/memberships", [])],
  [
    "a private board of a Workspace others are in",
    having(`/organizations/${WORKSPACE.id}/memberships`, [
      on(WHO, "admin"),
      on(ADA, "admin"),
    ]),
  ],
  [
    "a private board of a Workspace Trello lists nobody in",
    having(`/organizations/${WORKSPACE.id}/memberships`, []),
  ],
  [
    "a private board an Enterprise owns",
    having(`/boards/${BOARD_ID}`, { ...BOARD, enterpriseOwned: true }),
  ],
  [
    "a private board in no Workspace, when Trello does not say an Enterprise owns it",
    having(`/boards/${BOARD_ID}`, { ...BOARD, idOrganization: null }),
  ],
  [
    "a private board in no Workspace, which an Enterprise owns",
    having(`/boards/${BOARD_ID}`, {
      ...BOARD,
      enterpriseOwned: true,
      idOrganization: null,
    }),
  ],
  [
    "a private board of a Workspace an Enterprise is above",
    having(`/organizations/${WORKSPACE.id}`, {
      idEnterprise: "617ac9070293e6612650e0ca",
    }),
  ],
  [
    "a private board of a Workspace Trello does not say an Enterprise is above",
    having(`/organizations/${WORKSPACE.id}`, {}),
  ],
  ["a public board only the person is on", seen("public")],
  ["a board its Workspace sees", seen("org")],
];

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
    "trello::boards::set-visibility",
    "other_audience",
  ],
  [
    "making a board its Workspace sees",
    call(createBoard, { account, name: "Roadmap", visibility: "org" }),
    there,
    "trello::boards::set-visibility",
    "other_audience",
  ],
  [
    "showing a private board to its Workspace",
    call(updateBoard, { ...board, visibility: "org" }),
    seen("private"),
    "trello::boards::set-visibility",
    "other_audience",
  ],
  [
    "making a public board private",
    call(updateBoard, { ...board, visibility: "private" }),
    seen("public"),
    "trello::boards::set-visibility",
    "other_audience",
  ],
  [
    "making a Workspace's board public",
    call(updateBoard, { ...board, visibility: "public" }),
    seen("org"),
    "trello::boards::set-visibility",
    "other_audience",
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
    "rewording an item to mention someone after an underline",
    call(updateCheckItem, { ...item, name: "Ask _@ada_" }),
    there,
    "trello::check-items::update-telling",
    "mentions",
  ],
  ...["Ask ＠ada", "日@ada", "Ask﹫ada", "Mail bo@example.com, then @ada"].map(
    (name) =>
      [
        `rewording an item to ${name}`,
        call(updateCheckItem, { ...item, name }),
        there,
        "trello::check-items::update-telling",
        "mentions",
      ] as const
  ),
  [
    "taking an item from someone",
    call(updateCheckItem, { ...item, username: null }),
    there,
    "trello::check-items::update-telling",
    "assigns",
  ],
  ...notAlone.flatMap(([where, has]) => [
    [
      `a link on ${where}`,
      link,
      has,
      "trello::attachments::create",
      "shared_board",
    ] as const,
    [
      `archiving ${where}`,
      archive,
      has,
      "trello::boards::archive-shared",
      "archives_shared",
    ] as const,
    [
      `bringing back ${where}`,
      call(updateBoard, { account, board_id: BOARD_ID, closed: false }),
      has,
      "trello::boards::reopen",
      "reopens",
    ] as const,
  ]),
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
    assert.match(failure.message, /in Trello/u);
    // A failure ends up in traces: it never holds what was asked for in words.
    assert.doesNotMatch(
      `${failure.message}${JSON.stringify(failure)}`,
      /Roadmap|Quarterly|@ada|to look|\bada\b/u
    );
    assert.ok(sent.every(({ method }) => method === "GET"));
  });
}

for (const [status, closed] of [
  [404, true],
  [400, true],
  [404, false],
] as const) {
  test(`an id that names no board is said to be none, and not left to the function that asks: ${status}, closed ${closed}`, async () => {
    const { run, sent } = standIn({ body: "The requested resource", status });
    const result = await run(call(updateBoard, { ...board, closed }));
    assert.ok(result._tag === "Failure");
    assert.equal(refusedWith(result.failure)?.status, status);
    assert.ok(sent.every(({ method }) => method === "GET"));
  });
}

test("a link goes on a private board in no Workspace without asking for one", async () => {
  const { run, sent } = standIn((asked) => {
    if (asked.method !== "GET") {
      return ok(ATTACHMENT_ANSWER);
    }
    return ok(
      asked.query?.fields === "enterpriseOwned,idOrganization"
        ? { ...BOARD, enterpriseOwned: false, idOrganization: null }
        : there(asked)
    );
  });
  const result = await run(link);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(sent.every(({ path }) => !path.startsWith("/1/organizations/")));
});

for (const [why, scopes, status] of [
  ["Trello refuses to list its members", undefined, 401],
  ["the sign-in has no right to read it", FIRST_SCOPES, 200],
] as const) {
  for (const [what, effect, function_id] of [
    ["a link", link, "trello::attachments::create"],
    ["archiving a board", archive, "trello::boards::archive-shared"],
  ] as const) {
    test(`${what} is left to the function that asks when ${why}`, async () => {
      const { run, sent } = standIn(
        (asked) =>
          asked.path.startsWith("/1/organizations/")
            ? { body: "unauthorized", status }
            : ok(there(asked)),
        scopes
      );
      const result = await run(effect);
      assert.ok(
        result._tag === "Failure" && result.failure instanceof AsksFirst
      );
      assert.equal(result.failure.function_id, function_id);
      assert.ok(sent.every(({ method }) => method === "GET"));
    });
  }
}

for (const [why, answer] of [
  ["Trello refuses to say who is on it", { body: "no", status: 403 }],
  ["Trello fails to say who is on it", { body: "no", status: 503 }],
  ["who is on it cannot be read", ok({})],
] as const) {
  test(`archiving a board is left to the function that asks when ${why}`, async () => {
    const { run, sent } = standIn((asked) =>
      asked.path.endsWith("/memberships") ? answer : ok(there(asked))
    );
    const result = await run(archive);
    assert.ok(result._tag === "Failure" && result.failure instanceof AsksFirst);
    assert.equal(result.failure.reason, "archives_shared");
    assert.ok(sent.every(({ method }) => method === "GET"));
  });
}

test("a link goes on in a Workspace no Enterprise is above, whatever Trello says of the board", async () => {
  const { run } = standIn((asked) => {
    if (asked.method !== "GET") {
      return ok(ATTACHMENT_ANSWER);
    }
    return ok(
      asked.query?.fields === "enterpriseOwned,idOrganization"
        ? BOARD
        : there(asked)
    );
  });
  const result = await run(link);
  assert.ok(result._tag === "Success", JSON.stringify(result));
});

test("a card's old date, labels and list come back when they are replaced", async () => {
  const { run } = standIn((asked) =>
    ok(asked.method === "GET" ? there(asked) : CARD)
  );
  const result = await run(
    call(updateCard, {
      due: "2026-12-24T17:00:00Z",
      id: "AbCd1234",
      label_ids: [],
      list_id: LIST_ID,
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before, {
    due: CARD.due,
    label_ids: CARD.idLabels,
    list_id: CARD.idList,
  });
});

// Whose nine o'clock, and which hour of the day, Trello's reference does not say.
test.each(["2026-12-24T09:00:00", "2026-12-24", "tomorrow"])(
  "a due date that is no moment is refused before anything is sent: %s",
  async (due) => {
    const { run, sent } = standIn(ok(CARD));
    const refused = await run(call(updateCard, { due, id: "AbCd1234" }));
    assert.equal(refused._tag, "Failure");
    assert.deepEqual(sent, []);
  }
);

test("a due date given in another zone is the one Trello answers in UTC", async () => {
  const { run } = standIn((asked) =>
    ok(
      asked.method === "GET"
        ? there(asked)
        : { ...CARD, due: "2026-12-24T17:00:00.000Z" }
    )
  );
  const result = await run(
    call(updateCard, { due: "2026-12-24T18:00:00+01:00", id: "AbCd1234" })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.not_as_asked, undefined);
});

test("an item Trello answers without a date is still reworded, and had none", async () => {
  const { due: _left, ...undated } = CHECK_ITEM_ANSWER;
  const { run } = standIn((asked) =>
    ok(asked.method === "GET" ? undated : { ...CHECK_ITEM_ANSWER, name: "Ask" })
  );
  const result = await run(
    call(updateCheckItem, { ...item, due: null, name: "Ask" })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before, { due: null, name: "Ask Bentley" });
});

test("a card's old title and description come back when both are replaced", async () => {
  const { run, sent } = standIn((asked) =>
    ok(
      asked.method === "GET"
        ? there(asked)
        : { ...CARD, desc: "New", name: "Next report" }
    )
  );
  const result = await run(
    call(updateCard, { desc: "New", id: "AbCd1234", name: "Next report" })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before, { desc: CARD.desc, name: CARD.name });
  assert.deepEqual(sent.map(wentTo), [
    "GET /1/cards/AbCd1234?fields=desc%2Cdue%2CidLabels%2CidList%2Cname",
    "PUT /1/cards/AbCd1234",
  ]);
});

test("a text that was empty can be given back empty", async () => {
  const { run, sent } = standIn((asked) =>
    ok(
      asked.method === "GET"
        ? { ...CARD, ...BOARD, ...LABEL, idBoard: BOARD_ID }
        : { ...CARD, ...CHANGED_BOARD, ...LABEL, desc: "", name: "" }
    )
  );
  const results = [
    await run(call(updateBoard, { ...board, desc: "" })),
    await run(call(updateCard, { desc: "", id: "AbCd1234" })),
    await run(call(updateLabel, { id: LABEL.id, name: "" })),
  ];
  assert.deepEqual(
    results.map(({ _tag }) => _tag),
    ["Success", "Success", "Success"]
  );
  assert.deepEqual(
    sent.flatMap(({ body, method }) => (method === "PUT" ? [body] : [])),
    [{ desc: "" }, { desc: "" }, { name: "" }]
  );
});

test("nothing is replaced when the old words cannot be read", async () => {
  const { run, sent } = standIn({ body: "unavailable", status: 503 });
  const results = [
    await run(call(updateBoard, { ...board, name: "Next" })),
    await run(call(updateList, { id: LIST_ID, name: "Next" })),
    await run(call(updateCard, { id: "AbCd1234", name: "Next" })),
    await run(call(updateLabel, { id: LABEL.id, name: "Next" })),
    await run(call(updateCheckItem, { ...item, name: "Next" })),
  ];
  assert.ok(results.every(({ _tag }) => _tag === "Failure"));
  assert.ok(sent.every(({ method }) => method === "GET"));
});
