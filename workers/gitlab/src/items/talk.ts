// The conversation in the format's words: comments, threads, and what GitLab itself wrote down.
import { given } from "connect/service";
import type { Action, Item, Kind } from "item-pages/format";

import type { Talk } from "../contracts/items-read.ts";
import { nodesOf } from "../linked.ts";
import { mayName } from "../texts.ts";
import { commandIn, need, onIssue, onMr } from "./actions.ts";
import type { Input } from "./actions.ts";
import { deletes, setsOff } from "./also.ts";
import type { Auto } from "./also.ts";
import type { FreeIssue } from "./free.ts";
import { ownId } from "./graph.ts";
import { personOf } from "./rows.ts";
import type { Discussion, Note } from "./talk-query.ts";

/** What of an item its threads need. */
export interface Room {
  /** What would run without asking here. */
  readonly free: FreeIssue;
  /** What every function about it takes. */
  readonly input: Input;
  /** Whether GitLab merges it by itself, which the last thread resolved can set off. */
  readonly auto: Auto;
  /** Its description was read: else a page would begin an edit with an empty one. */
  readonly isTextRead: boolean;
  readonly item: Item;
  readonly links: Links;
  /** May resolve where a thread itself does not say so. */
  readonly mayResolve: boolean;
  /** The account's own username there. */
  readonly me: string;
  /** As GitLab writes it: opened, closed, locked or merged. */
  readonly state: string;
  /** Why nobody can write there now; `no` when it is not offered at all. */
  readonly writes: "locked" | "no" | "yes";
}

/** What GitLab writes down of a review. */
const REVIEWS = new Map([
  ["approved this merge request", "approved"],
  ["requested changes", "changes_requested"],
]);
/** How much of a thread's first comment names it to the person who approves an answer. */
const BEGINNING = 200;
export const LOCKED = { why: "Its conversation is locked." };

/** Where the links in a text lead that name no host. */
interface Links {
  readonly base_url?: string;
  readonly uploads_url: string;
}
/** GitLab writes a file's link from the default branch, and an attached one from the project. */
export const linksOf = (
  { url }: Pick<Item, "url">,
  default_branch: string | undefined
): Links => {
  const uploads_url = url.split("/-/")[0] ?? url;
  return default_branch === undefined
    ? { uploads_url }
    : {
        base_url: `${uploads_url}/-/blob/${encodeURI(default_branch)}/`,
        uploads_url,
      };
};
export const markdown = (value: string, links: Links) => ({
  ...links,
  markup: "markdown" as const,
  value,
});

/** Their own comment changed, or taken back. All of it was read, and that is what the call replaces. */
const canAlter = (
  { author, body, id }: Note,
  { free, input, item, me, writes }: Room
): Action[] => {
  if (writes === "no" || author?.username !== me || body === "") {
    return [];
  }
  const on = item.kind === "issue" ? onIssue : onMr;
  const blocked = writes === "locked" ? LOCKED : undefined;
  const which = {
    ...input,
    comment_id: Number(ownId(id)),
    kind: item.kind === "issue" ? "issue" : "merge_request",
    was: body,
  };
  return [
    // One that names somebody is refused also with a word added.
    on("edit_comment", free.comment && !mayName(body), which, {
      blocked: blocked ?? commandIn(body),
      needs: [need("body", "Comment", { required: true, value: body })],
    }),
    on("delete_comment", false, which, {
      also: deletes(item.kind),
      asks: true,
      blocked,
    }),
  ];
};

const saidIn = (note: Note, room: Room) => {
  const { internal: isInternal } = note;
  const can = note.system ? [] : canAlter(note, room);
  return {
    ...(can.length > 0 && { can }),
    ...given({
      hidden: isInternal === true ? "internal" : undefined,
      who: note.author ? personOf(note.author) : undefined,
    }),
    at: note.createdAt,
    body: markdown(note.body, room.links),
    id: ownId(note.id),
  };
};

/** The first characters, and the whole of the last one where it is made of two halves. */
const beginningOf = (text: string) =>
  text.slice(
    0,
    /[\uD800-\uDBFF]/u.test(text.charAt(BEGINNING - 1))
      ? BEGINNING + 1
      : BEGINNING
  );

/** GitLab moves a thread along with a push while its line is there: one that stayed behind lost it. */
const onIn = ({ position }: Note, { branch }: Item): Talk["on"] => {
  if (position === undefined || position === null) {
    return;
  }
  const { filePath, newLine, newPath, oldLine, oldPath } = position;
  const head = position.diffRefs?.headSha ?? undefined;
  const path = newPath ?? filePath;
  const now = branch?.head_sha;
  const isLeft = head !== undefined && now !== undefined && head !== now;
  return {
    ...given({
      new_line: newLine ?? undefined,
      old_line: oldLine ?? undefined,
      old_path: oldPath === path ? undefined : (oldPath ?? undefined),
      outdated: isLeft ? true : undefined,
    }),
    head_sha: head ?? now ?? "",
    path,
  };
};

const canOn = (
  { id, resolvable, resolved, userPermissions }: Discussion,
  first: Note,
  { auto, free, input, mayResolve, writes }: Room
): Action[] => {
  const { author } = first;
  // An answer names the thread to whoever approves it: without its author it cannot.
  if (writes === "no" || author === undefined || author === null) {
    return [];
  }
  const thread = {
    ...input,
    discussion_id: ownId(id),
    thread_author: author.username,
    thread_starts_with: beginningOf(first.body),
  };
  const blocked = writes === "locked" ? LOCKED : undefined;
  const isTheirs = userPermissions?.resolveNote ?? mayResolve;
  return [
    onMr("reply", free.plain, thread, {
      blocked,
      needs: [need("body", "Answer", { required: true })],
    }),
    ...(resolvable === true && isTheirs
      ? [
          onMr(
            "resolve",
            free.plain,
            { ...thread, resolve: resolved !== true },
            resolved === true
              ? { blocked }
              : { also: setsOff(auto), asks: auto !== "not_set", blocked }
          ),
        ]
      : []),
  ];
};

const entryOf = (
  kind: Kind,
  discussion: Discussion,
  room: Room
): Talk | undefined => {
  const [first, ...rest] = nodesOf(discussion.notes);
  if (first === undefined) {
    return;
  }
  const { item } = room;
  const { body, can: ofComment = [], ...said } = saidIn(first, room);
  if (first.system) {
    const review = REVIEWS.get(first.body.trim());
    return review === undefined
      ? { ...said, kind: "event", name: first.body.split("\n")[0] ?? "" }
      : { ...said, kind: "review", name: review };
  }
  const on = onIn(first, item);
  const isThread =
    on !== undefined || discussion.resolvable === true || rest.length > 0;
  const can = [
    ...(kind === "issue" ? [] : canOn(discussion, first, room)),
    ...ofComment,
  ];
  const { count, nodes } = discussion.notes;
  const more = (count ?? 0) - (nodes?.length ?? 0);
  const entry = {
    ...said,
    body,
    ...(can.length > 0 && { can }),
    ...(more > 0 && { more }),
  };
  return isThread
    ? {
        ...entry,
        ...given({ on }),
        id: ownId(discussion.id),
        kind: "thread",
        replies: rest.map((note) => saidIn(note, room)),
        ...(discussion.resolvable === true && {
          resolved: discussion.resolved === true,
        }),
      }
    : { ...entry, kind: "comment" };
};

/** Whether a thread has more answers than were read, and GitLab does not say how many. */
export const isLongUnsaid = (discussions: readonly Discussion[]) =>
  discussions.some(
    ({ notes }) =>
      notes.pageInfo?.hasNextPage === true &&
      (notes.count === undefined || notes.count === null)
  );

export const talkIn = (
  kind: Kind,
  discussions: readonly Discussion[],
  room: Room
) =>
  discussions.flatMap((discussion) => {
    const entry = entryOf(kind, discussion, room);
    return entry === undefined ? [] : [entry];
  });
