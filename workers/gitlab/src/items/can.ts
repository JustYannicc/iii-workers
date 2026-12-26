// What the account can do with an item now. What it may never do is not there; what cannot be done just
// now, or not from a page, is there with why. What somebody else may have changed since is not offered as
// a whole list to send back: assignees and reviewers wait for a way to change one of them.
import { given } from "connect/service";

import type { Item } from "../contracts/items-format.ts";
import type { Action } from "../contracts/items-read.ts";
import { isDraft } from "../follows.ts";
import { nodesOf } from "../linked.ts";
import { need, onIssue, onMr, watching } from "./actions.ts";
import { turnedTitle } from "./free.ts";
import type { Free } from "./free.ts";
import { ownId } from "./graph.ts";
import type { IssueDetail, MrDetail } from "./item-query.ts";
import { mergeActions } from "./merging.ts";
import type { Merging } from "./merging.ts";
import type { Place } from "./place.ts";
import type { Who } from "./problems.ts";
import { linksOf, LOCKED } from "./talk.ts";
import type { Room } from "./talk.ts";

const writesIn = (
  mayWrite: boolean | null | undefined,
  isLocked: boolean | null | undefined
): Room["writes"] => {
  if (mayWrite !== false) {
    return "yes";
  }
  return isLocked === true ? "locked" : "no";
};

const TITLE = "Title";
const LABELS = [
  need("add_labels", "Add labels", { of: "labels" }),
  need("remove_labels", "Remove labels", { of: "labels", removes: true }),
];

const inputOf = ({ account }: Who, { key, scope }: Item, title: string) => ({
  account,
  iid: Number(key),
  project: scope,
  title_now: title,
});

/** What the conversation is shown with. Without its place nothing is offered. */
export const roomOf = (
  who: Who,
  item: Item,
  detail: IssueDetail | MrDetail,
  place: Place | undefined,
  isFree: boolean,
  isTextRead: boolean
): Room => {
  const { userPermissions } = detail;
  const mayChange =
    userPermissions !== undefined &&
    userPermissions !== null &&
    "updateMergeRequest" in userPermissions &&
    userPermissions.updateMergeRequest === true;
  return {
    input: inputOf(who, item, detail.title),
    isAuto: item.merge?.auto !== undefined,
    isFree,
    isTextRead,
    item,
    links: linksOf(item, place?.default_branch),
    mayResolve: mayChange || item.author?.id === who.me,
    writes:
      place === undefined || place.isArchived
        ? "no"
        : writesIn(userPermissions?.createNote, detail.discussionLocked),
  };
};

const commentOn = (
  { input, writes }: Room,
  on: typeof onIssue | typeof onMr,
  isFree: boolean
) =>
  writes === "no"
    ? []
    : [
        on("comment", isFree, input, {
          blocked: writes === "locked" ? LOCKED : undefined,
          needs: [need("body", "Comment", { required: true })],
        }),
      ];

const watchOf = (item: Item) =>
  watching(item.kind, {
    account: item.account,
    iid: Number(item.key),
    project: item.scope,
  });

/** Approving, and taking it back. GitLab takes an approval only of the commit it is given. */
const approving = (
  who: Who,
  mr: MrDetail,
  { input, isAuto }: Room,
  { plain }: Free
): Action[] => {
  const head = mr.diffHeadSha ?? undefined;
  const isMine = nodesOf(mr.approvedBy).some((one) => one?.username === who.me);
  if (isMine) {
    return [onMr("unapprove", plain, { ...input, revoke: true })];
  }
  return mr.userPermissions?.canApprove === true && head !== undefined
    ? [onMr("approve", plain, { ...input, sha: head }, { asks: isAuto })]
    : [];
};

/** Its text: two entries where only a part of it would run without asking. */
const editing = (
  mr: MrDetail,
  { input, isTextRead }: Room,
  { plain, title }: Free
) => {
  const name = need("title", TITLE, { value: mr.title });
  const text = need("description", "Description", {
    value: mr.description ?? "",
  });
  if (!isTextRead) {
    return [onMr("edit", title, input, { needs: [name] })];
  }
  return plain === title
    ? [onMr("edit", plain, input, { needs: [name, text] })]
    : [
        onMr("edit", title, input, { needs: [name] }),
        onMr("edit", plain, input, { needs: [text] }),
      ];
};

/** Changes of the merge request itself. */
const changing = (
  mr: MrDetail,
  room: Room,
  free: Free,
  isOpen: boolean
): Action[] => {
  const { input, isAuto } = room;
  const rest = [
    ...editing(mr, room, free),
    onMr("labels", free.plain, input, { needs: LABELS }),
  ];
  if (!isOpen) {
    return mr.state === "closed"
      ? [onMr("reopen", free.reopen, { ...input, state: "reopen" }), ...rest]
      : rest;
  }
  const isNowDraft = isDraft(mr.title);
  const title = turnedTitle(mr.title);
  return [
    ...(title === undefined
      ? []
      : [
          onMr(
            isNowDraft ? "ready" : "draft",
            free.title,
            { ...input, title },
            { asks: isAuto && isNowDraft }
          ),
        ]),
    ...rest,
    onMr("close", false, { ...input, state: "close" }),
  ];
};

/** The failed jobs once more: nothing says beforehand whether one of them deploys. */
const rerunning = (mr: MrDetail, { input }: Room): Action[] => {
  const { id, jobs, ref } = mr.named ?? {};
  const failed = nodesOf(jobs).some(({ status }) => status === "FAILED");
  const { account, project } = input;
  return failed &&
    id !== undefined &&
    ref !== undefined &&
    ref !== null &&
    account !== undefined &&
    project !== undefined &&
    mr.userPermissions?.pushToSourceBranch === true
    ? [
        onMr(
          "rerun",
          false,
          { account, pipeline_id: Number(ownId(id)), project, ref },
          { asks: true }
        ),
      ]
    : [];
};

/** `merging` is missing where it could not be read, or this account may not merge it. */
export const canMr = (
  who: Who,
  mr: MrDetail,
  room: Room,
  free: Free,
  place: Place | undefined,
  merging: Merging | undefined
): Action[] => {
  const { item } = room;
  if (place === undefined || place.isArchived) {
    return [];
  }
  const { category } = item.state;
  const isOpen = category === "open" || category === "draft";
  return [
    ...commentOn(room, onMr, free.comment),
    ...(isOpen ? approving(who, mr, room, free) : []),
    ...(isOpen && merging !== undefined
      ? mergeActions(item, mr, place, merging)
      : []),
    ...(mr.userPermissions?.updateMergeRequest === true
      ? changing(mr, room, free, isOpen)
      : []),
    ...(isOpen ? rerunning(mr, room) : []),
    ...(isOpen ? [watchOf(item)] : []),
  ];
};

export const canIssue = (
  issue: IssueDetail,
  room: Room,
  place: Place | undefined
): Action[] => {
  if (place === undefined || place.isArchived) {
    return [];
  }
  const { input, isFree, isTextRead, item } = room;
  const isOpen = issue.state !== "closed";
  const change = [
    onIssue("edit", isFree, input, {
      needs: [
        need("title", TITLE, { value: issue.title }),
        ...(isTextRead
          ? [
              need("description", "Description", {
                value: issue.description ?? "",
              }),
            ]
          : []),
      ],
    }),
    onIssue("labels", isFree, input, { needs: LABELS }),
    onIssue("milestone", isFree, input, {
      needs: [
        need("milestone", "Milestone", {
          of: "milestone",
          required: true,
          ...given({ value: issue.milestone?.title }),
        }),
      ],
    }),
    isOpen
      ? onIssue("close", isFree, input, {
          needs: [need("comment", "Comment")],
        })
      : onIssue("reopen", isFree, { ...input, state: "reopen" }),
  ];
  return [
    ...commentOn(room, onIssue, isFree),
    ...(issue.userPermissions?.updateIssue === true ? change : []),
    ...(isOpen ? [watchOf(item)] : []),
  ];
};
