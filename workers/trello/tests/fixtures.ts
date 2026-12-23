// Trello's answers as its reference gives them, with a field the contracts do not keep:
// https://developer.atlassian.com/cloud/trello/swagger.v3.json for its schemas and examples, and
// https://developer.atlassian.com/cloud/trello/guides/rest-api/object-definitions/ for a board's
// memberships. And the worker on stand-ins for connect and approval-gate.
import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import type { Schema } from "effect";
import { serve } from "iii-effect";
import { GateStandIn } from "person-approval/testing";

import { attachmentsLive } from "../src/attachments.ts";
import { boardChangesLive } from "../src/board-changes.ts";
import { boardMembersLive } from "../src/board-members.ts";
import { boardSharingLive } from "../src/board-sharing.ts";
import { cardChangesLive } from "../src/card-changes.ts";
import { createCardLive, updateCardLive } from "../src/cards.ts";
import { checkItemsLive } from "../src/check-items.ts";
import { checklistsLive } from "../src/checklists.ts";
import { commentsLive } from "../src/comments.ts";
import { findingLive } from "../src/find.ts";
import { labelsLive } from "../src/labels.ts";
import { listChangesLive } from "../src/list-changes.ts";
import { service } from "../src/service.ts";

/** A body as Trello answers one. */
export type Json = typeof Schema.Json.Type;

export const BOARD_ID = "5abbe4b7ddc1b351ef961414";
export const LIST_ID = "5abbe4b7ddc1b351ef961415";

export const CARD = {
  badges: { comments: 2 },
  closed: false,
  dateLastActivity: "2026-12-01T09:00:00.000Z",
  desc: "Check the **numbers**",
  due: null,
  dueComplete: false,
  id: "5abbe4b7ddc1b351ef961420",
  idBoard: BOARD_ID,
  idLabels: ["5abbe4b7ddc1b351ef961430"],
  idList: LIST_ID,
  idMembers: [],
  labels: [
    {
      color: "green",
      id: "5abbe4b7ddc1b351ef961430",
      idBoard: BOARD_ID,
      name: "",
    },
  ],
  name: "Quarterly report",
  pos: 16_384,
  url: "https://trello.com/c/AbCd1234/1-quarterly-report",
};

const { badges: _badges, ...CARD_REST } = CARD;
/** The card as the worker hands it on. */
export const CARD_KEPT = {
  ...CARD_REST,
  labels: [{ color: "green", id: "5abbe4b7ddc1b351ef961430", name: "" }],
};

export const BOARD = {
  closed: false,
  dateLastActivity: "2026-12-01T09:00:00.000Z",
  desc: "Track changes to Trello's Platform on this board.",
  id: BOARD_ID,
  idOrganization: "5abbe4b7ddc1b351ef961419",
  name: "Roadmap",
  prefs: { permissionLevel: "private" },
  url: "https://trello.com/b/dQHqCohZ/roadmap",
};
/** A board as Trello answers a change to one, without when it was last used. */
export const CHANGED_BOARD = {
  closed: false,
  desc: BOARD.desc,
  id: BOARD_ID,
  idOrganization: BOARD.idOrganization,
  name: "Roadmap",
  prefs: BOARD.prefs,
  url: BOARD.url,
};
export const LIST = {
  closed: false,
  id: LIST_ID,
  idBoard: BOARD_ID,
  name: "To do",
  pos: 16_384,
};
export const CHECK_ITEM = {
  due: null,
  id: "5dc9b509f02f4314edc4303a",
  idMember: null,
  name: "Ask Bentley",
  state: "incomplete",
};
/** The same as Trello answers it, with what the contract leaves out. */
export const CHECK_ITEM_ANSWER = {
  ...CHECK_ITEM,
  idChecklist: "5dc9b507756e182c76007621",
  nameData: null,
  pos: 1673,
};
export const CHECKLIST = {
  checkItems: [CHECK_ITEM],
  id: "5dc9b507756e182c76007621",
  name: "Before Friday",
};
export const LABEL = {
  color: "yellow",
  id: "5abbe4b7ddc1b351ef961431",
  name: "Overdue",
};
export const ATTACHMENT = {
  date: "2018-10-17T19:10:14.808Z",
  id: "5bc79d4206526d2279c1e6ea",
  isUpload: false,
  name: "Deprecation Extension Notice",
  url: "https://admin.typeform.com/form/RzExEM/share#/link",
};
export const ATTACHMENT_ANSWER = {
  ...ATTACHMENT,
  bytes: null,
  edgeColor: null,
  idMember: "5bc79d4206526d2279c1e6eb",
  mimeType: "",
  pos: 1638,
  previews: [],
};
export const WHO = {
  fullName: "Bentley Cook",
  id: "53baf533e697a982248cd73f",
  username: "bentleycook",
};
/** A comment: an action of type commentCard. */
export const COMMENT = {
  data: {
    board: { id: BOARD_ID, name: "Roadmap", shortLink: "3CsPkqOF" },
    card: { id: CARD.id, idShort: 7, name: CARD.name, shortLink: "3CsPkqOF" },
    text: "Can never go wrong with bowie",
  },
  date: "2020-03-09T19:41:51.396Z",
  id: "5e669f1f8b9d5e2a4c4d1f10",
  idMemberCreator: WHO.id,
  memberCreator: { ...WHO, avatarHash: null, initials: "BC" },
  type: "commentCard",
};
export const WORKSPACE = {
  displayName: "Organization Name",
  id: BOARD.idOrganization,
  url: "https://trello.com/w/organizationname",
};

/** What each path of Trello's holds, by the last thing the path names. */
const things = new Map<string, Json>([
  ["/1/boards/", { ...BOARD, enterpriseOwned: false }],
  ["/1/cards/", { ...CARD, board: { id: BOARD_ID, name: "Roadmap" } }],
  ["/1/checklists/", CHECKLIST],
  ["/1/labels/", { ...LABEL, idBoard: BOARD_ID }],
  ["/1/lists/", LIST],
  ["/1/members/", WHO],
  [
    "/1/organizations/",
    {
      displayName: WORKSPACE.displayName,
      id: WORKSPACE.id,
      idEnterprise: null,
    },
  ],
]);

/** What is on a card or a board, by how its path ends. */
const below: readonly (readonly [string, Json])[] = [
  ["/actions", [COMMENT]],
  ["/checklists", [CHECKLIST]],
  ["/members", []],
  [
    "/memberships",
    [{ id: "m1", member: WHO, memberType: "admin", unconfirmed: false }],
  ],
];

/** What Trello has at a path that a change reads before it acts. */
export const there = ({ path }: Sent): Json => {
  const held = below.find(([end]) => path.endsWith(end));
  if (held !== undefined) {
    return held[1];
  }
  if (path.includes("/newBillableGuests/")) {
    return [];
  }
  if (path.includes("/checkItem/")) {
    return CHECK_ITEM_ANSWER;
  }
  if (path.includes("/attachments/")) {
    return ATTACHMENT_ANSWER;
  }
  return things.get(path.slice(0, path.lastIndexOf("/") + 1)) ?? null;
};

/** The same path, holding something called otherwise. */
export const otherwise = (_sent: Sent): Json => ({
  ...LABEL,
  board: { id: BOARD_ID, name: "Roadmap" },
  displayName: "Something else",
  id: "5abbe4b7ddc1b351ef961499",
  idBoard: BOARD_ID,
  idOrganization: null,
  name: "Something else",
});

/** approval-gate with receipts, standing in: only a person's allow of a call lets it run. */
export const gate = new GateStandIn();

/** The call as the agent harness makes it for a session, once the gate released it. */
export const fromSession = { metadata: { __harness_session: "s_1" } };
export const SESSION = "s_1";

export const ok = (body: Json): Answer => ({ body, status: 200 });
/** What Trello answers a deletion with. */
export const NOTHING = ok({ _value: null, limits: {} });

export const functions = serve(
  createCardLive,
  updateCardLive,
  ...boardChangesLive,
  ...boardMembersLive,
  ...boardSharingLive,
  ...listChangesLive,
  ...cardChangesLive,
  ...checklistsLive,
  ...checkItemsLive,
  ...commentsLive,
  ...labelsLive,
  ...attachmentsLive,
  ...findingLive,
  gate.consume
);

const { auth } = service.service;
/** What an account from before the newer rights was granted, and what a sign-in from today is. */
export const FIRST_SCOPES = auth.type === "oauth2" ? auth.scopes : [];
const GRANTED =
  auth.type === "oauth2" ? [...auth.scopes, ...(auth.more_scopes ?? [])] : [];

/** The worker with Trello answering as `answer` says; the account is Bentley's there. */
export const standIn = (
  answer: Answer | ((sent: Sent) => Answer),
  scopes: readonly string[] = GRANTED
) =>
  withConnect(functions, answer, {
    account: {
      identity: { id: WHO.id, name: WHO.username },
      scopes: [...scopes],
    },
    caller: { worker: "harness" },
    service: service.service,
  });
