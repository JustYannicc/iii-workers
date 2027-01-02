// What the account can do with an item now. What it may never do is not there; what cannot be done just
// now, or not from a page, is there with why.
import { given } from "connect/service";
import type { Who } from "item-pages";
import type { Action, Item, Need } from "item-pages/format";

import { isDraft, newTitle } from "../follows.ts";
import { nodesOf } from "../linked.ts";
import { commandIn, need, onIssue, onMr, watching } from "./actions.ts";
import {
  CLOSES,
  LABELS_ALSO,
  LEAVES_TRAIN,
  PEOPLE_ALSO,
  readies,
  readsIssue,
  rebaseStarts,
  REBASES,
  REOPENS,
  reruns,
  reviewSetsOff,
  setsOff,
} from "./also.ts";
import type { Auto } from "./also.ts";
import type { Free, FreeIssue } from "./free.ts";
import { ownId } from "./graph.ts";
import type { IssueDetail, MrDetail } from "./item-query.ts";
import { mergeActions } from "./merging.ts";
import type { Merging } from "./merging.ts";
import type { Place } from "./place.ts";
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

const LABELS = [
  need("add_labels", "Add labels", { of: "labels" }),
  need("remove_labels", "Remove labels", { of: "labels", removes: true }),
];
/** One by one, never the whole list: somebody else may be changing it too. */
const ASSIGNEES = [
  need("add_assignees", "Assign", { of: "people" }),
  need("remove_assignees", "Unassign", { of: "people", removes: true }),
];
const REVIEWERS = [
  need("add_reviewers", "Ask for a review", { of: "people" }),
  need("remove_reviewers", "No longer ask", { of: "people", removes: true }),
];
const milestoneIn = ({ milestone }: IssueDetail | MrDetail) => [
  need("milestone", "Milestone", {
    of: "milestone",
    required: true,
    ...given({ value: milestone?.title }),
  }),
];

const inputOf = ({ account }: Who, { key, scope }: Item, title: string) => ({
  account,
  iid: Number(key),
  project: scope,
  title_now: title,
});

/** Whether GitLab merges it by itself. One that does not say it counts as if it might. */
const autoOf = (item: Item, detail: IssueDetail | MrDetail): Auto => {
  const isSet =
    "autoMergeEnabled" in detail ? detail.autoMergeEnabled : undefined;
  if (item.kind === "issue" || isSet === false) {
    return "not_set";
  }
  return isSet === true ? "set" : "unknown";
};

/** What the conversation is shown with. Without its place nothing is offered. */
export const roomOf = (
  who: Who,
  item: Item,
  detail: IssueDetail | MrDetail,
  place: Place | undefined,
  free: FreeIssue,
  isTextRead: boolean
): Room => {
  const { userPermissions } = detail;
  const mayChange =
    userPermissions !== undefined &&
    userPermissions !== null &&
    "updateMergeRequest" in userPermissions &&
    userPermissions.updateMergeRequest === true;
  return {
    auto: autoOf(item, detail),
    free,
    input: inputOf(who, item, detail.title),
    isTextRead,
    item,
    links: linksOf(item, place?.default_branch),
    mayResolve: mayChange || item.author?.id === who.me,
    me: who.me,
    state: detail.state,
    writes:
      place === undefined || place.isArchived
        ? "no"
        : writesIn(userPermissions?.createNote, detail.discussionLocked),
  };
};

const lockedIn = ({ writes }: Room) =>
  writes === "locked" ? LOCKED : undefined;
const commentOn = (
  room: Room,
  on: typeof onIssue | typeof onMr,
  ...lines: readonly Need[]
) =>
  room.writes === "no"
    ? []
    : [
        on("comment", room.free.comment, room.input, {
          blocked: lockedIn(room),
          needs: [need("body", "Comment", { required: true }), ...lines],
        }),
      ];

/**
 * Its title and its text, each by itself: a new text goes only over the one that was read, which the call
 * says beside it and takes with nothing else.
 */
const editing = (
  on: typeof onIssue | typeof onMr,
  { description, title }: IssueDetail | MrDetail,
  { auto, free, input, isTextRead }: Room
) => [
  // GitLab looks again whether a set merge may go when its title or its text changes.
  on("edit", free.title, input, {
    also: setsOff(auto),
    asks: auto !== "not_set",
    needs: [need("title", "Title", { required: true, value: title })],
  }),
  ...(isTextRead
    ? [
        on(
          "edit",
          free.text,
          { ...input, was: description ?? "" },
          {
            also: setsOff(auto),
            asks: auto !== "not_set",
            blocked: commandIn(description ?? ""),
            needs: [
              need("description", "Description", { value: description ?? "" }),
            ],
          }
        ),
      ]
    : []),
];

const watchOf = (item: Item) =>
  watching(item.kind, {
    account: item.account,
    iid: Number(item.key),
    project: item.scope,
  });

/** The commit an approval is of, when the account may give one and has not. */
const approvable = (who: Who, mr: MrDetail) =>
  mr.userPermissions?.canApprove === true &&
  !nodesOf(mr.approvedBy).some((one) => one?.username === who.me)
    ? (mr.diffHeadSha ?? undefined)
    : undefined;

/** Approving, and taking it back. GitLab takes an approval only of the commit it is given. */
const approving = (who: Who, mr: MrDetail, room: Room): Action[] => {
  const { auto, free, input } = room;
  if (nodesOf(mr.approvedBy).some((one) => one?.username === who.me)) {
    return [onMr("unapprove", free.plain, { ...input, revoke: true })];
  }
  const sha = approvable(who, mr);
  return sha === undefined
    ? []
    : [
        onMr(
          "approve",
          free.plain,
          { ...input, sha },
          { also: setsOff(auto), asks: auto !== "not_set" }
        ),
      ];
};

/** Comments on lines and a text sent as one, with the approval or without it. */
const reviewing = (who: Who, mr: MrDetail, room: Room): Action[] => {
  const { auto, free, input, writes } = room;
  if (writes === "no") {
    return [];
  }
  const sha = approvable(who, mr);
  // Where its comments run without asking and the approval does not, that is left to its own button.
  const isApproval = sha !== undefined && (free.plain || !free.comment);
  const needs = [need("body", "Review")];
  return [
    onMr("review", free.comment, input, {
      also: isApproval ? reviewSetsOff(auto) : [],
      asks: auto !== "not_set" && isApproval,
      blocked: lockedIn(room),
      choices: [
        // Nothing more is sent for it than what is filled in.
        { id: "comment", input: {}, name: "Comment", needs },
        ...(isApproval
          ? [
              {
                id: "approve",
                input: { approve: true, sha },
                name: "Approve",
                needs,
              },
            ]
          : []),
      ],
      needs: [need("comments", "Comments on lines", { of: "line_comments" })],
    }),
  ];
};

const noRebase = (mr: MrDetail, { merge }: Item) => {
  if (mr.rebaseInProgress === true) {
    return { why: "GitLab is rebasing it already. Read it again in a moment." };
  }
  return merge?.state === "conflict"
    ? { name: "conflict", why: "Its conflicts have to be solved first." }
    : undefined;
};

/** Its commits put onto the target branch as that is now, while there is something new in it. */
const updating = (mr: MrDetail, free: Free, { auto, input, item }: Room) => {
  const sha = mr.diffHeadSha ?? undefined;
  if (
    mr.divergedFromTargetBranch !== true ||
    mr.userPermissions?.pushToSourceBranch !== true ||
    sha === undefined
  ) {
    return [];
  }
  return [
    onMr(
      "update_branch",
      free.rebase,
      { ...input, sha },
      {
        also: [
          ...REBASES,
          ...(free.rebase
            ? []
            : rebaseStarts(mr.sourceProject?.fullPath !== item.scope)),
        ],
        asks: auto !== "not_set",
        blocked: noRebase(mr, item),
      }
    ),
  ];
};

/** Taken back from merging by itself, by whoever may merge it or opened it. */
const stopping = (who: Who, mr: MrDetail, free: Free, room: Room) =>
  room.auto === "set" &&
  (mr.userPermissions?.canMerge === true || room.item.author?.id === who.me)
    ? [
        onMr("stop_auto_merge", free.stop, room.input, {
          also: free.stop ? [] : LEAVES_TRAIN,
        }),
      ]
    : [];

/** Changes of the merge request itself. */
const changing = (mr: MrDetail, room: Room, free: Free, isOpen: boolean) => {
  const { auto, input } = room;
  const rest = [
    ...editing(onMr, mr, room),
    onMr("labels", free.plain, input, {
      also: free.plain ? [] : LABELS_ALSO,
      needs: LABELS,
    }),
    onMr("assignees", free.plain, input, {
      also: free.plain ? [] : PEOPLE_ALSO,
      needs: ASSIGNEES,
    }),
    onMr("reviewers", free.plain, input, {
      also: free.plain ? [] : PEOPLE_ALSO,
      needs: REVIEWERS,
    }),
    onMr("milestone", free.plain, input, { needs: milestoneIn(mr) }),
  ];
  if (!isOpen) {
    return mr.state === "closed"
      ? [
          onMr(
            "reopen",
            free.reopen,
            { ...input, state: "reopen" },
            { also: free.reopen ? [] : REOPENS }
          ),
          ...rest,
        ]
      : rest;
  }
  const isNow = isDraft(mr.title);
  // One that says no more than that it is a draft has no title left without it.
  const isNameless =
    newTitle({ draft: !isNow, title_now: mr.title })?.trim() === "";
  return [
    ...(isNameless
      ? []
      : [
          onMr(
            isNow ? "ready" : "draft",
            free.draft,
            { ...input, draft: !isNow },
            isNow
              ? {
                  also: free.draft ? [] : readies(auto),
                  asks: auto !== "not_set",
                }
              : {}
          ),
        ]),
    ...rest,
    onMr("close", false, { ...input, state: "close" }, { also: CLOSES }),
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
          { also: reruns(ref), asks: true }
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
    ...commentOn(room, onMr, need("on", "Line", { of: "line" })),
    ...(isOpen ? reviewing(who, mr, room) : []),
    ...(isOpen ? approving(who, mr, room) : []),
    ...(isOpen ? stopping(who, mr, free, room) : []),
    ...(isOpen ? updating(mr, free, room) : []),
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
  const { free, input, item } = room;
  const isOpen = issue.state !== "closed";
  const change = [
    ...editing(onIssue, issue, room),
    onIssue("labels", free.plain, input, {
      also: free.plain ? [] : LABELS_ALSO,
      needs: LABELS,
    }),
    onIssue("assignees", free.plain, input, {
      also: free.plain
        ? []
        : [...readsIssue(issue.confidential), ...PEOPLE_ALSO],
      needs: ASSIGNEES,
    }),
    onIssue("milestone", free.plain, input, { needs: milestoneIn(issue) }),
    isOpen
      ? onIssue("close", free.plain, input, {
          needs: [need("comment", "Comment")],
        })
      : onIssue("reopen", free.plain, { ...input, state: "reopen" }),
  ];
  return [
    ...commentOn(room, onIssue),
    ...(issue.userPermissions?.updateIssue === true ? change : []),
    ...(isOpen ? [watchOf(item)] : []),
  ];
};
