// The watch of one issue: how it is read, and what about it is news.
import { SiteNotFound } from "atlassian";
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { quotaPerAccount, watching } from "iii-effect-adapters/watch";
import type { Seen } from "iii-effect-adapters/watch";
import { ownerOf } from "removed-accounts";

import { issueWatch } from "./contracts/watch.ts";
import type { IssueState, WatchedIssue } from "./contracts/watch.ts";
import { tell } from "./items/news.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { API, below, siteOf } from "./site.ts";

const NOT_THERE = 404;
// Jira counts each comment read towards an account's hourly limit.
const MOST_COMMENTS = 50;

type At = Effect.Success<ReturnType<typeof siteOf>>;

const Author = Schema.Struct({ accountId: Schema.String });
const WithId = Schema.Struct({ id: Schema.String });

/** An issue as far as a watch needs it: no summary, description, name or label. */
const RawIssue = Schema.Struct({
  fields: Schema.Struct({
    assignee: Schema.optionalKey(Schema.NullOr(Author)),
    duedate: Schema.optionalKey(Schema.NullOr(Schema.String)),
    priority: Schema.optionalKey(Schema.NullOr(WithId)),
    status: Schema.Struct({
      id: Schema.String,
      statusCategory: Schema.Struct({ key: Schema.String }),
    }),
    updated: Schema.String,
  }),
  id: Schema.String,
  key: Schema.optionalKey(Schema.String),
});

const FIELDS = Object.keys(RawIssue.fields.fields.fields).join(",");

/** The comments as far as a watch needs them: not their words. */
const RawComments = Schema.Struct({
  comments: Schema.Array(
    Schema.Struct({
      author: Schema.optionalKey(Schema.NullOr(Author)),
      id: Schema.String,
    })
  ),
});

// Each account's own Atlassian id, the same on every site: asked for once per watch, and never in an
// answer or an event.
const ownIds = new Map<string, string>();

const ownId = (at: At) =>
  Effect.gen(function* readOwnId() {
    const key = at.account ?? "";
    const known = ownIds.get(key);
    if (known !== undefined) {
      return known;
    }
    const { accountId } = yield* at
      .send({ method: "GET", path: `${API}/myself` })
      .pipe(service.as(Author));
    ownIds.set(key, accountId);
    return accountId;
  });

/** Whether comment `one` was written after `other`: Jira counts their ids up. */
const isNewer = (one: string | null, other: string | null) =>
  Number(one ?? 0) > Number(other ?? 0);

/**
 * The newest comment by somebody else. Jira moves `updated` with every comment, so they are read
 * only when it moved, and by the first look, which must know the old ones.
 */
const lastCommentOf = (
  at: At,
  { fields: { updated }, id }: typeof RawIssue.Type,
  before: Seen<IssueState> | undefined
) =>
  Effect.gen(function* readLastComment() {
    const last = before?.snapshot.last_comment_id ?? null;
    if (before?.version === updated) {
      return last;
    }
    const { comments } = yield* at
      .send({
        method: "GET",
        ...below(at.issue(id), "/comment"),
        query: { maxResults: MOST_COMMENTS, orderBy: "-created" },
      })
      .pipe(service.as(RawComments));
    if (comments.length === 0) {
      return last;
    }
    const own = yield* ownId(at);
    const newest =
      comments.find(({ author }) => author?.accountId !== own)?.id ?? null;
    // One that was deleted since does not make the one before it new.
    return isNewer(newest, last) ? newest : last;
  });

const seenOf = (
  at: At,
  issue: typeof RawIssue.Type,
  before: Seen<IssueState> | undefined
) =>
  Effect.gen(function* readSeen() {
    const { assignee, duedate, priority, status, updated } = issue.fields;
    const isDone = status.statusCategory.key === "done";
    if (before !== undefined && before.version !== updated) {
      // Pages hear of it too, and what they read before is old.
      yield* tell({
        ...given({ account: at.account }),
        by: "service",
        host: new URL(at.site.url).host,
        issues: [issue.key ?? issue.id],
      });
    }
    return {
      snapshot: {
        account: at.account ?? "",
        assigned_to_me:
          assignee !== undefined &&
          assignee !== null &&
          assignee.accountId === (yield* ownId(at)),
        due: duedate ?? null,
        issue_id: issue.id,
        last_comment_id: isDone
          ? (before?.snapshot.last_comment_id ?? null)
          : yield* lastCommentOf(at, issue, before),
        priority_id: priority?.id ?? null,
        site_id: at.site.id,
        state: isDone ? "done" : "open",
        status_id: status.id,
      },
      version: updated,
    } satisfies Seen<IssueState>;
  });

/** The issue now, by its id once that is known: its key changes when it moves to another project. */
export const lookAtIssue = (
  thing: WatchedIssue,
  before: Seen<IssueState> | undefined
) =>
  Effect.gen(function* lookAtOne() {
    // Kept as the watch's last error, which must not name the account's other sites.
    const at = yield* siteOf(thing).pipe(
      Effect.catchTag("SiteNotFound", ({ product }) =>
        Effect.fail(
          new SiteNotFound({
            available: [],
            product,
            reason: "The account does not reach the issue's site any more.",
          })
        )
      )
    );
    return yield* at
      .send({
        method: "GET",
        ...at.issue(before?.snapshot.issue_id ?? thing.key),
        query: { fields: FIELDS },
      })
      .pipe(
        service.as(RawIssue),
        Effect.matchEffect({
          onFailure: (error) =>
            before !== undefined &&
            error._tag === "ServiceRefused" &&
            error.status === NOT_THERE
              ? Effect.succeed<Seen<IssueState>>({
                  snapshot: { ...before.snapshot, state: "gone" },
                  version: "gone",
                })
              : Effect.fail(error),
          onSuccess: (issue) => seenOf(at, issue, before),
        })
      );
  });

/** The issue with its account named, so a new default account does not move the watch. */
const withAccount = (thing: WatchedIssue) =>
  service.find(thing.account).pipe(
    Effect.map((found) => {
      const { account } = found;
      // Somebody else may be signed in under this name by now.
      ownIds.delete(account);
      return { owner: ownerOf(found), thing: { ...thing, account } };
    })
  );

/**
 * The issue with its site named, so another default_site does not move the watch: by its cloud id,
 * or by its address for an account that cannot look one up by id (an API token).
 */
const pinned = (thing: WatchedIssue) =>
  Effect.gen(function* pinSite() {
    const { site } = yield* siteOf(thing);
    const byId = { ...thing, site: site.id };
    return yield* siteOf(byId).pipe(
      Effect.as(byId),
      Effect.catchTag("SiteNotFound", () =>
        Effect.succeed({ ...thing, site: new URL(site.url).host })
      )
    );
  });

/** What a person would act on. A label, a summary, a sprint or a rank is not. */
export const issueNews = (told: IssueState, now: IssueState) => [
  ...(told.status_id === now.status_id ? [] : ["status_changed"]),
  ...(now.assigned_to_me && !told.assigned_to_me ? ["assigned"] : []),
  ...(isNewer(now.last_comment_id, told.last_comment_id) ? ["commented"] : []),
  ...(told.due === now.due ? [] : ["rescheduled"]),
  ...(told.priority_id === now.priority_id ? [] : ["priority_changed"]),
];

export const issueWatching = watching({
  contract: issueWatch,
  done: ({ state }) => (state === "open" ? undefined : state),
  every: settings.get.pipe(
    Effect.map(({ watch_seconds }) => `${watch_seconds} seconds` as const)
  ),
  look: lookAtIssue,
  news: (told, now) => (now.state === "open" ? issueNews(told, now) : []),
  pin: pinned,
  // Comments alone lead nowhere: two agents can answer each other without end.
  progress: (kinds) => kinds.some((kind) => kind !== "commented"),
  quota: quotaPerAccount(),
  withAccount,
});
