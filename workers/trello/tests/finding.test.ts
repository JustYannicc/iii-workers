// The reads beside the changes: what they ask Trello for, and what they make of its answer.
// No engine and no Trello.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { refusedWith } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  find,
  listAttachments,
  listBoardMembers,
  listChecklists,
  listComments,
  listLabels,
  listNotifications,
  listWorkspaces,
} from "../src/contracts.ts";
import {
  ATTACHMENT,
  ATTACHMENT_ANSWER,
  BOARD,
  BOARD_ID,
  CARD,
  CARD_KEPT,
  CHECK_ITEM_ANSWER,
  CHECKLIST,
  COMMENT,
  FIRST_SCOPES,
  LABEL,
  ok,
  standIn,
  WHO,
  WORKSPACE,
} from "./fixtures.ts";

test("a card's checklists come with their items and which are ticked", async () => {
  const { run, sent } = standIn(
    ok([
      {
        ...CHECKLIST,
        checkItems: [CHECK_ITEM_ANSWER],
        idBoard: BOARD_ID,
        idCard: CARD.id,
        pos: 16_384,
      },
    ])
  );
  const result = await run(
    call(listChecklists, { account: "work", card_id: "AbCd1234" })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      method: "GET",
      path: "/1/cards/AbCd1234/checklists",
      query: { checkItem_fields: "due,idMember,name,state", fields: "name" },
      service: "trello",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { checklists: [CHECKLIST] });
});

test("a card's comments say who wrote them, unless that account is gone", async () => {
  const { memberCreator: _gone, ...orphan } = COMMENT;
  const { run } = standIn(
    ok([COMMENT, { ...orphan, id: "5e669f1f8b9d5e2a4c4d1f11" }])
  );
  const result = await run(call(listComments, { card_id: "AbCd1234" }));
  const text = "Can never go wrong with bowie";
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    more: false,
    next_page: null,
    comments: [
      {
        author: "Bentley Cook",
        by: WHO,
        date: COMMENT.date,
        id: COMMENT.id,
        more_characters: 0,
        starts_with: text,
        text,
      },
      {
        author: null,
        date: COMMENT.date,
        id: "5e669f1f8b9d5e2a4c4d1f11",
        more_characters: 0,
        starts_with: text,
        text,
      },
    ],
  });
});

test("labels, attachments and Workspaces keep the contract's fields", async () => {
  const labels = await standIn(ok([{ ...LABEL, idBoard: BOARD_ID }])).run(
    call(listLabels, { board_id: "dQHqCohZ" })
  );
  assert.ok(labels._tag === "Success");
  assert.deepEqual(labels.success, { labels: [LABEL] });

  const attachments = await standIn(ok([ATTACHMENT_ANSWER])).run(
    call(listAttachments, { card_id: "AbCd1234" })
  );
  assert.ok(attachments._tag === "Success");
  assert.deepEqual(attachments.success, { attachments: [ATTACHMENT] });

  const { run, sent } = standIn(
    ok([{ ...WORKSPACE, name: "organizationname" }])
  );
  const workspaces = await run(call(listWorkspaces, {}));
  assert.deepEqual(sent, [
    {
      method: "GET",
      path: "/1/members/me/organizations",
      query: { fields: "displayName,url" },
      service: "trello",
    },
  ]);
  assert.ok(workspaces._tag === "Success");
  assert.deepEqual(workspaces.success, { workspaces: [WORKSPACE] });
});

test("who is on a board comes with their role, and whether they took the invitation up", async () => {
  const { run } = standIn(
    ok([
      {
        deactivated: false,
        id: "5612e4fb1b25c15e8737234b",
        idMember: WHO.id,
        member: WHO,
        memberType: "admin",
        unconfirmed: false,
      },
    ])
  );
  const result = await run(call(listBoardMembers, { board_id: "dQHqCohZ" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    members: [{ ...WHO, memberType: "admin", unconfirmed: false }],
  });
});

test("a search looks through cards and boards, by the start of a word too", async () => {
  const { run, sent } = standIn(
    ok({ boards: [BOARD], cards: [CARD], options: { partial: true } })
  );
  const result = await run(
    call(find, { account: "work", limit: 5, query: "report due:week" })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      method: "GET",
      path: "/1/search",
      query: {
        board_fields:
          "closed,dateLastActivity,desc,idOrganization,name,prefs,url",
        boards_limit: "5",
        card_fields:
          "closed,dateLastActivity,desc,due,dueComplete,idBoard,idLabels,idList,idMembers,labels,name,pos,url",
        cards_limit: "5",
        modelTypes: "cards,boards",
        partial: "true",
        query: "report due:week",
      },
      service: "trello",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    boards: [BOARD],
    boards_more: false,
    cards: [CARD_KEPT],
    more: false,
    next_page: null,
  });
});

test("a found card may come without whether its date is done, and a member without a username", async () => {
  const { dueComplete: _done, ...card } = CARD;
  const { dueComplete: _kept, ...kept } = CARD_KEPT;
  const found = await standIn(ok({ cards: [card] })).run(
    call(find, { query: "report" })
  );
  assert.ok(found._tag === "Success");
  assert.deepEqual(found.success, {
    boards: [],
    boards_more: false,
    cards: [kept],
    more: false,
    next_page: null,
  });

  const { username: _name, ...member } = WHO;
  const members = await standIn(
    ok([{ member, memberType: "normal", unconfirmed: true }])
  ).run(call(listBoardMembers, { board_id: "dQHqCohZ" }));
  assert.ok(members._tag === "Success");
  assert.deepEqual(members.success, {
    members: [{ ...member, memberType: "normal", unconfirmed: true }],
  });
  const nameless = { ...member, username: null };
  const nulls = await standIn(
    ok([{ member: nameless, memberType: "normal", unconfirmed: true }])
  ).run(call(listBoardMembers, { board_id: "dQHqCohZ" }));
  assert.ok(nulls._tag === "Success");
  assert.equal(nulls.success.members[0]?.username, null);
});

test("notifications say what happened, where and who did it, as far as Trello says", async () => {
  const { run, sent } = standIn(
    ok([
      {
        data: {
          board: { id: BOARD_ID, name: "Roadmap", shortLink: "3CsPkqOF" },
          card: { id: CARD.id, name: CARD.name },
          text: "@me have a look",
        },
        date: "2019-11-08T16:02:52.763Z",
        id: "5dc591ac425f2a223aba0a8e",
        memberCreator: { ...WHO, avatarHash: null },
        type: "mentionedOnCard",
        unread: true,
      },
      {
        data: { board: { id: BOARD_ID } },
        date: "2019-11-07T16:02:52.763Z",
        id: "5dc591ac425f2a223aba0a8f",
        memberCreator: null,
        type: "cardDueSoon",
        unread: false,
      },
    ])
  );
  const result = await run(
    call(listNotifications, { limit: 2, page: 1, show: "unread" })
  );
  assert.deepEqual(sent[0]?.query, {
    fields: "data,date,type,unread",
    memberCreator_fields: "fullName,username",
    limit: "2",
    page: "1",
    read_filter: "unread",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    more: true,
    next_page: 2,
    notifications: [
      {
        board: { id: BOARD_ID, name: "Roadmap" },
        by: WHO,
        card: { id: CARD.id, name: CARD.name },
        date: "2019-11-08T16:02:52.763Z",
        id: "5dc591ac425f2a223aba0a8e",
        text: "@me have a look",
        type: "mentionedOnCard",
        unread: true,
      },
      {
        date: "2019-11-07T16:02:52.763Z",
        id: "5dc591ac425f2a223aba0a8f",
        type: "cardDueSoon",
        unread: false,
      },
    ],
  });
});

test("an account from before the newer rights is sent to sign in, and Trello is not asked", async () => {
  const { run, sent } = standIn(ok([]), FIRST_SCOPES);
  const result = await run(call(listWorkspaces, {}));
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure._tag === "SignInRequired");
  assert.match(result.failure.reason, /read:organization:trello/u);
  assert.deepEqual(sent, []);
});

test("a read Trello refuses reaches the caller with its status alone", async () => {
  const { run } = standIn({ body: "unauthorized permission", status: 401 });
  const result = await run(call(listWorkspaces, {}));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(refusedWith(result.failure), { code: "other", status: 401 });
  assert.ok(
    !JSON.stringify(result.failure).includes("unauthorized permission")
  );
});

test("exactly the functions that change nothing are read-only, and only those are open to agents", async () => {
  const exported: readonly unknown[] = Object.values(
    await import("../src/contracts.ts")
  );
  const contracts = exported.filter(
    (value): value is { id: string; readOnly?: boolean; onBehalf?: string } =>
      typeof value === "object" &&
      value !== null &&
      "id" in value &&
      typeof value.id === "string" &&
      value.id.startsWith("trello::")
  );
  const permissions = await readFile(
    new URL("../iii-permissions.yaml", import.meta.url),
    "utf-8"
  );
  const open = permissions
    .split("\n")
    .flatMap(
      (line) => /^ {2}- (?<id>trello::\S+)$/u.exec(line)?.groups?.id ?? []
    );
  const reads = contracts.filter(({ readOnly }) => readOnly === true);
  assert.deepEqual(open.toSorted(), reads.map(({ id }) => id).toSorted());
  const asking = contracts.flatMap(({ id, onBehalf }) =>
    onBehalf === "sends" ? [id] : []
  );
  assert.deepEqual(asking.toSorted(), [
    "trello::attachments::create",
    "trello::attachments::delete",
    "trello::board-members::invite",
    "trello::board-members::remove",
    "trello::boards::archive-shared",
    "trello::boards::delete",
    "trello::boards::move",
    "trello::boards::reopen",
    "trello::boards::set-visibility",
    "trello::cards::copy",
    "trello::cards::delete",
    "trello::cards::move",
    "trello::cards::set-members",
    "trello::check-items::delete",
    "trello::check-items::update-telling",
    "trello::checklists::delete",
    "trello::comments::create",
    "trello::comments::delete",
    "trello::comments::update",
    "trello::labels::delete",
    "trello::lists::move",
  ]);
  // The two private events act for nobody.
  const events = contracts.flatMap(({ id, onBehalf, readOnly }) =>
    readOnly === true || onBehalf === "sends" || onBehalf === "nobody_else"
      ? []
      : [id]
  );
  assert.deepEqual(events.toSorted(), [
    "trello::cards::on-event",
    "trello::on-card-changed",
  ]);
});

test("a full card page can continue independently of the boards", async () => {
  const result = await standIn(ok({ cards: [CARD] })).run(
    call(find, { limit: 1, page: 3, query: "report" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.more, true);
  assert.equal(result.success.boards_more, false);
  assert.equal(result.success.next_page, 4);
  const boards = await standIn(ok({ boards: [BOARD] })).run(
    call(find, { limit: 1, query: "Roadmap" })
  );
  assert.ok(boards._tag === "Success");
  assert.equal(boards.success.boards_more, true);
  assert.equal(boards.success.next_page, null);
});

test("a full final page of comments may leave older ones out", async () => {
  const result = await standIn(
    ok(Array.from({ length: 50 }, () => COMMENT))
  ).run(call(listComments, { card_id: "AbCd1234", page: 19 }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.more, true);
  assert.equal(result.success.next_page, null);
});
