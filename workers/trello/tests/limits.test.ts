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
  copyCard,
  createAttachment,
  createBoard,
  deleteBoard,
  deleteCard,
  deleteComment,
  describeCopyCard,
  describeCreateBoard,
  describeDeleteComment,
  describeUpdateBoard,
  describeUpdateList,
  invite,
  NotWhatWasApproved,
  removeBoardMember,
  updateBoard,
  updateCheckItem,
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
  const list = await allowed(
    updateList,
    { board_name: "Roadmap", id: LIST_ID, name: "Next", name_now: "To do" },
    elsewhere
  );
  const label = await allowed(
    updateLabel,
    {
      board_name: "Roadmap",
      color_now: "yellow",
      id: LABEL.id,
      name: "Late",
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
    'Copy the Trello card "Quarterly report" (AbCd1234) on the board "Roadmap" into the list "To do" of ANOTHER board, "Roadmap", whose members then see the copy, with everything on it, its comments and attachments too, as the default account'
  );
});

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

for (const [level, right, wrong, words] of [
  [
    "public",
    EVERYONE,
    [MEMBERS, WORKSPACE_WIDE],
    "which is PUBLIC: anyone on the internet can then see",
  ],
  [
    "org",
    WORKSPACE_WIDE,
    [MEMBERS, EVERYONE],
    "which its whole Workspace sees: everyone in the Workspace, not only the board's members, can then see",
  ],
  ["private", MEMBERS, [EVERYONE, WORKSPACE_WIDE], "whose members then see"],
] as const) {
  test(`a card is copied and a list moved to a board seen as ${level} only when the person read so`, async () => {
    const has = boardsSeenBy(level);
    const copied = await allowed(
      copyCard,
      { ...copy, ...right },
      (sent, usual) => (sent.method === "POST" ? CARD : has(sent, usual))
    );
    const moved = await allowed(
      updateList,
      { ...moving, ...right },
      (sent, usual) => (sent.method === "PUT" ? LIST : has(sent, usual))
    );
    assert.ok(copied.result._tag === "Success", JSON.stringify(copied.result));
    assert.ok(moved.result._tag === "Success", JSON.stringify(moved.result));

    const [one, two] = wrong;
    const results = [
      await allowed(copyCard, { ...copy, ...one }, has),
      await allowed(copyCard, { ...copy, ...two }, has),
      await allowed(updateList, { ...moving, ...one }, has),
      await allowed(updateList, { ...moving, ...two }, has),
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
      call(describeUpdateList, { arguments: { ...moving, ...right } })
    );
    assert.ok(copyLine._tag === "Success" && moveLine._tag === "Success");
    assert.ok(
      copyLine.success.summary.includes(`of the same board, ${words} the copy`)
    );
    assert.ok(
      moveLine.success.summary.endsWith(
        `move it with its cards to the board "Roadmap" (dQHqCohZ), ${words} its cards`
      )
    );
  });
}

test("a board seen by whom Trello's reference does not name takes nothing", async () => {
  const has = boardsSeenBy("enterprise");
  const copied = await allowed(copyCard, copy, has);
  const moved = await allowed(updateList, { ...moving, ...MEMBERS }, has);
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
  const list = await allowed(updateList, {
    board_name: "Roadmap",
    id: LIST_ID,
    name_now: "To do",
    to_board_id: "Other123",
    to_board_name: "Holidays",
    ...MEMBERS,
  });
  assert.equal(reasonOf(list.failure), "reads_otherwise");
  const moved = await allowed(updateBoard, {
    ...board,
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
    const moved = await allowed(updateBoard, move, has);
    const reopened = await allowed(
      updateBoard,
      { ...board, closed: false },
      has
    );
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
    updateBoard,
    { ...board, closed: false },
    ({ path }, usual) => (path.startsWith("/1/boards/") ? unsaid : usual)
  );
  assert.equal(failure?._tag, "UnexpectedAnswer");
  assert.deepEqual(changes, []);
});

test("an object of nothing but empty lists says there are no such guests", async () => {
  const { result } = await allowed(
    updateBoard,
    { ...board, closed: false },
    (sent, usual) =>
      sent.path.includes(GUESTS)
        ? { guests: [], members: [] }
        : changedBoard(sent, usual)
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
});

test("a board Trello answers as seen by others than asked is not reported as done", async () => {
  const { prefs: _left, ...unsaid } = CHANGED_BOARD;
  const input = { ...board, visibility: "private" as const };
  const results = [
    await allowed(updateBoard, input, seenBy("public")),
    await allowed(updateBoard, input, ({ method }, usual) =>
      method === "GET" ? usual : unsaid
    ),
    await allowed(createBoard, { name: "Roadmap" }, seenBy("org")),
  ];
  for (const { changes, failure } of results) {
    assert.ok(failure?._tag === "NotAsAsked");
    assert.deepEqual(failure.fields, ["visibility"]);
    assert.equal(changes.length, 1);
  }
  const done = await allowed(updateBoard, input, seenBy("private"));
  assert.ok(done.result._tag === "Success");
});

test("a board without such guests moves, and only what brings it in asks about them", async () => {
  const moved = await allowed(updateBoard, move, changedBoard);
  assert.ok(moved.result._tag === "Success", JSON.stringify(moved.result));
  assert.deepEqual(moved.sent.map(wentTo), [
    "GET /1/boards/dQHqCohZ?fields=idOrganization%2Cname",
    "GET /1/organizations/5abbe4b7ddc1b351ef961419?fields=displayName",
    "GET /1/organizations/5abbe4b7ddc1b351ef961419/newBillableGuests/5abbe4b7ddc1b351ef961414",
    "PUT /1/boards/dQHqCohZ",
  ]);
  const renamed = await allowed(
    updateBoard,
    { ...board, name: "Roadmap" },
    changedBoard
  );
  assert.ok(renamed.result._tag === "Success");
  assert.ok(renamed.sent.every(({ path }) => !path.includes(GUESTS)));
  const line = await standIn(ok(null)).run(
    call(describeUpdateBoard, { arguments: { ...board, closed: false } })
  );
  assert.ok(line._tag === "Success");
  assert.match(
    line.success.summary,
    /bring it back\. This can make guests of the board cost the Workspace money/u
  );
});

test("a board its whole Workspace sees has to be in one", async () => {
  const { changes, failure } = await allowed(
    updateBoard,
    { ...board, visibility: "org" },
    ({ path }, usual) =>
      path.startsWith("/1/boards/") ? { ...BOARD, idOrganization: null } : usual
  );
  assert.equal(failure?._tag, "NoWorkspace");
  assert.deepEqual(changes, []);
});

test("a new board says which lists it starts with, and who sees it", async () => {
  const line = await standIn(ok(null)).run(
    call(describeCreateBoard, { arguments: { name: "Roadmap" } })
  );
  assert.ok(line._tag === "Success");
  assert.equal(
    line.success.summary,
    'Make the Trello board "Roadmap", as the default account, private: only its members see it, with the lists To Do, Doing and Done'
  );
  const { changes } = await allowed(
    createBoard,
    { name: "Roadmap" },
    () => CHANGED_BOARD
  );
  assert.deepEqual(changes[0]?.body, {
    name: "Roadmap",
    prefs_permissionLevel: "private",
  });
});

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
    {
      board_name: "Roadmap",
      closed: true,
      id: LIST_ID,
      name: "Next",
      name_now: "To do",
    },
    ({ method }, usual) => (method === "PUT" ? LIST : usual)
  );
  assert.ok(failure?._tag === "NotAsAsked");
  assert.deepEqual(failure.fields, ["closed", "name"]);
  assert.equal(failure.made, false);
  assert.ok(!`${failure.message}${JSON.stringify(failure)}`.includes("Next"));
  assert.equal(changes.length, 1);
});

test("line ends and blanks around a text are no difference, its words are", async () => {
  const input = { ...comment, text: "Ship it\r\ntoday " };
  const same = await allowed(
    updateComment,
    input,
    textAnswered("Ship it\ntoday")
  );
  assert.ok(same.result._tag === "Success", JSON.stringify(same.result));
  const other = await allowed(updateComment, input, textAnswered("Ship it"));
  assert.ok(other.failure?._tag === "NotAsAsked");
  assert.deepEqual(other.failure.fields, ["text"]);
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
  assert.equal(
    line.success.summary,
    `Delete the comment by "Bentley Cook" that begins "${starts_with}" (2 more characters), on the Trello card "Quarterly report" (AbCd1234) on the board "Roadmap" for good, as the default account, for everyone on the board`
  );
});

test("an attachment Trello answers with another address is not reported as done", async () => {
  const input = { ...card, url: "https://example.com" };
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
    { ...card, url: ATTACHMENT.url },
    ({ method }, usual) => (method === "POST" ? ATTACHMENT_ANSWER : usual)
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, ATTACHMENT);
});

test("a change that names nothing to change, or half of something, is refused before anything is sent", async () => {
  const { run, sent } = standIn(ok(null));
  const list = { board_name: "Roadmap", id: LIST_ID, name_now: "To do" };
  const results = [
    await run(call(updateBoard, board)),
    await run(call(updateBoard, { ...board, workspace_id: "w1" })),
    await run(call(createBoard, { name: "Roadmap", workspace_id: "w1" })),
    await run(call(createBoard, { name: "Roadmap", visibility: "org" })),
    await run(call(updateList, list)),
    await run(call(updateList, { ...list, to_board_id: "dQHqCohZ" })),
    await run(
      call(updateList, {
        ...list,
        to_board_id: "dQHqCohZ",
        to_board_name: "Roadmap",
      })
    ),
    await run(
      call(updateCheckItem, {
        ...card,
        id: CHECK_ITEM.id,
        name_now: CHECK_ITEM.name,
      })
    ),
    await run(
      call(updateLabel, {
        board_name: "Roadmap",
        color_now: "yellow",
        id: LABEL.id,
        name_now: "",
      })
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
