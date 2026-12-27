/* oxlint-disable no-redeclare -- a schema and its type share a name. */
import { fromAdf } from "atlassian";
import { given } from "connect/service";
import { Effect, Option, Schema } from "effect";
import { invalid } from "item-pages";
import type { Action } from "item-pages/format";

import { isRestricted } from "../comment-visibility.ts";
import type { Talk } from "../contracts/items-read.ts";
import { UtcTime, ifReadable } from "../jira-time.ts";
import { readersNow } from "../names/issues.ts";
import { service } from "../service.ts";
import { below } from "../site.ts";
import { Visibility } from "../visibility.ts";
import { at } from "./accounts.ts";
import type { Source } from "./accounts.ts";
import { act, need } from "./actions.ts";
import type { Input } from "./actions.ts";
import { plainOf } from "./plain.ts";
import type { Plain } from "./plain.ts";
// An issue's comments for a page, the newest part first. Jira counts them from either end, and only from
// the oldest one on does a place stay the same while others are written.
import type { Readers } from "./readers.ts";
import { isForCustomer, whyUnsaid } from "./readers.ts";
import { personOf, RawPerson } from "./rows.ts";

/** Comments of one part. */
const PART = 40;

const Comment = Schema.Struct({
  author: ifReadable(Schema.NullOr(RawPerson)),
  body: Schema.optionalKey(Schema.Json),
  created: UtcTime,
  id: Schema.String,
  jsdPublic: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  visibility: Visibility,
});
type Comment = typeof Comment.Type;
const commentIn = Schema.decodeUnknownOption(Comment);

export interface Said {
  /** The oldest first. */
  readonly comments: readonly Comment[];
  /** How many older ones there are. */
  readonly older: number;
  /** Some could not be read. */
  readonly isPartial: boolean;
}

const COUNT = /^[1-9]\d{0,8}$/u;
/** How many comments lie before a part, as `earlier` said it. */
export const countIn = (before: string) =>
  COUNT.test(before)
    ? Number(before)
    : invalid("before is the earlier of an answer of jira::items::read.");

/** The newest part, or the one before the comment that `before` older ones lead up to. */
export const talkOf = (
  who: Source,
  issue: string,
  before: number | undefined
) =>
  Effect.gen(function* readTalk() {
    const site = yield* at(who);
    const start = Math.max(0, (before ?? 0) - PART);
    const query =
      before === undefined
        ? { maxResults: PART, orderBy: "-created" }
        : { maxResults: before - start, orderBy: "created", startAt: start };
    const { comments, total = null } = yield* site
      .send({ method: "GET", ...below(site.issue(issue), "/comment"), query })
      .pipe(
        service.as(
          Schema.Struct({
            comments: Schema.Array(Schema.Json),
            total: Schema.optionalKey(Schema.NullOr(Schema.Int)),
          })
        )
      );
    const read = comments.flatMap((raw) =>
      Option.match(commentIn(raw), { onNone: () => [], onSome: (one) => [one] })
    );
    return {
      comments: before === undefined ? read.toReversed() : read,
      // Without a count a full part may have others before it.
      isPartial:
        read.length < comments.length ||
        (before === undefined && total === null && comments.length >= PART),
      older:
        before === undefined
          ? Math.max(0, (total ?? 0) - comments.length)
          : start,
    } satisfies Said;
  });

/** What the account may do with comments, and what its functions are given. */
export interface Room {
  readonly deletes: { readonly all: boolean; readonly own: boolean };
  readonly edits: { readonly all: boolean; readonly own: boolean };
  readonly me: string;
  readonly readers: Readers;
  /** What every function of the issue is given. */
  readonly thing: Input;
  readonly title: string;
}

/** Why a comment can't be changed here, whoever approves it. */
const whyNot = (
  plain: Plain,
  unnamed: string | undefined,
  readers: string | undefined,
  known: Readers
) => {
  if ("why" in plain) {
    return plain.why;
  }
  return (
    unnamed ??
    (readers === undefined ? whyUnsaid(known, "Change it in Jira.") : undefined)
  );
};

const canOf = (comment: Comment, room: Room): readonly Action[] => {
  const { author, body, id } = comment;
  const isOwn = author?.accountId === room.me;
  const text = fromAdf(body);
  const by = author?.displayName ?? undefined;
  const input = { ...room.thing, id };
  // Its function names whose it is and what it says, and can't where Jira says neither.
  const unnamed =
    by === undefined || text === null
      ? "Jira does not say whose it is. Do it in Jira."
      : undefined;
  const names = { author: by ?? "", issue: room.title, text: text ?? "" };
  const readers = readersNow(comment, room.readers.isRequest);
  const plain = plainOf("text", body ?? null);
  const mayEdit = room.edits.all || (isOwn && room.edits.own);
  const mayDelete = room.deletes.all || (isOwn && room.deletes.own);
  return [
    ...(mayEdit
      ? [
          act(
            "edit_comment",
            {
              ...input,
              names: { ...names, ...given({ seenBy: readers }) },
            },
            {
              also: isForCustomer(readers) ? ["The customer reads it"] : [],
              needs: [
                need("text", "Comment", {
                  ...("text" in plain && { value: plain.text }),
                }),
              ],
              why: whyNot(plain, unnamed, readers, room.readers),
            }
          ),
        ]
      : []),
    ...(mayDelete
      ? [
          act(
            "delete_comment",
            { ...input, names },
            { asks: true, why: unnamed }
          ),
        ]
      : []),
  ];
};

export const adf = (document: Schema.Json | undefined) => ({
  markup: "adf" as const,
  value:
    document === undefined || document === null ? "" : JSON.stringify(document),
});

/** The comments as the page gets them. Without `room` nothing is offered on them. */
export const talkIn = (
  comments: readonly Comment[],
  room: Room | undefined
): readonly Talk[] =>
  comments.map((comment) => {
    const { author, body, created, id, jsdPublic } = comment;
    const can = room === undefined ? [] : canOf(comment, room);
    return {
      at: created,
      body: adf(body),
      ...(can.length > 0 && { can }),
      ...((jsdPublic === false || isRestricted(comment)) && {
        hidden: "internal",
      }),
      id,
      kind: "comment",
      ...(author && { who: personOf(author) }),
    };
  });
