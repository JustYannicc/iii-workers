// Every change that waits for the person, one row each, for approved.test.ts and
// request-paths.test.ts.
import {
  archiveSharedBoard,
  copyCard,
  createAttachment,
  createComment,
  deleteAttachment,
  deleteBoard,
  deleteCard,
  deleteCheckItem,
  deleteChecklist,
  deleteComment,
  deleteLabel,
  describeArchiveSharedBoard,
  describeCopyCard,
  describeCreateAttachment,
  describeCreateComment,
  describeDeleteAttachment,
  describeDeleteBoard,
  describeDeleteCard,
  describeDeleteCheckItem,
  describeDeleteChecklist,
  describeDeleteComment,
  describeDeleteLabel,
  describeInvite,
  describeMoveBoard,
  describeMoveCard,
  describeMoveList,
  describeSetBoardVisibility,
  describeRemoveBoardMember,
  describeReopenBoard,
  describeSetCardMembers,
  describeUpdateCheckItemTelling,
  describeUpdateComment,
  invite,
  moveBoard,
  moveCard,
  moveList,
  setBoardVisibility,
  removeBoardMember,
  reopenBoard,
  setCardMembers,
  updateCheckItemTelling,
  updateComment,
} from "../src/contracts.ts";
import { change } from "./change.ts";
import type { Change } from "./change.ts";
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
  COMMENT,
  LABEL,
  LIST,
  LIST_ID,
  NOTHING,
  ok,
  there,
  WHO,
  WORKSPACE,
} from "./fixtures.ts";

/** The board as Trello answers it once its Workspace sees it. */
const ORG_BOARD = {
  ...CHANGED_BOARD,
  prefs: { permissionLevel: "org" },
};
const board = { account: "work", board_id: "dQHqCohZ", board_name: "Roadmap" };
const card = {
  account: "work",
  board_name: "Roadmap",
  card_id: "AbCd1234",
  card_name: CARD.name,
};
const item = { ...card, id: CHECK_ITEM.id, name_now: CHECK_ITEM.name };
const comment = {
  ...card,
  author: "Bentley Cook",
  id: COMMENT.id,
  starts_with: "Can never go wrong with bowie",
};
const label = {
  account: "work",
  board_name: "Roadmap",
  color_now: "yellow",
  id: LABEL.id,
  name_now: "Overdue",
};

/** Another board, where a card is before it moves. */
const IDEAS = { id: "5abbe4b7ddc1b351ef961498", name: "Ideas" };

export const changes: readonly Change[] = [
  change({
    answers: ok(ORG_BOARD),
    contract: setBoardVisibility,
    describe: describeSetBoardVisibility,
    expected: {
      answer: ORG_BOARD,
      body: {},
      line: 'Let everyone in the Workspace "Organization Name" see the Trello board "Roadmap" with all its cards, and join and change it unless its settings forbid that. As account "work" (dQHqCohZ)',
      paths: [
        "GET /1/boards/dQHqCohZ?fields=idOrganization%2Cname",
        "GET /1/organizations/5abbe4b7ddc1b351ef961419?fields=displayName",
        "GET /1/boards/dQHqCohZ?fields=prefs",
        "PUT /1/boards/dQHqCohZ?prefs%2FpermissionLevel=org",
      ],
    },

    input: {
      ...board,
      visibility: "org",
      visibility_now: "private",
      workspace_name: WORKSPACE.displayName,
    },
  }),
  change({
    answers: ok({ ...BOARD, closed: true }),
    contract: archiveSharedBoard,
    describe: describeArchiveSharedBoard,
    expected: {
      answer: { ...CHANGED_BOARD, closed: true },
      body: { closed: true },
      line: 'Archive the Trello board "Roadmap" for its members (and paid Workspace admins): hidden, nobody can change it, and its members are told. Nothing is deleted. As account "work" (dQHqCohZ)',
      paths: [
        "GET /1/boards/dQHqCohZ?fields=idOrganization%2Cname",
        "GET /1/boards/dQHqCohZ?fields=prefs",
        "PUT /1/boards/dQHqCohZ",
      ],
    },

    input: { ...board, visibility_now: "private" },
  }),
  change({
    answers: ok(BOARD),
    contract: reopenBoard,
    describe: describeReopenBoard,
    expected: {
      answer: CHANGED_BOARD,
      body: { closed: false },
      line: 'Bring back the Trello board "Roadmap", for everyone who could see it. Refused if a guest costs money or is shut out; a free Workspace over 10 people is view-only. As account "work" (dQHqCohZ)',
      paths: [
        "GET /1/boards/dQHqCohZ?fields=idOrganization%2Cname",
        "GET /1/organizations/5abbe4b7ddc1b351ef961419/newBillableGuests/5abbe4b7ddc1b351ef961414",
        "PUT /1/boards/dQHqCohZ",
      ],
    },

    input: board,
  }),
  change({
    answers: ok(BOARD),
    contract: moveBoard,
    describe: describeMoveBoard,
    expected: {
      answer: CHANGED_BOARD,
      body: { idOrganization: WORKSPACE.id },
      line: 'Move Trello board "Roadmap" to Workspace "Organization Name": its members see it, and paid Workspace admins there, not here. Refused if a guest costs money or is shut out; a free Workspace over 10 people is view-only. As account "work" (dQHqCohZ)',
      paths: [
        "GET /1/boards/dQHqCohZ?fields=idOrganization%2Cname",
        "GET /1/organizations/5abbe4b7ddc1b351ef961419?fields=displayName",
        "GET /1/boards/dQHqCohZ?fields=prefs",
        "GET /1/organizations/5abbe4b7ddc1b351ef961419/newBillableGuests/5abbe4b7ddc1b351ef961414",
        "PUT /1/boards/dQHqCohZ",
      ],
    },

    input: {
      ...board,
      visibility_now: "private",
      workspace_id: WORKSPACE.id,
      workspace_name: WORKSPACE.displayName,
    },
  }),
  change({
    answers: ok({ ...LIST, subscribed: false }),
    contract: moveList,
    describe: describeMoveList,
    expected: {
      answer: LIST,
      body: { idBoard: BOARD_ID, pos: "top" },
      line: 'Move Trello list "To do" with its cards, board "Roadmap", to board "Roadmap", first: its members (and paid Workspace admins) see them, off the old board. Lost: the cards\' history, members not there. As account "work" (5abbe4b7ddc1b351ef961415)',
      paths: [
        "GET /1/lists/5abbe4b7ddc1b351ef961415?fields=idBoard%2Cname",
        "GET /1/boards/5abbe4b7ddc1b351ef961414?fields=idOrganization%2Cname",
        "GET /1/boards/dQHqCohZ?fields=idOrganization%2Cname",
        "GET /1/boards/5abbe4b7ddc1b351ef961414?fields=prefs",
        "PUT /1/lists/5abbe4b7ddc1b351ef961415",
      ],
    },

    input: {
      account: "work",
      board_name: "Roadmap",
      id: LIST_ID,
      name_now: "To do",
      pos: "top",
      to_board_id: "dQHqCohZ",
      to_board_name: "Roadmap",
      to_public_board: false,
      to_workspace_board: false,
    },
  }),
  change({
    answers: ok(CARD),
    contract: moveCard,
    describe: describeMoveCard,
    expected: {
      answer: CARD_KEPT,
      body: { idBoard: BOARD_ID, idList: LIST_ID },
      line: 'Move Trello card "Quarterly report", board "Ideas", to ANOTHER board "Roadmap", list "To do": its members (and paid Workspace admins) see it, off the old board. Lost: history, members not there. Told: watchers. As account "work" (AbCd1234)',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "GET /1/lists/5abbe4b7ddc1b351ef961415?fields=idBoard%2Cname",
        "GET /1/boards/5abbe4b7ddc1b351ef961414?fields=idOrganization%2Cname",
        "GET /1/boards/5abbe4b7ddc1b351ef961414?fields=prefs",
        "PUT /1/cards/AbCd1234",
      ],
    },
    has: (sent) =>
      sent.path === "/1/cards/AbCd1234"
        ? { ...CARD, board: IDEAS, idBoard: IDEAS.id }
        : there(sent),
    input: {
      ...card,
      board_name: "Ideas",
      to_board_name: "Roadmap",
      to_list_id: LIST_ID,
      to_list_name: "To do",
      to_public_board: false,
      to_workspace_board: false,
    },
  }),
  change({
    answers: ok({ ...CARD, idMembers: [WHO.id] }),
    contract: setCardMembers,
    describe: describeSetCardMembers,
    expected: {
      answer: { ...CARD_KEPT, idMembers: [WHO.id] },
      body: { idMembers: WHO.id },
      line: 'Take off "ada". Then on the Trello card "Quarterly report" of the board "Roadmap": "bentleycook". Whoever is new on it is told, whoever comes off may be. As account "work" (AbCd1234)',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "GET /1/cards/AbCd1234/members?fields=username",
        "GET /1/boards/5abbe4b7ddc1b351ef961414/memberships?member=true&member_fields=fullName%2Cusername",
        "PUT /1/cards/AbCd1234",
      ],
    },

    has: (sent) =>
      sent.path.endsWith("/members")
        ? [{ id: IDEAS.id, username: "ada" }]
        : there(sent),
    input: { ...card, taken_off: ["ada"], usernames: ["bentleycook"] },
  }),
  change({
    answers: ok({
      ...CHECK_ITEM_ANSWER,
      due: "2026-12-24T17:00:00.000Z",
      idMember: WHO.id,
    }),
    contract: updateCheckItemTelling,
    describe: describeUpdateCheckItemTelling,
    expected: {
      answer: {
        ...CHECK_ITEM,
        before: { due: null },
        due: "2026-12-24T17:00:00.000Z",
        idMember: WHO.id,
      },
      body: { due: "2026-12-24T17:00:00Z", idMember: WHO.id },
      line: 'Trello check item "Ask Bentley", card "Quarterly report", board "Roadmap": take it from "ada" for "bentleycook", due "2026-12-24T17:00:00Z". Whoever gets it is told, whoever had it may be told. As account "work" (5dc9b509f02f4314edc4303a)',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "GET /1/cards/AbCd1234/checkItem/5dc9b509f02f4314edc4303a?fields=due%2CidMember%2Cname",
        "GET /1/members/ada?fields=username",
        "GET /1/boards/5abbe4b7ddc1b351ef961414/memberships?member=true&member_fields=fullName%2Cusername",
        "PUT /1/cards/AbCd1234/checkItem/5dc9b509f02f4314edc4303a",
      ],
    },

    has: (sent) =>
      sent.path.includes("/checkItem/")
        ? { ...CHECK_ITEM_ANSWER, idMember: IDEAS.id }
        : ({ ada: { id: IDEAS.id, username: "ada" } }[
            sent.path.replace("/1/members/", "")
          ] ?? there(sent)),
    input: {
      ...item,
      due: "2026-12-24T17:00:00Z",
      username: "bentleycook",
      username_now: "ada",
    },
  }),
  change({
    answers: ok(COMMENT),
    contract: createComment,
    describe: describeCreateComment,
    expected: {
      answer: { date: COMMENT.date, id: COMMENT.id, text: COMMENT.data.text },
      body: { text: COMMENT.data.text },
      line: 'Comment "Can never go wrong with bowie" on the Trello card "Quarterly report" of the board "Roadmap": its members (and paid Workspace admins) can read it. Watchers of the card, list or board are told. As account "work" (AbCd1234)',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "GET /1/boards/5abbe4b7ddc1b351ef961414?fields=prefs",
        "POST /1/cards/AbCd1234/actions/comments",
      ],
    },

    input: {
      ...card,
      text: COMMENT.data.text,
      to_public_board: false,
      to_workspace_board: false,
    },
  }),
  change({
    answers: NOTHING,
    contract: deleteBoard,
    describe: describeDeleteBoard,
    expected: {
      answer: { id: "dQHqCohZ" },

      line: 'Delete the Trello board "Roadmap" for good, with all its lists and cards, for everyone on it. As account "work" (dQHqCohZ)',
      paths: [
        "GET /1/boards/dQHqCohZ?fields=idOrganization%2Cname",
        "DELETE /1/boards/dQHqCohZ",
      ],
    },
    input: board,
  }),
  change({
    answers: ok({ id: BOARD_ID, members: [], memberships: [] }),
    contract: invite,
    describe: describeInvite,
    expected: {
      answer: {
        board_id: "dQHqCohZ",
        listed: false,
        role: "normal",
        sent: true,
      },
      body: { email: "someone@example.com", type: "normal" },
      line: 'Invite "someone@example.com" to Trello board "Roadmap" as a member, who may change cards and members. They are told and see it all; if on it, their role changes; a guest may cost money. As account "work" (dQHqCohZ)',
      paths: [
        "GET /1/boards/dQHqCohZ?fields=idOrganization%2Cname",
        "GET /1/boards/dQHqCohZ/memberships?member=true&member_fields=fullName%2Cusername",
        "PUT /1/boards/dQHqCohZ/members",
        "GET /1/boards/dQHqCohZ/memberships?member=true&member_fields=fullName%2Cusername",
      ],
    },
    input: { ...board, email: "someone@example.com" },
  }),
  change({
    answers: NOTHING,
    contract: removeBoardMember,
    describe: describeRemoveBoardMember,
    expected: {
      answer: { board_id: "dQHqCohZ", username: "bentleycook" },

      line: 'Take the Trello member "bentleycook" off the Trello board "Roadmap" and all its cards, with their automations there: a private board closes to them, unless an admin of its paid Workspace. As account "work" (dQHqCohZ)',
      paths: [
        "GET /1/boards/dQHqCohZ?fields=idOrganization%2Cname",
        "GET /1/members/bentleycook?fields=username",
        "DELETE /1/boards/dQHqCohZ/members/53baf533e697a982248cd73f",
      ],
    },
    input: { ...board, username: "bentleycook" },
  }),
  change({
    answers: ok({ ...CARD, name: "Next report" }),
    contract: copyCard,
    describe: describeCopyCard,
    expected: {
      answer: { ...CARD_KEPT, name: "Next report" },
      body: {
        idCardSource: CARD.id,
        idList: LIST_ID,
        keepFromSource: "checklists,labels",
        name: "Next report",
        pos: "top",
      },
      line: 'Copy Trello card "Quarterly report", board "Roadmap", to the same board, list "To do", as "Next report", without comments, files, people: its members (and paid Workspace admins) see it. Told: watchers. As account "work" (AbCd1234)',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "GET /1/lists/5abbe4b7ddc1b351ef961415?fields=idBoard%2Cname",
        "GET /1/boards/5abbe4b7ddc1b351ef961414?fields=idOrganization%2Cname",
        "GET /1/boards/5abbe4b7ddc1b351ef961414?fields=prefs",
        "POST /1/cards",
      ],
    },
    input: {
      ...card,
      keep: ["checklists", "labels"],
      name: "Next report",
      pos: "top",
      to_another_board: false,
      to_board_name: "Roadmap",
      to_list_id: LIST_ID,
      to_list_name: "To do",
      to_public_board: false,
      to_workspace_board: false,
    },
  }),
  change({
    answers: NOTHING,
    contract: deleteCard,
    describe: describeDeleteCard,
    expected: {
      answer: { id: "AbCd1234" },

      line: 'Delete the Trello card "Quarterly report" of the board "Roadmap" for good, with its comments, checklists and attachments, for everyone on the board. As account "work" (AbCd1234)',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "DELETE /1/cards/AbCd1234",
      ],
    },
    input: card,
  }),
  change({
    answers: NOTHING,
    contract: deleteChecklist,
    describe: describeDeleteChecklist,
    expected: {
      answer: { id: CHECKLIST.id },

      line: 'Delete the checklist "Before Friday" of the Trello card "Quarterly report" of the board "Roadmap" for good, with its items, for everyone on the board. As account "work" (5dc9b507756e182c76007621)',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "GET /1/cards/AbCd1234/checklists?checkItems=none&fields=name",
        "DELETE /1/checklists/5dc9b507756e182c76007621",
      ],
    },
    input: { ...card, id: CHECKLIST.id, name_now: "Before Friday" },
  }),
  change({
    answers: NOTHING,
    contract: deleteCheckItem,
    describe: describeDeleteCheckItem,
    expected: {
      answer: { id: CHECK_ITEM.id },

      line: 'Delete the checklist item "Ask Bentley" of the Trello card "Quarterly report" of the board "Roadmap" for good, for everyone on the board. As account "work" (5dc9b509f02f4314edc4303a)',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "GET /1/cards/AbCd1234/checkItem/5dc9b509f02f4314edc4303a?fields=due%2CidMember%2Cname",
        "DELETE /1/cards/AbCd1234/checkItem/5dc9b509f02f4314edc4303a",
      ],
    },
    input: item,
  }),
  change({
    answers: ok({ ...COMMENT, data: { ...COMMENT.data, text: "Ship it" } }),
    contract: updateComment,
    describe: describeUpdateComment,
    expected: {
      answer: {
        before: { text: COMMENT.data.text },
        date: COMMENT.date,
        id: COMMENT.id,
        text: "Ship it",
      },
      body: { text: "Ship it" },
      line: 'Change the comment by "Bentley Cook", "Can never go wrong with bowie", to say "Ship it", for everyone who sees the Trello card "Quarterly report" of the board "Roadmap". As account "work" (5e669f1f8b9d5e2a4c4d1f10)',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "GET /1/cards/AbCd1234/actions?fields=data%2Cdate&filter=commentCard&memberCreator_fields=fullName%2Cusername&page=0",
        "PUT /1/actions/5e669f1f8b9d5e2a4c4d1f10",
      ],
    },
    input: { ...comment, text: "Ship it" },
  }),
  change({
    answers: NOTHING,
    contract: deleteComment,
    describe: describeDeleteComment,
    expected: {
      answer: { id: COMMENT.id },

      line: 'Delete the comment by "Bentley Cook", "Can never go wrong with bowie", for good, for everyone who sees the Trello card "Quarterly report" of the board "Roadmap". As account "work" (5e669f1f8b9d5e2a4c4d1f10)',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "GET /1/cards/AbCd1234/actions?fields=data%2Cdate&filter=commentCard&memberCreator_fields=fullName%2Cusername&page=0",
        "DELETE /1/actions/5e669f1f8b9d5e2a4c4d1f10",
      ],
    },
    input: comment,
  }),
  change({
    answers: NOTHING,
    contract: deleteLabel,
    describe: describeDeleteLabel,
    expected: {
      answer: { id: LABEL.id },

      line: 'Delete the label "Overdue" (yellow) of the Trello board "Roadmap" for good and take it off every card. As account "work" (5abbe4b7ddc1b351ef961431)',
      paths: [
        "GET /1/labels/5abbe4b7ddc1b351ef961431?fields=color%2Cname%2CidBoard",
        "GET /1/boards/5abbe4b7ddc1b351ef961414?fields=idOrganization%2Cname",
        "DELETE /1/labels/5abbe4b7ddc1b351ef961431",
      ],
    },
    input: label,
  }),
  change({
    answers: ok([ATTACHMENT_ANSWER]),
    contract: createAttachment,
    describe: describeCreateAttachment,
    expected: {
      answer: ATTACHMENT,
      body: { name: ATTACHMENT.name, url: ATTACHMENT.url },
      line: 'Attach the link "https://admin.typeform.com/form/RzExEM/sha…", called "Deprecation Extension Notice", to the Trello card "Quarterly report" of the board "Roadmap": its members (and paid Workspace admins) see it, all watchers are told. As account "work"',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "GET /1/boards/5abbe4b7ddc1b351ef961414?fields=prefs",
        "POST /1/cards/AbCd1234/attachments",
      ],
    },
    input: {
      ...card,
      name: ATTACHMENT.name,
      to_public_board: false,
      to_workspace_board: false,
      url: ATTACHMENT.url,
    },
  }),
  change({
    answers: NOTHING,
    contract: deleteAttachment,
    describe: describeDeleteAttachment,
    expected: {
      answer: { id: ATTACHMENT.id },

      line: 'Remove the attachment "Deprecation Extension Notice" from the Trello card "Quarterly report" of the board "Roadmap" for good, for everyone on the board. As account "work" (5bc79d4206526d2279c1e6ea)',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "GET /1/cards/AbCd1234/attachments/5bc79d4206526d2279c1e6ea?fields=name",
        "DELETE /1/cards/AbCd1234/attachments/5bc79d4206526d2279c1e6ea",
      ],
    },
    input: { ...card, id: ATTACHMENT.id, name_now: ATTACHMENT.name },
  }),
];
