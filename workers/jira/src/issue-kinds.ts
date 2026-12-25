// What happened to an issue that changed, as far as Jira says: created, moved to another status,
// commented on. The search gives an issue as it is now, so two more reads tell the rest: the status
// moves of all of a page's issues in one request, from Jira's own record of changes, and the newest
// comments of each issue that neither was created nor moved, one request each. Comments come with
// their words, which are read past and never kept.
//
// Nothing here may fail a look but Jira's limit: an issue it always fails on would hold up all the
// others. What cannot be told is `changed`.
import { given } from "connect/service";
import { Clock, Effect, Option, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import type { At, Changed } from "./changed-issues.ts";
import type { IssueChanged } from "./contracts/events.ts";
import { ifReadable, UtcTime } from "./jira-time.ts";
import { service } from "./service.ts";

const TOO_MANY = 429;
const STATUS = "status";
const DONE = "done";
// Status moves a request gives, and how many requests a page of issues may take.
const MOVES = 1000;
const MOVE_PAGES = 3;
// Enough to see whether somebody else is among those who commented since the last look.
const COMMENTS = 5;
/** Between two requests of one look: many of them in a row stay near 60 a minute. */
export const PAUSE = "900 millis";

type Told = Pick<IssueChanged, "by_account" | "comment_id" | "kind">;
/** What happened, and the move or comment that says so, for the next look to know. */
export interface Happened {
  readonly act: string | undefined;
  readonly told: Told;
}

/** What telling needs beside the issue. */
export interface Asking {
  /** The person's own Atlassian id. */
  readonly user: string;
  /** When the site was last read to its end: what an issue not seen since is measured by. */
  readonly since: string;
  /** This machine's time after which nothing more is asked, so the look ends in its time. */
  readonly until: number;
}

const Author = ifReadable(Schema.Struct({ accountId: Schema.String }));
const moveIn = Schema.decodeUnknownOption(
  Schema.Struct({
    author: Author,
    created: UtcTime,
    id: Schema.String,
    items: Schema.Array(
      Schema.Struct({
        field: ifReadable(Schema.String),
        fieldId: ifReadable(Schema.String),
        to: ifReadable(Schema.String),
      })
    ),
  })
);
const Moves = Schema.Struct({
  issueChangeLogs: Schema.Array(
    Schema.Struct({
      changeHistories: Schema.Array(Schema.Unknown),
      issueId: Schema.String,
    })
  ),
  nextPageToken: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const commentIn = Schema.decodeUnknownOption(
  Schema.Struct({
    author: Author,
    created: UtcTime,
    id: Schema.String.check(Schema.isPattern(/^[0-9]{1,20}$/u)),
  })
);
const Comments = Schema.Struct({ comments: Schema.Array(Schema.Unknown) });

/** Something somebody did to an issue: a status move or a comment. */
interface Act {
  readonly at: string;
  readonly by: string | undefined;
  readonly id: string;
  /** The status moved to. */
  readonly to?: string | undefined;
}

const API = "/ex/jira/{cloudId}/rest/api/3";

/** Whether Jira said it was asked too much, which holds for every request of the account. */
export const isLimit = (failure: {
  readonly _tag: string;
  readonly status?: number;
}) => failure._tag === "ServiceRefused" && failure.status === TOO_MANY;

/** An answer, or undefined where Jira would not give it; its limit alone ends the look. */
const orUnknown = <
  A,
  E extends { readonly _tag: string; readonly status?: number },
  R,
>(
  asked: Effect.Effect<A, E, R>
) =>
  asked.pipe(
    Effect.catchIf(
      (failure) => !isLimit(failure),
      (failure) =>
        Effect.gen(function* sayUnknown() {
          (yield* EvlogLogger).warn(
            `Jira did not say what happened to an issue (${failure._tag}); it goes out as changed`
          );
        })
    )
  );

/** A history entry as the status move it holds, or undefined for any other. */
const moveOf = (
  raw: (typeof Moves.Type.issueChangeLogs)[number]["changeHistories"][number]
) => {
  const entry = Option.getOrUndefined(moveIn(raw));
  const item = entry?.items.find(
    ({ field, fieldId }) => (fieldId ?? field) === STATUS
  );
  return entry === undefined || item === undefined
    ? undefined
    : ({
        at: entry.created,
        by: entry.author?.accountId,
        id: entry.id,
        to: item.to,
      } satisfies Act);
};

/** The newest status move of each issue, by issue id; undefined when Jira would not say. */
const movesOf = ({ account, cloudId }: At, ids: readonly string[]) =>
  Effect.gen(function* readMoves() {
    const newest = new Map<string, Act>();
    let token: string | undefined;
    for (let page = 0; page < MOVE_PAGES; page += 1) {
      yield* Effect.sleep(PAUSE);
      const { issueChangeLogs, nextPageToken } = yield* service
        .send({
          account,
          body: given({
            fieldIds: [STATUS],
            issueIdsOrKeys: ids,
            maxResults: MOVES,
            nextPageToken: token,
          }),
          method: "POST",
          params: { cloudId },
          path: `${API}/changelog/bulkfetch`,
        })
        .pipe(service.as(Moves));
      for (const { changeHistories, issueId } of issueChangeLogs) {
        for (const raw of changeHistories) {
          const move = moveOf(raw);
          // Jira documents the oldest first; the newest is found by its time all the same.
          if (
            move !== undefined &&
            move.at >= (newest.get(issueId)?.at ?? "")
          ) {
            newest.set(issueId, move);
          }
        }
      }
      token = nextPageToken ?? undefined;
      if (token === undefined) {
        break;
      }
    }
    return newest;
  }).pipe(orUnknown);

/** The newest comments of an issue the account may see, newest first. */
const commentsOf = ({ account, cloudId }: At, issue: string) =>
  Effect.sleep(PAUSE).pipe(
    Effect.andThen(
      service.send({
        account,
        method: "GET",
        params: { cloudId, issue },
        path: `${API}/issue/{issue}/comment`,
        query: { maxResults: COMMENTS, orderBy: "-created" },
      })
    ),
    service.as(Comments),
    Effect.map(({ comments }) =>
      comments
        .flatMap((raw): readonly Act[] => {
          const comment = Option.getOrUndefined(commentIn(raw));
          return comment === undefined
            ? []
            : [
                {
                  at: comment.created,
                  by: comment.author?.accountId,
                  id: comment.id,
                },
              ];
        })
        .toSorted((a, b) => (a.at < b.at ? 1 : -1))
    ),
    orUnknown
  );

const didIt = (did: boolean | undefined) =>
  did === undefined ? {} : { by_account: did };
const isUser = (person: string | undefined, user: string) =>
  person === undefined ? undefined : person === user;

/** Whether something was done since the issue was last seen, or the site last read, and not told. */
const isNew = (
  act: Act | undefined,
  what: "comment" | "move",
  { before }: Changed,
  since: string
): act is Act =>
  act !== undefined &&
  (before === undefined
    ? act.at >= since
    : act.at > before.at && before.told !== `${what}-${act.id}`);

const isCreated = ({ before, fields }: Changed, since: string) =>
  before === undefined && (fields.created ?? "") >= since;

/** Created or moved, from the search and the status moves; undefined when neither. */
const createdOrMoved = (
  issue: Changed,
  move: Act | undefined,
  { since, user }: Asking
): Happened | undefined => {
  const { creator, status } = issue.fields;
  const moved = isNew(move, "move", issue, since) ? move : undefined;
  const act = moved === undefined ? undefined : `move-${moved.id}`;
  // The search can be a move behind Jira's record: done only where both say the same status.
  if (
    moved !== undefined &&
    status?.statusCategory.key === DONE &&
    (moved.to ?? status.id) === status.id
  ) {
    return { act, told: { ...didIt(isUser(moved.by, user)), kind: "done" } };
  }
  if (isCreated(issue, since)) {
    const did = isUser(creator?.accountId, user);
    return { act, told: { ...didIt(did), kind: "created" } };
  }
  return moved === undefined
    ? undefined
    : {
        act,
        told: { ...didIt(isUser(moved.by, user)), kind: "status_changed" },
      };
};

const CHANGED: Happened = { act: undefined, told: { kind: "changed" } };

/** Commented on, or anything else. */
const commentedOrChanged = (at: At, issue: Changed, asking: Asking) =>
  Effect.gen(function* tellCommented() {
    if ((yield* Clock.currentTimeMillis) >= asking.until) {
      return CHANGED;
    }
    const comments = (yield* commentsOf(at, issue.id)) ?? [];
    const written = comments.filter((comment) =>
      isNew(comment, "comment", issue, asking.since)
    );
    const [newest] = written;
    if (newest === undefined) {
      return CHANGED;
    }
    // Somebody else's before the account's own, which would hide it from who filters on by_account.
    const others = written.find(
      (comment) => isUser(comment.by, asking.user) !== true
    );
    const shown = others ?? newest;
    return {
      act: `comment-${newest.id}`,
      told: {
        ...didIt(isUser(shown.by, asking.user)),
        comment_id: shown.id,
        kind: "commented",
      },
    } satisfies Happened;
  });

/** Each of the issues with what happened to it, in their order. */
export const happenedTo = (
  at: At,
  issues: readonly Changed[],
  asking: Asking
) =>
  Effect.gen(function* tellAll() {
    if (issues.length === 0) {
      return [];
    }
    const moves =
      (yield* Clock.currentTimeMillis) < asking.until
        ? yield* movesOf(
            at,
            issues.map(({ id }) => id)
          )
        : undefined;
    const happened: (Happened & { readonly issue: Changed })[] = [];
    for (const issue of issues) {
      const one =
        createdOrMoved(issue, moves?.get(issue.id), asking) ??
        (yield* commentedOrChanged(at, issue, asking));
      happened.push({ ...one, issue });
    }
    return happened;
  });
