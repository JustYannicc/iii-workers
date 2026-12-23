// Every change that waits for the person, one row each, for approved.test.ts and
// request-paths.test.ts.
import {
  copyCard,
  createAttachment,
  createBoard,
  createCheckItem,
  createChecklist,
  createLabel,
  createList,
  deleteAttachment,
  deleteBoard,
  deleteCard,
  deleteCheckItem,
  deleteChecklist,
  deleteComment,
  deleteLabel,
  describeCopyCard,
  describeCreateAttachment,
  describeCreateBoard,
  describeCreateCheckItem,
  describeCreateChecklist,
  describeCreateLabel,
  describeCreateList,
  describeDeleteAttachment,
  describeDeleteBoard,
  describeDeleteCard,
  describeDeleteCheckItem,
  describeDeleteChecklist,
  describeDeleteComment,
  describeDeleteLabel,
  describeInvite,
  describeRemoveBoardMember,
  describeUpdateBoard,
  describeUpdateCheckItem,
  describeUpdateComment,
  describeUpdateLabel,
  describeUpdateList,
  invite,
  removeBoardMember,
  updateBoard,
  updateCheckItem,
  updateComment,
  updateLabel,
  updateList,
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
  WORKSPACE,
} from "./fixtures.ts";

/** The new board as Trello answers it, described and seen as asked. */
const ORG_BOARD = {
  ...CHANGED_BOARD,
  desc: "Ours",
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

export const changes: readonly Change[] = [
  change({
    answers: ok(ORG_BOARD),
    contract: createBoard,
    describe: describeCreateBoard,
    expected: {
      answer: ORG_BOARD,
      body: {
        defaultLists: false,
        desc: "Ours",
        idOrganization: WORKSPACE.id,
        name: "Roadmap",
        prefs_permissionLevel: "org",
      },
      line: 'Make the Trello board "Roadmap", as account work, seen by everyone in its Workspace, in the Workspace "Organization Name", without any list, described as "Ours"',
      paths: [
        "GET /1/organizations/5abbe4b7ddc1b351ef961419?fields=displayName",
        "POST /1/boards/",
      ],
    },
    input: {
      account: "work",
      default_lists: false,
      desc: "Ours",
      name: "Roadmap",
      visibility: "org",
      workspace_id: WORKSPACE.id,
      workspace_name: WORKSPACE.displayName,
    },
  }),
  change({
    answers: ok({ ...BOARD, closed: true, name: "Old roadmap" }),
    contract: updateBoard,
    describe: describeUpdateBoard,
    expected: {
      answer: { ...CHANGED_BOARD, closed: true, name: "Old roadmap" },
      body: { closed: true, name: "Old roadmap" },
      line: 'Change the Trello board "Roadmap" (dQHqCohZ), as account work, for everyone on it: archive it, rename it to "Old roadmap", make it private: only its members see it',
      paths: [
        "GET /1/boards/dQHqCohZ?fields=idOrganization%2Cname",
        "PUT /1/boards/dQHqCohZ?prefs%2FpermissionLevel=private",
      ],
    },
    input: {
      ...board,
      closed: true,
      name: "Old roadmap",
      visibility: "private",
    },
  }),
  change({
    answers: NOTHING,
    contract: deleteBoard,
    describe: describeDeleteBoard,
    expected: {
      answer: { id: "dQHqCohZ" },

      line: 'Delete the Trello board "Roadmap" (dQHqCohZ) for good, as account work, with all its lists and cards, for everyone on it',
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
      line: 'Invite someone@example.com to the Trello board "Roadmap" (dQHqCohZ), as account work, as a normal member; they are told and see the whole board. If they are on it already, this changes what they may do there; if they are a guest on another board of its Workspace, Trello may charge the Workspace for them',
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

      line: 'Take the Trello member bentleycook off the Trello board "Roadmap" (dQHqCohZ), as account work',
      paths: [
        "GET /1/boards/dQHqCohZ?fields=idOrganization%2Cname",
        "GET /1/members/bentleycook?fields=username",
        "DELETE /1/boards/dQHqCohZ/members/53baf533e697a982248cd73f",
      ],
    },
    input: { ...board, username: "bentleycook" },
  }),
  change({
    answers: ok({ ...LIST, limits: {} }),
    contract: createList,
    describe: describeCreateList,
    expected: {
      answer: LIST,
      body: { idBoard: BOARD_ID, name: "To do", pos: "bottom" },
      line: 'Add the list "To do" to the Trello board "Roadmap" (dQHqCohZ), last, as account work',
      paths: [
        "GET /1/boards/dQHqCohZ?fields=idOrganization%2Cname",
        "POST /1/lists",
      ],
    },
    input: { ...board, name: "To do", pos: "bottom" },
  }),
  change({
    answers: ok({ ...LIST, name: "Next", subscribed: false }),
    contract: updateList,
    describe: describeUpdateList,
    expected: {
      answer: { ...LIST, name: "Next" },
      body: { closed: false, idBoard: BOARD_ID, name: "Next", pos: "top" },
      line: 'Change the Trello list "To do" (5abbe4b7ddc1b351ef961415) of the board "Roadmap", as account work, for everyone on the board: bring it back, rename it to "Next", move it with its cards to the board "Roadmap" (dQHqCohZ), whose members then see its cards, put it first',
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
      closed: false,
      id: LIST_ID,
      name: "Next",
      name_now: "To do",
      pos: "top",
      to_board_id: "dQHqCohZ",
      to_board_name: "Roadmap",
      to_public_board: false,
      to_workspace_board: false,
    },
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
      line: 'Copy the Trello card "Quarterly report" (AbCd1234) on the board "Roadmap" into the list "To do" of the same board, whose members then see the copy, as "Next report", first, with its checklists, labels, as account work',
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

      line: 'Delete the Trello card "Quarterly report" (AbCd1234) on the board "Roadmap" for good, as account work, with its comments, checklists and attachments, for everyone on the board',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "DELETE /1/cards/AbCd1234",
      ],
    },
    input: card,
  }),
  change({
    answers: ok({
      id: CHECKLIST.id,
      idBoard: BOARD_ID,
      idCard: CARD.id,
      name: "Before Friday",
      pos: 16_384,
    }),
    contract: createChecklist,
    describe: describeCreateChecklist,
    expected: {
      answer: { checkItems: [], id: CHECKLIST.id, name: "Before Friday" },
      body: { name: "Before Friday" },
      line: 'Add the checklist "Before Friday" to the Trello card "Quarterly report" (AbCd1234) on the board "Roadmap", as account work',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "POST /1/cards/AbCd1234/checklists",
      ],
    },
    input: { ...card, name: "Before Friday" },
  }),
  change({
    answers: NOTHING,
    contract: deleteChecklist,
    describe: describeDeleteChecklist,
    expected: {
      answer: { id: CHECKLIST.id },

      line: 'Delete the checklist "Before Friday" (5dc9b507756e182c76007621) of the Trello card "Quarterly report" (AbCd1234) on the board "Roadmap" for good, as account work, with its items, for everyone on the board',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "GET /1/cards/AbCd1234/checklists?checkItems=none&fields=name",
        "DELETE /1/checklists/5dc9b507756e182c76007621",
      ],
    },
    input: { ...card, id: CHECKLIST.id, name_now: "Before Friday" },
  }),
  change({
    answers: ok({ ...CHECK_ITEM_ANSWER, state: "complete" }),
    contract: createCheckItem,
    describe: describeCreateCheckItem,
    expected: {
      answer: { ...CHECK_ITEM, state: "complete" },
      body: { checked: true, name: "Ask Bentley", pos: "bottom" },
      line: 'Add the ticked item "Ask Bentley" to the checklist "Before Friday" (5dc9b507756e182c76007621) of the Trello card "Quarterly report" (AbCd1234) on the board "Roadmap", last, as account work',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "GET /1/cards/AbCd1234/checklists?checkItems=none&fields=name",
        "POST /1/checklists/5dc9b507756e182c76007621/checkItems",
      ],
    },
    input: {
      ...card,
      checked: true,
      checklist_id: CHECKLIST.id,
      checklist_name: "Before Friday",
      name: "Ask Bentley",
      pos: "bottom",
    },
  }),
  change({
    answers: ok({ ...CHECK_ITEM_ANSWER, state: "complete" }),
    contract: updateCheckItem,
    describe: describeUpdateCheckItem,
    expected: {
      answer: { ...CHECK_ITEM, state: "complete" },
      body: { state: "complete" },
      line: 'Change the checklist item "Ask Bentley" (5dc9b509f02f4314edc4303a) of the Trello card "Quarterly report" (AbCd1234) on the board "Roadmap", as account work: tick it',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "GET /1/cards/AbCd1234/checkItem/5dc9b509f02f4314edc4303a?fields=name",
        "PUT /1/cards/AbCd1234/checkItem/5dc9b509f02f4314edc4303a",
      ],
    },
    input: { ...item, checked: true },
  }),
  change({
    answers: NOTHING,
    contract: deleteCheckItem,
    describe: describeDeleteCheckItem,
    expected: {
      answer: { id: CHECK_ITEM.id },

      line: 'Delete the checklist item "Ask Bentley" (5dc9b509f02f4314edc4303a) of the Trello card "Quarterly report" (AbCd1234) on the board "Roadmap" for good, as account work, for everyone on the board',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "GET /1/cards/AbCd1234/checkItem/5dc9b509f02f4314edc4303a?fields=name",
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
      answer: { date: COMMENT.date, id: COMMENT.id, text: "Ship it" },
      body: { text: "Ship it" },
      line: 'Change the comment by "Bentley Cook", "Can never go wrong with bowie", on the Trello card "Quarterly report" (AbCd1234) on the board "Roadmap", as account work, to say "Ship it", for everyone on the board',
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

      line: 'Delete the comment by "Bentley Cook", "Can never go wrong with bowie", on the Trello card "Quarterly report" (AbCd1234) on the board "Roadmap" for good, as account work, for everyone on the board',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "GET /1/cards/AbCd1234/actions?fields=data%2Cdate&filter=commentCard&memberCreator_fields=fullName%2Cusername&page=0",
        "DELETE /1/actions/5e669f1f8b9d5e2a4c4d1f10",
      ],
    },
    input: comment,
  }),
  change({
    answers: ok({ ...LABEL, idBoard: BOARD_ID, limits: {} }),
    contract: createLabel,
    describe: describeCreateLabel,
    expected: {
      answer: LABEL,
      body: { color: "yellow", idBoard: BOARD_ID, name: "Overdue" },
      line: 'Make the yellow label "Overdue" on the Trello board "Roadmap" (dQHqCohZ), as account work',
      paths: [
        "GET /1/boards/dQHqCohZ?fields=idOrganization%2Cname",
        "POST /1/labels",
      ],
    },
    input: { ...board, color: "yellow", name: "Overdue" },
  }),
  change({
    answers: ok({ ...LABEL, color: null, idBoard: BOARD_ID, name: "Late" }),
    contract: updateLabel,
    describe: describeUpdateLabel,
    expected: {
      answer: { ...LABEL, color: null, name: "Late" },
      body: { color: null, name: "Late" },
      line: 'Change the yellow label "Overdue" (5abbe4b7ddc1b351ef961431) of the Trello board "Roadmap", as account work, on every card that has it: rename it to "Late", take its color away',
      paths: [
        "GET /1/labels/5abbe4b7ddc1b351ef961431?fields=color%2Cname%2CidBoard",
        "GET /1/boards/5abbe4b7ddc1b351ef961414?fields=idOrganization%2Cname",
        "PUT /1/labels/5abbe4b7ddc1b351ef961431",
      ],
    },
    input: { ...label, color: null, name: "Late" },
  }),
  change({
    answers: NOTHING,
    contract: deleteLabel,
    describe: describeDeleteLabel,
    expected: {
      answer: { id: LABEL.id },

      line: 'Delete the yellow label "Overdue" (5abbe4b7ddc1b351ef961431) of the Trello board "Roadmap" for good, as account work, and take it off every card',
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
      line: 'Attach the link https://admin.typeform.com/form/RzExEM/share#/link, called "Deprecation Extension Notice", to the Trello card "Quarterly report" (AbCd1234) on the board "Roadmap", as account work',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "POST /1/cards/AbCd1234/attachments",
      ],
    },
    input: { ...card, name: ATTACHMENT.name, url: ATTACHMENT.url },
  }),
  change({
    answers: NOTHING,
    contract: deleteAttachment,
    describe: describeDeleteAttachment,
    expected: {
      answer: { id: ATTACHMENT.id },

      line: 'Remove the attachment "Deprecation Extension Notice" (5bc79d4206526d2279c1e6ea) from the Trello card "Quarterly report" (AbCd1234) on the board "Roadmap" for good, as account work, for everyone on the board',
      paths: [
        "GET /1/cards/AbCd1234?board=true&board_fields=name&fields=idBoard%2Cname",
        "GET /1/cards/AbCd1234/attachments/5bc79d4206526d2279c1e6ea?fields=name",
        "DELETE /1/cards/AbCd1234/attachments/5bc79d4206526d2279c1e6ea",
      ],
    },
    input: { ...card, id: ATTACHMENT.id, name_now: ATTACHMENT.name },
  }),
];
