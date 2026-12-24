// What an approved change still refuses, or says of Trello's answer: the right board, card and
// comment, the guests of a board, an invitation of someone who is there, and an answer other than
// asked. No engine, no gate, no Trello.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Sent } from "connect/testing";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import {
  archiveSharedBoard,
  copyCard,
  createAttachment,
  createBoard,
  createComment,
  deleteBoard,
  deleteCard,
  deleteComment,
  deleteLabel,
  describeCopyCard,
  describeDeleteComment,
  describeMoveBoard,
  describeMoveList,
  describeSetBoardVisibility,
  describeSetCardMembers,
  describeUpdateCheckItemTelling,
  invite,
  moveBoard,
  moveCard,
  moveList,
  NotWhatWasApproved,
  setBoardVisibility,
  removeBoardMember,
  reopenBoard,
  setCardMembers,
  updateBoard,
  updateCard,
  updateCheckItem,
  updateCheckItemTelling,
  updateComment,
  updateLabel,
  updateList,
} from "../src/contracts.ts";
import {
  ATTACHMENT,
  ATTACHMENT_ANSWER,
  BOARD,
  CARD,
  CHANGED_BOARD,
  CHECK_ITEM,
  CHECK_ITEM_ANSWER,
  COMMENT,
  FIRST_SCOPES,
  fromSession,
  gate,
  LABEL,
  LIST,
  LIST_ID,
  ok,
  SESSION,
  standIn,
  there,
  WHO,
  WORKSPACE,
} from "./fixtures.ts";
import type { Json } from "./fixtures.ts";

const board = { board_id: "dQHqCohZ", board_name: "Roadmap" };
const card = {
  board_name: "Roadmap",
  card_id: "AbCd1234",
  card_name: CARD.name,
};
const comment = {
  ...card,
  author: "Bentley Cook",
  id: COMMENT.id,
  starts_with: "Can never go wrong with bowie",
};

const MEMBERS = { to_public_board: false, to_workspace_board: false };
const EVERYONE = { to_public_board: true, to_workspace_board: false };
const WORKSPACE_WIDE = { to_public_board: false, to_workspace_board: true };
const moving = {
  board_name: "Roadmap",
  id: LIST_ID,
  name_now: "To do",
  to_board_id: "dQHqCohZ",
  to_board_name: "Roadmap",
};

/** What Trello has at a path, given what it usually has there. */
type Has = (sent: Sent, usual: Json) => Json;
const asUsual: Has = (_sent, usual) => usual;

/** The call, allowed by the person exactly as it is, with Trello as `has` says. */
const allowed = async <I, O, E extends { readonly _tag: string }>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  has = asUsual,
  scopes?: readonly string[]
) => {
  gate.clear();
  gate.allow(contract, input, SESSION);
  const worker = standIn((sent) => ok(has(sent, there(sent))), scopes);
  const result = await worker.run(call(contract, input, fromSession));
  return {
    changes: worker.sent.filter(({ method }) => method !== "GET"),
    failure: result._tag === "Failure" ? result.failure : undefined,
    result,
    sent: worker.sent,
  };
};

const reasonOf = (failure: { readonly _tag: string } | undefined) =>
  failure instanceof NotWhatWasApproved ? failure.reason : undefined;

const OTHER = "5abbe4b7ddc1b351ef961499";

/** Every board called otherwise. */
const elsewhere: Has = ({ path }, usual) =>
  path.startsWith("/1/boards/") ? { ...BOARD, name: "Private" } : usual;

/** Every board another one, called the same. */
const twin: Has = ({ path }, usual) =>
  path.startsWith("/1/boards/") ? { ...BOARD, id: OTHER } : usual;

/** The card's one comment, saying `text`. */
const saying =
  (text: string): Has =>
  ({ path }, usual) =>
    path.endsWith("/actions") ? [{ ...COMMENT, data: { text } }] : usual;

/** Every board seen as `permissionLevel` says. */
const boardsSeenBy =
  (permissionLevel: string): Has =>
  ({ path, query }, usual) =>
    path.startsWith("/1/boards/") && query?.fields === "prefs"
      ? { id: BOARD.id, prefs: { permissionLevel } }
      : usual;

/** Trello answering a changed board as seen by others than it may have been asked. */
const seenBy =
  (permissionLevel: string): Has =>
  ({ method }, usual) =>
    method === "GET" ? usual : { ...CHANGED_BOARD, prefs: { permissionLevel } };

/** Trello answering a reworded comment with `text`. */
const textAnswered =
  (text: string): Has =>
  ({ method }, usual) =>
    method === "PUT" ? { ...COMMENT, data: { text } } : usual;

/** Trello answering a new link with `url`. */
const linkAnswered =
  (url: string): Has =>
  ({ method }, usual) =>
    method === "POST" ? { ...ATTACHMENT_ANSWER, url } : usual;

const GUESTS = "/newBillableGuests/";

/** Trello answering `answer` when asked about guests. */
const guests =
  (answer: Json): Has =>
  ({ path }, usual) =>
    path.includes(GUESTS) ? answer : usual;

const changedBoard: Has = ({ method }, usual) =>
  method === "PUT" ? CHANGED_BOARD : usual;

test("a card called the same on another board is not the one the person read about", async () => {
  const { changes, failure } = await allowed(
    deleteCard,
    card,
    ({ path }, usual) =>
      path === "/1/cards/AbCd1234"
        ? { ...CARD, board: { id: OTHER, name: "Private" } }
        : usual
  );
  assert.equal(reasonOf(failure), "reads_otherwise");
  assert.deepEqual(changes, []);
});

test("a list and a label called the same on another board are not either", async () => {
  const list = await allowed(moveList, { ...moving, ...MEMBERS }, elsewhere);
  const label = await allowed(
    deleteLabel,
    {
      board_name: "Roadmap",
      color_now: "yellow",
      id: LABEL.id,
      name_now: "Overdue",
    },
    elsewhere
  );
  assert.equal(reasonOf(list.failure), "reads_otherwise");
  assert.equal(reasonOf(label.failure), "reads_otherwise");
  assert.deepEqual([...list.changes, ...label.changes], []);
});

const copy = {
  ...card,
  to_another_board: false,
  to_board_name: "Roadmap",
  to_list_id: LIST_ID,
  to_list_name: "To do",
  to_public_board: false,
  to_workspace_board: false,
};

test("a copy to another board is one the person read as such, comments and attachments named", async () => {
  const unsaid = await allowed(copyCard, copy, twin);
  assert.equal(reasonOf(unsaid.failure), "other_board");
  assert.deepEqual(unsaid.changes, []);

  const said = { ...copy, to_another_board: true };
  const gone = await allowed(copyCard, said, (sent, usual) =>
    sent.method === "POST" ? CARD : twin(sent, usual)
  );
  assert.ok(gone.result._tag === "Success", JSON.stringify(gone.result));
  assert.deepEqual(gone.changes[0]?.body, {
    idCardSource: CARD.id,
    idList: LIST_ID,
    keepFromSource: "all",
  });
  const line = await standIn(ok(null)).run(
    call(describeCopyCard, { arguments: said })
  );
  assert.ok(line._tag === "Success");
  assert.equal(
    line.success.summary,
    'Copy Trello card "Quarterly report", board "Roadmap", to ANOTHER board "Roadmap", list "To do", with comments, files, people: its members (and paid Workspace admins) see it. Told: people, watchers. As default account (AbCd1234)'
  );
});

for (const [level, right, wrong, words] of [
  [
    "public",
    EVERYONE,
    [MEMBERS, WORKSPACE_WIDE],
    "ANYONE on the internet sees",
  ],
  [
    "org",
    WORKSPACE_WIDE,
    [MEMBERS, EVERYONE],
    "everyone in its Workspace sees",
  ],
  [
    "private",
    MEMBERS,
    [EVERYONE, WORKSPACE_WIDE],
    "its members (and paid Workspace admins) see",
  ],
] as const) {
  test(`a card is copied and a list moved to a board seen as ${level} only when the person read so`, async () => {
    const has = boardsSeenBy(level);
    const copied = await allowed(
      copyCard,
      { ...copy, ...right },
      (sent, usual) => (sent.method === "POST" ? CARD : has(sent, usual))
    );
    const moved = await allowed(
      moveList,
      { ...moving, ...right },
      (sent, usual) => (sent.method === "PUT" ? LIST : has(sent, usual))
    );
    assert.ok(copied.result._tag === "Success", JSON.stringify(copied.result));
    assert.ok(moved.result._tag === "Success", JSON.stringify(moved.result));

    const [one, two] = wrong;
    const results = [
      await allowed(copyCard, { ...copy, ...one }, has),
      await allowed(copyCard, { ...copy, ...two }, has),
      await allowed(moveList, { ...moving, ...one }, has),
      await allowed(moveList, { ...moving, ...two }, has),
    ];
    for (const { changes, failure } of results) {
      assert.equal(reasonOf(failure), "other_audience");
      assert.deepEqual(changes, []);
    }

    const { run } = standIn(ok(null));
    const copyLine = await run(
      call(describeCopyCard, { arguments: { ...copy, ...right } })
    );
    const moveLine = await run(
      call(describeMoveList, { arguments: { ...moving, ...right } })
    );
    assert.ok(copyLine._tag === "Success" && moveLine._tag === "Success");
    assert.ok(
      copyLine.success.summary.includes(
        `files, people: ${words} it. Told: people, watchers. `
      )
    );
    assert.ok(
      moveLine.success.summary.includes(
        `with its cards, board "Roadmap", to board "Roadmap": ${words} them, off the old board. `
      )
    );
  });
}

test("a board seen by whom Trello's reference does not name takes nothing", async () => {
  const has = boardsSeenBy("enterprise");
  const copied = await allowed(copyCard, copy, has);
  const moved = await allowed(moveList, { ...moving, ...MEMBERS }, has);
  assert.equal(reasonOf(copied.failure), "other_audience");
  assert.equal(reasonOf(moved.failure), "other_audience");
  assert.deepEqual([...copied.changes, ...moved.changes], []);
});

test("a new board answered otherwise than asked is said to exist, with its id", async () => {
  const { failure } = await allowed(createBoard, { name: "Roadmap" }, () => ({
    ...CHANGED_BOARD,
    prefs: { permissionLevel: "public" },
  }));
  assert.ok(failure?._tag === "NotAsAsked");
  assert.equal(failure.made, true);
  assert.equal(failure.id, BOARD.id);
  assert.equal(
    failure.message,
    `The board was made and exists now, with the id ${BOARD.id}, but Trello's answer does not show the visibility that was asked for. Do not make it again: look at it, and change or remove it.`
  );
});

test("a list moves only to the board, and a board only to the Workspace, the person read about", async () => {
  const list = await allowed(moveList, {
    ...moving,
    ...MEMBERS,
    to_board_name: "Holidays",
  });
  assert.equal(reasonOf(list.failure), "reads_otherwise");
  const moved = await allowed(moveBoard, {
    ...board,
    visibility_now: "private",
    workspace_id: WORKSPACE.id,
    workspace_name: "Family",
  });
  assert.equal(reasonOf(moved.failure), "reads_otherwise");
  assert.deepEqual([...list.changes, ...moved.changes], []);
});

const LONG = `${"🙂".repeat(199)}abc`;

for (const [name, given, text] of [
  ["one letter of it", { starts_with: "C" }, COMMENT.data.text],
  ["another author", { author: "Ada" }, COMMENT.data.text],
  [
    "words edited since",
    { starts_with: "Can never go wrong with bowie" },
    "Can never go wrong with bowie, or can you",
  ],
  ["less than its first 200 characters", { starts_with: "🙂" }, LONG],
] as const) {
  test(`a comment named by ${name} is neither deleted nor reworded`, async () => {
    const has = saying(text);
    const input = { ...comment, ...given };
    const deleted = await allowed(deleteComment, input, has);
    const reworded = await allowed(
      updateComment,
      { ...input, text: "Ship it" },
      has
    );
    assert.equal(reasonOf(deleted.failure), "reads_otherwise");
    assert.equal(reasonOf(reworded.failure), "reads_otherwise");
    assert.deepEqual([...deleted.changes, ...reworded.changes], []);
  });
}

test("a comment is looked for page after page, and one not found says so", async () => {
  const others = Array.from({ length: 50 }, (_, at) => ({
    ...COMMENT,
    id: `5e669f1f8b9d5e2a4c4d1${String(at).padStart(3, "0")}`,
  }));
  const found = await allowed(
    deleteComment,
    comment,
    ({ path, query }, usual) => {
      if (!path.endsWith("/actions")) {
        return usual;
      }
      return query?.page === "2" ? [COMMENT] : others;
    }
  );
  assert.ok(found.result._tag === "Success", JSON.stringify(found.result));
  assert.deepEqual(
    found.sent.flatMap(({ path, query }) =>
      path.endsWith("/actions") ? [query?.page] : []
    ),
    ["0", "1", "2"]
  );
  assert.ok(found.sent.every(({ query }) => query?.limit === undefined));

  const never = await allowed(deleteComment, comment, ({ path }, usual) =>
    path.endsWith("/actions") ? others : usual
  );
  assert.equal(reasonOf(never.failure), "not_found");
  assert.deepEqual(never.changes, []);
  // Trello answers no page past the twentieth.
  assert.equal(
    never.sent.filter(({ path }) => path.endsWith("/actions")).length,
    20
  );
});

const move = {
  ...board,
  visibility_now: "private" as const,
  workspace_id: WORKSPACE.id,
  workspace_name: WORKSPACE.displayName,
};

for (const [name, answer, reason] of [
  ["guests in a list", [{ id: WHO.id }], "guests_found"],
  ["guests in a list of its own", { guests: [{ id: "m" }] }, "guests_found"],
  ["nothing this can read", { ok: true }, "cannot_tell"],
  ["an empty object", {}, "cannot_tell"],
  [
    "a count beside an empty list",
    { members: [], newBillableGuests: 2 },
    "cannot_tell",
  ],
  ["a count and an empty list", { count: 1, guests: [] }, "cannot_tell"],
  [
    "a flag beside an empty list",
    { billable: true, restrictions: [] },
    "cannot_tell",
  ],
  [
    "guests further in, beside an empty list",
    { data: { guests: [{ id: "m" }] }, warnings: [] },
    "cannot_tell",
  ],
  ["nothing", null, "cannot_tell"],
  ["a number", 0, "cannot_tell"],
] as const) {
  test(`a board neither moves nor comes back when Trello answers ${name}`, async () => {
    const has = guests(answer);
    const moved = await allowed(moveBoard, move, has);
    const reopened = await allowed(reopenBoard, board, has);
    for (const { failure } of [moved, reopened]) {
      assert.ok(failure !== undefined && "reason" in failure);
      assert.equal(failure._tag, "GuestsAffected");
      assert.equal(failure.reason, reason);
    }
    assert.deepEqual([...moved.changes, ...reopened.changes], []);
  });
}

test("a board whose Workspace Trello leaves out is not taken for one in none", async () => {
  const { idOrganization: _left, ...unsaid } = BOARD;
  const { changes, failure } = await allowed(
    reopenBoard,
    board,
    ({ path }, usual) => (path.startsWith("/1/boards/") ? unsaid : usual)
  );
  assert.equal(failure?._tag, "UnexpectedAnswer");
  assert.deepEqual(changes, []);
});

test("an object of nothing but empty lists says there are no such guests", async () => {
  const { result } = await allowed(reopenBoard, board, (sent, usual) =>
    sent.path.includes(GUESTS)
      ? { guests: [], members: [] }
      : changedBoard(sent, usual)
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
});

test("a board Trello answers as seen by others than asked is not reported as done", async () => {
  const { prefs: _left, ...unsaid } = CHANGED_BOARD;
  const input = {
    ...board,
    visibility: "org" as const,
    visibility_now: "private" as const,
    workspace_name: WORKSPACE.displayName,
  };
  const results = [
    await allowed(setBoardVisibility, input, seenBy("public")),
    await allowed(setBoardVisibility, input, ({ method }, usual) =>
      method === "GET" ? usual : unsaid
    ),
    await allowed(createBoard, { name: "Roadmap" }, seenBy("org")),
  ];
  for (const { changes, failure } of results) {
    assert.ok(failure?._tag === "NotAsAsked");
    assert.deepEqual(failure.fields, ["visibility"]);
    assert.equal(changes.length, 1);
  }
  const done = await allowed(setBoardVisibility, input, seenBy("org"));
  assert.ok(done.result._tag === "Success");
});

test("a board in no Workspace comes back without asking about guests", async () => {
  const { result, sent } = await allowed(reopenBoard, board, ({ method }) =>
    method === "GET" ? { ...BOARD, idOrganization: null } : CHANGED_BOARD
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(sent.every(({ path }) => !path.includes(GUESTS)));
});

/** Every board in no Workspace. */
const inNone: Has = ({ path }, usual) =>
  path.startsWith("/1/boards/") ? { ...BOARD, idOrganization: null } : usual;

test("who sees a board is set only where the person read about, and from what they read", async () => {
  const input = {
    ...board,
    visibility: "public",
    visibility_now: "private",
    workspace_name: WORKSPACE.displayName,
  } as const;
  const results = [
    await allowed(setBoardVisibility, input, boardsSeenBy("org")),
    await allowed(setBoardVisibility, { ...input, workspace_name: "Family" }),
    await allowed(setBoardVisibility, { ...input, workspace_name: null }),
    await allowed(setBoardVisibility, input, inNone),
  ];
  assert.deepEqual(
    results.map(({ failure }) => reasonOf(failure)),
    ["other_audience", "reads_otherwise", "reads_otherwise", "reads_otherwise"]
  );
  assert.ok(results.every(({ changes }) => changes.length === 0));
});

test("a board is archived only while those the person read about see it", async () => {
  const input = { ...board, visibility_now: "private" } as const;
  const results = [
    await allowed(archiveSharedBoard, input, boardsSeenBy("org")),
    await allowed(archiveSharedBoard, input, boardsSeenBy("public")),
    await allowed(
      archiveSharedBoard,
      { ...input, visibility_now: "public" },
      boardsSeenBy("private")
    ),
  ];
  for (const { changes, failure } of results) {
    assert.equal(reasonOf(failure), "other_audience");
    assert.deepEqual(changes, []);
  }
});

test("the line says who sees a board that moves, and who no longer does", async () => {
  const says = {
    org: "everyone there sees and may change it, here only its members",
    private: "its members see it, and paid Workspace admins there, not here",
    public: "ANYONE on the internet sees it, everyone there may change it",
  } as const;
  const { run } = standIn(ok(null));
  const lines = [
    await run(
      call(describeMoveBoard, { arguments: { ...move, visibility_now: "org" } })
    ),
    await run(call(describeMoveBoard, { arguments: move })),
    await run(
      call(describeMoveBoard, {
        arguments: { ...move, visibility_now: "public" },
      })
    ),
  ];
  assert.deepEqual(
    lines.map((line) => line._tag === "Success" && line.success.summary),
    [says.org, says.private, says.public].map(
      (said) =>
        `Move Trello board "Roadmap" to Workspace "Organization Name": ${said}. Refused if a guest costs money or is shut out; a free Workspace over 10 people is view-only. As default account (dQHqCohZ)`
    )
  );
});

test("a board moves only when it is seen by whom the person read", async () => {
  const { changes, failure } = await allowed(
    moveBoard,
    move,
    boardsSeenBy("org")
  );
  assert.equal(reasonOf(failure), "other_audience");
  assert.deepEqual(changes, []);
});

const SEEN_LINES = [
  [
    "private",
    "public",
    'Show the Trello board "Roadmap" with all its cards and files to ANYONE on the internet; whoever uses Trello may comment and vote on it, everyone in the Workspace "Home" may join and change it',
  ],
  [
    "private",
    "org",
    'Let everyone in the Workspace "Home" see the Trello board "Roadmap" with all its cards, and join and change it unless its settings forbid that',
  ],
  [
    "org",
    "public",
    'Show the Trello board "Roadmap" with all its cards and files to ANYONE on the internet; whoever uses Trello may comment and vote on it, everyone in the Workspace "Home" may join and change it',
  ],
  [
    "org",
    "private",
    'Show the Trello board "Roadmap" with all its cards to its members alone, and to the admins of a paid Workspace; the rest of the Workspace "Home" no longer can',
  ],
  [
    "public",
    "org",
    'Let everyone in the Workspace "Home" see the Trello board "Roadmap" with all its cards, and join and change it unless its settings forbid that; others on the internet no longer can',
  ],
  [
    "public",
    "private",
    'Show the Trello board "Roadmap" with all its cards to its members alone, and to the admins of a paid Workspace; others on the internet and the rest of the Workspace "Home" no longer can',
  ],
] as const;
for (const [visibility_now, visibility, said] of SEEN_LINES) {
  test(`the line says who sees a board and who no longer does: ${visibility_now} to ${visibility}`, async () => {
    const line = await standIn(ok(null)).run(
      call(describeSetBoardVisibility, {
        arguments: {
          ...board,
          visibility,
          visibility_now,
          workspace_name: "Home",
        },
      })
    );
    assert.ok(line._tag === "Success");
    assert.equal(
      line.success.summary,
      `${said}. As default account (dQHqCohZ)`
    );
  });
}

const NEW = { fullName: "Ada", id: OTHER, username: "ada" };
const member = (who: typeof NEW, memberType: string) => ({
  id: `m-${who.id}`,
  member: who,
  memberType,
  unconfirmed: false,
});

/** A board Ada joins as `role` once the invitation is sent. */
const joining = (role: string): Has => {
  let invited = false;
  return ({ method, path }, usual) => {
    if (method === "PUT") {
      invited = true;
      return {};
    }
    if (path.endsWith("/memberships")) {
      return invited
        ? [member(WHO, "admin"), member(NEW, role)]
        : [member(WHO, "admin")];
    }
    return path === "/1/members/ada" ? NEW : usual;
  };
};

test("inviting by username adds the member behind it, and holds Trello to the role", async () => {
  const input = { ...board, role: "observer" as const, username: "ada" };
  const { changes, result } = await allowed(invite, input, joining("observer"));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    board_id: "dQHqCohZ",
    listed: true,
    role: "observer",
    sent: true,
  });
  assert.deepEqual(changes.map(wentTo), [
    `PUT /1/boards/dQHqCohZ/members/${OTHER}`,
  ]);
  // Never allowBillableGuest: a guest the Workspace would pay for is refused by Trello.
  assert.deepEqual(changes[0]?.body, { type: "observer" });

  const other = await allowed(invite, input, joining("admin"));
  assert.ok(other.failure?._tag === "NotAsAsked");
  assert.match(other.failure.message, /The change was sent/u);
});

test("an invitation that went out says so when the board cannot be read afterwards", async () => {
  const input = { ...board, username: "ada" };
  gate.clear();
  gate.allow(invite, input, SESSION);
  const has = joining("normal");
  let invited = false;
  const { run, sent } = standIn((asked) => {
    if (invited) {
      return { body: "Rate limit exceeded", status: 429 };
    }
    invited = asked.method === "PUT";
    return ok(has(asked, there(asked)));
  });
  const result = await run(call(invite, input, fromSession));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    board_id: "dQHqCohZ",
    listed: null,
    role: "normal",
    sent: true,
  });
  assert.equal(sent.filter(({ method }) => method === "PUT").length, 1);
});

test("an invitation Trello refuses is not said to have gone out", async () => {
  const input = { ...board, username: "ada" };
  gate.clear();
  gate.allow(invite, input, SESSION);
  const has = joining("normal");
  const { run } = standIn((asked) =>
    asked.method === "PUT"
      ? { body: "Rate limit exceeded", status: 429 }
      : ok(has(asked, there(asked)))
  );
  const result = await run(call(invite, input, fromSession));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "ServiceRefused");
});

test("someone on the board already is not invited again", async () => {
  const { changes, failure } = await allowed(invite, {
    ...board,
    username: WHO.username,
  });
  assert.ok(failure?._tag === "AlreadyOnBoard");
  assert.equal(failure.role, "admin");
  assert.deepEqual(changes, []);
});

test("a username that is an id, or me, names nobody", async () => {
  const id = await allowed(removeBoardMember, { ...board, username: WHO.id });
  assert.equal(reasonOf(id.failure), "reads_otherwise");
  const { run, sent } = standIn(ok(WHO));
  const me = await run(
    call(removeBoardMember, { ...board, username: "me" }, fromSession)
  );
  assert.ok(me._tag === "Failure");
  assert.deepEqual([...id.changes, ...sent], []);
});

test("an answer other than asked is a failure that says what differs, not its words", async () => {
  const { changes, failure } = await allowed(
    updateList,
    { closed: true, id: LIST_ID },
    ({ method }, usual) => (method === "PUT" ? LIST : usual)
  );
  assert.ok(failure?._tag === "NotAsAsked");
  assert.deepEqual(failure.fields, ["closed"]);
  assert.equal(failure.made, false);
  assert.ok(!`${failure.message}${JSON.stringify(failure)}`.includes("To do"));
  assert.equal(changes.length, 1);
});

test("what an update replaced comes back also when Trello's answer is not what was asked", async () => {
  const list = await allowed(
    updateList,
    { closed: true, id: LIST_ID, name: "Next" },
    ({ method }, usual) => (method === "PUT" ? LIST : usual)
  );
  assert.ok(list.result._tag === "Success", JSON.stringify(list.result));
  assert.deepEqual(list.result.success.before, { name: "To do" });
  assert.deepEqual(list.result.success.not_as_asked, ["closed", "name"]);

  const renamed = await allowed(updateBoard, {
    board_id: board.board_id,
    name: "Next",
  });
  assert.ok(renamed.result._tag === "Success", JSON.stringify(renamed.result));
  assert.deepEqual(renamed.result.success.before, { name: "Roadmap" });
  assert.deepEqual(renamed.result.success.not_as_asked, ["name"]);

  const dyed = await allowed(updateLabel, { color: "sky_dark", id: LABEL.id });
  assert.ok(dyed.result._tag === "Success", JSON.stringify(dyed.result));
  assert.deepEqual(dyed.result.success.before, { color: "yellow" });
  assert.deepEqual(dyed.result.success.not_as_asked, ["color"]);

  const item = await allowed(updateCheckItem, {
    card_id: card.card_id,
    id: CHECK_ITEM.id,
    name: "Next",
  });
  assert.ok(item.result._tag === "Success", JSON.stringify(item.result));
  assert.deepEqual(item.result.success.before, { name: CHECK_ITEM.name });
  assert.deepEqual(item.result.success.not_as_asked, ["name"]);
});

/** Trello taking a new date for a card and nothing else. */
const onlyDated: Has = ({ method }, usual) =>
  method === "PUT" ? { ...CARD, due: "2026-12-24T17:00:00.000Z" } : usual;

test("a card Trello changed otherwise than asked says so beside what it was before", async () => {
  const input = {
    due: "2026-12-24T17:00:00Z",
    id: "AbCd1234",
    label_ids: [],
    name: "Next report",
  };
  const changed = await allowed(updateCard, input, onlyDated);
  assert.ok(changed.result._tag === "Success", JSON.stringify(changed.result));
  // The date is the same moment, written another way.
  assert.deepEqual(changed.result.success.not_as_asked, ["labels", "name"]);
  assert.deepEqual(changed.result.success.before, {
    due: CARD.due,
    label_ids: CARD.idLabels,
    name: CARD.name,
  });
  const archived = await allowed(updateCard, { closed: true, id: "AbCd1234" });
  assert.ok(archived.failure?._tag === "NotAsAsked");
  assert.deepEqual(archived.failure.fields, ["closed"]);
});

test("a card's labels in another order are the ones asked for", async () => {
  const label_ids = ["5abbe4b7ddc1b351ef961432", "5abbe4b7ddc1b351ef961431"];
  const { result } = await allowed(
    updateCard,
    { id: "AbCd1234", label_ids },
    ({ method }, usual) =>
      method === "PUT" ? { ...CARD, idLabels: label_ids.toReversed() } : usual
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.not_as_asked, undefined);
});

for (const [who, idMember] of [
  ["someone else", OTHER],
  ["nobody", null],
] as const) {
  test(`an item Trello gives to ${who} than asked is a failure, though its date changed too`, async () => {
    const { changes, failure } = await allowed(
      updateCheckItemTelling,
      {
        ...card,
        due: "2026-12-24T17:00:00Z",
        id: CHECK_ITEM.id,
        name_now: CHECK_ITEM.name,
        username: WHO.username,
        username_now: null,
      },
      ({ method }, usual) =>
        method === "PUT"
          ? { ...CHECK_ITEM_ANSWER, due: "2026-12-24T17:00:00Z", idMember }
          : usual
    );
    assert.ok(failure?._tag === "NotAsAsked");
    assert.deepEqual(failure.fields, ["member"]);
    assert.equal(changes.length, 1);
  });
}

for (const color of ["lime_dark", "black_light", "purple"] as const) {
  test(`a label takes back every color Trello has: ${color}`, async () => {
    const { changes, result } = await allowed(
      updateLabel,
      { color, id: LABEL.id },
      ({ method }, usual) => (method === "PUT" ? { ...LABEL, color } : usual)
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(changes[0]?.body, { color });
  });
}

test("line ends and blanks around a text are no difference, its words are", async () => {
  const input = { ...comment, text: "Ship it\r\ntoday " };
  const same = await allowed(
    updateComment,
    input,
    textAnswered("Ship it\ntoday")
  );
  assert.ok(same.result._tag === "Success", JSON.stringify(same.result));
  const other = await allowed(updateComment, input, textAnswered("Ship it"));
  assert.ok(other.result._tag === "Success", JSON.stringify(other.result));
  assert.deepEqual(other.result.success.not_as_asked, ["text"]);
  assert.deepEqual(other.result.success.before, { text: comment.starts_with });
});

test("a comment longer than what is shown says how much follows, and is held to it", async () => {
  const starts_with = `${"🙂".repeat(199)}a`;
  const input = { ...comment, more_characters: 2, starts_with };
  const gone = await allowed(deleteComment, input, saying(LONG));
  assert.ok(gone.result._tag === "Success", JSON.stringify(gone.result));
  const { more_characters: _unsaid, ...short } = input;
  const kept = await allowed(deleteComment, short, saying(LONG));
  assert.equal(reasonOf(kept.failure), "reads_otherwise");
  assert.deepEqual(kept.changes, []);
  const line = await standIn(ok(null)).run(
    call(describeDeleteComment, { arguments: input })
  );
  assert.ok(line._tag === "Success");
  assert.match(
    line.success.summary,
    /^Delete the comment by "Bentley Cook", "🙂+…" \(202 characters long\), for good, for everyone who sees the Trello card "Quarterly report" of the board "Roadmap"\. As default account(?: \(\w+\))?$/u
  );
});

test("an attachment Trello answers with another address is not reported as done", async () => {
  const input = { ...card, ...MEMBERS, url: "https://example.com" };
  const same = await allowed(
    createAttachment,
    input,
    linkAnswered("https://example.com/")
  );
  assert.ok(same.result._tag === "Success", JSON.stringify(same.result));
  const other = await allowed(
    createAttachment,
    input,
    linkAnswered("https://example.org/")
  );
  assert.ok(other.failure?._tag === "NotAsAsked");
  assert.deepEqual(other.failure.fields, ["address"]);
});

test("an account from before the newer rights is sent to sign in before Trello is asked", async () => {
  const results = [
    await allowed(deleteBoard, board, asUsual, FIRST_SCOPES),
    await allowed(invite, { ...board, username: "ada" }, asUsual, FIRST_SCOPES),
    await allowed(
      removeBoardMember,
      { ...board, username: "ada" },
      asUsual,
      FIRST_SCOPES
    ),
  ];
  assert.deepEqual(
    results.map(({ failure }) => failure?._tag),
    ["SignInRequired", "SignInRequired", "SignInRequired"]
  );
  assert.ok(results.every(({ sent }) => sent.length === 0));
});

test("a new attachment that comes back by itself is read as one in a list is", async () => {
  const { result } = await allowed(
    createAttachment,
    { ...card, ...MEMBERS, url: ATTACHMENT.url },
    ({ method }, usual) => (method === "POST" ? ATTACHMENT_ANSWER : usual)
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, ATTACHMENT);
});

test("a card moves only to another board, and gets only members of its own", async () => {
  const same = await allowed(moveCard, {
    ...card,
    ...MEMBERS,
    to_board_name: "Roadmap",
    to_list_id: LIST_ID,
    to_list_name: "To do",
  });
  assert.equal(reasonOf(same.failure), "other_board");
  const stranger = await allowed(setCardMembers, {
    ...card,
    taken_off: [],
    usernames: [WHO.username, "ada"],
  });
  assert.equal(reasonOf(stranger.failure), "not_on_board");
  const item = await allowed(updateCheckItemTelling, {
    ...card,
    id: CHECK_ITEM.id,
    name_now: CHECK_ITEM.name,
    username: "ada",
    username_now: null,
  });
  assert.equal(reasonOf(item.failure), "not_on_board");
  assert.deepEqual([...same.changes, ...stranger.changes, ...item.changes], []);
});

/** Bentley on the card. */
const bentleyOn: Has = ({ path }, usual) =>
  path.endsWith("/members") ? [WHO] : usual;

test("everyone is taken off a card, and an item from whoever has it, without looking for anyone", async () => {
  const off = { ...card, taken_off: [WHO.username], usernames: [] };
  const cleared = await allowed(setCardMembers, off, (sent, usual) =>
    sent.method === "PUT" ? CARD : bentleyOn(sent, usual)
  );
  assert.ok(cleared.result._tag === "Success", JSON.stringify(cleared.result));
  assert.deepEqual(cleared.changes[0]?.body, { idMembers: "" });
  const nobody = {
    ...card,
    id: CHECK_ITEM.id,
    name_now: CHECK_ITEM.name,
    username: null,
    username_now: WHO.username,
  };
  const taken = await allowed(updateCheckItemTelling, nobody, (sent, usual) =>
    sent.path.includes("/checkItem/")
      ? {
          ...CHECK_ITEM_ANSWER,
          idMember: sent.method === "PUT" ? null : WHO.id,
        }
      : usual
  );
  assert.ok(taken.result._tag === "Success", JSON.stringify(taken.result));
  assert.deepEqual(taken.changes[0]?.body, { idMember: "" });
  const { run } = standIn(ok(null));
  const cardLine = await run(call(describeSetCardMembers, { arguments: off }));
  const itemLine = await run(
    call(describeUpdateCheckItemTelling, { arguments: nobody })
  );
  assert.ok(cardLine._tag === "Success" && itemLine._tag === "Success");
  assert.equal(
    cardLine.success.summary,
    'Take off "bentleycook". Then on the Trello card "Quarterly report" of the board "Roadmap": nobody. Whoever comes off may be told. As default account (AbCd1234)'
  );
  assert.match(
    itemLine.success.summary,
    /: take it from "bentleycook"\. Whoever had it may be told\./u
  );
});

test("nobody else than the person read is taken off a card, or loses an item", async () => {
  const unsaid = await allowed(
    setCardMembers,
    { ...card, taken_off: [], usernames: [] },
    bentleyOn
  );
  const wrong = await allowed(
    setCardMembers,
    { ...card, taken_off: ["ada"], usernames: [] },
    bentleyOn
  );
  const whose = {
    ...card,
    id: CHECK_ITEM.id,
    name_now: CHECK_ITEM.name,
    username: null,
  };
  const { idMember: _left, ...silent } = CHECK_ITEM_ANSWER;
  const items = [
    await allowed(
      updateCheckItemTelling,
      { ...whose, username_now: null },
      ({ path }, usual) =>
        path.includes("/checkItem/")
          ? { ...CHECK_ITEM_ANSWER, idMember: WHO.id }
          : usual
    ),
    await allowed(updateCheckItemTelling, {
      ...whose,
      username_now: WHO.username,
    }),
    await allowed(
      updateCheckItemTelling,
      { ...whose, username_now: null },
      ({ path }, usual) => (path.includes("/checkItem/") ? silent : usual)
    ),
  ];
  const results = [unsaid, wrong, ...items];
  assert.deepEqual(
    results.map(({ failure }) => reasonOf(failure)),
    results.map(() => "other_members")
  );
  assert.ok(results.every(({ changes }) => changes.length === 0));
});

test("a comment and a link go only where the person read who sees them", async () => {
  const has = boardsSeenBy("public");
  const results = [
    await allowed(createComment, { ...card, ...MEMBERS, text: "Hi" }, has),
    await allowed(
      createAttachment,
      { ...card, ...MEMBERS, url: ATTACHMENT.url },
      has
    ),
  ];
  assert.deepEqual(
    results.map(({ failure }) => reasonOf(failure)),
    ["other_audience", "other_audience"]
  );
  assert.ok(results.every(({ changes }) => changes.length === 0));
});

test("a change that names nothing to change is refused before anything is sent", async () => {
  const { run, sent } = standIn(ok(null));
  const results = [
    await run(call(updateBoard, { board_id: "dQHqCohZ" })),
    await run(call(createBoard, { name: "Roadmap", workspace_id: "w1" })),
    await run(call(updateList, { id: LIST_ID })),
    await run(
      call(updateCheckItem, { card_id: card.card_id, id: CHECK_ITEM.id })
    ),
    await run(
      call(updateCheckItemTelling, {
        ...card,
        id: CHECK_ITEM.id,
        name_now: CHECK_ITEM.name,
      })
    ),
    await run(call(updateLabel, { id: LABEL.id })),
    await run(call(invite, board)),
    await run(
      call(invite, { ...board, email: "a@example.com", username: "bo" })
    ),
    await run(
      call(createAttachment, { ...card, ...MEMBERS, url: "file:///etc/hosts" })
    ),
  ];
  assert.ok(results.every(({ _tag }) => _tag === "Failure"));
  assert.deepEqual(sent, []);
});
