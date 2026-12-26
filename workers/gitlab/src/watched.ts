// What the watches of a merge request, an issue and a pipeline share: which account, how often,
// where the thing is, what became of one that is not found any more, and the newest comment by
// somebody else.
import { given, ServiceRefused } from "connect/service";
import { Effect, Schema } from "effect";
import { quotaPerAccount } from "iii-effect-adapters/watch";
import type { Seen } from "iii-effect-adapters/watch";
import { ownerOf } from "removed-accounts";

import type { News } from "./contracts/items-change.ts";
import { tell } from "./items/news.ts";
import { fixedAt, get } from "./requests.ts";
import type { At } from "./requests.ts";
import { API, service } from "./service.ts";
import { settings } from "./settings.ts";

const NOT_THERE = 404;
const MOST_COMMENTS = 100;

type Account = string | undefined;

/** How long between two looks: the watchSeconds setting. */
export const every = settings.get.pipe(
  Effect.map(({ watchSeconds }) => `${watchSeconds} seconds` as const)
);

/** Shared by all three watches: GitLab counts an account's requests together. */
export const quota = quotaPerAccount();

// Each account's own user id: asked for once per watch, and never in an answer or an event.
const ownIds = new Map<string, number>();

/** The thing with its account named, so a new default account does not move the watch. */
export const withAccount = <Thing extends { readonly account?: string }>(
  thing: Thing
) =>
  service.find(thing.account).pipe(
    Effect.map((found) => {
      const { account } = found;
      // Somebody else may be signed in under this name by now.
      ownIds.delete(account);
      return { owner: ownerOf(found), thing: { ...thing, account } };
    })
  );

/** The thing's project: its number once that is known, since a project's path can change. */
export const projectOf = (
  project: string,
  before: Seen<{ readonly project_id: number }> | undefined
) => (before === undefined ? project : String(before.snapshot.project_id));

/**
 * What a look makes of the thing it read. One that was there before and is not found any more is
 * gone; anything else that fails, a later request of `seen` included, is a failed look.
 */
export const seenOr =
  <Snapshot, A, E2, R2>(
    before: Seen<Snapshot> | undefined,
    gone: (was: Snapshot) => Snapshot,
    seen: (found: A) => Effect.Effect<Seen<Snapshot>, E2, R2>
  ) =>
  <E, R>(read: Effect.Effect<A, E, R>) =>
    read.pipe(
      Effect.matchEffect({
        onFailure: (error): Effect.Effect<Seen<Snapshot>, E> =>
          before !== undefined &&
          error instanceof ServiceRefused &&
          error.status === NOT_THERE
            ? Effect.succeed({
                snapshot: gone(before.snapshot),
                version: "gone",
              })
            : Effect.fail(error),
        onSuccess: seen,
      })
    );

/** The GitLab user the account is. */
export const ownId = (account: Account) =>
  Effect.gen(function* readOwnId() {
    const known = ownIds.get(account ?? "");
    if (known !== undefined) {
      return known;
    }
    const { id } = yield* get(
      account,
      fixedAt(`${API}/user`),
      Schema.Struct({ id: Schema.Int })
    );
    ownIds.set(account ?? "", id);
    return id;
  });

/** Pages hear of a change a watch saw, and what was read before it is old. */
export const seenChanged = (
  before: Seen<unknown> | undefined,
  version: string,
  {
    account,
    ...thing
  }: Pick<News, "iid" | "kind" | "project"> & {
    readonly account: string | undefined;
  }
) =>
  before === undefined || before.version === version
    ? Effect.void
    : tell({ ...given({ account }), ...thing, by: "service" });

/** A comment as far as a watch needs it: not its words. */
const Comment = Schema.Struct({
  author: Schema.Struct({ id: Schema.Int }),
  id: Schema.Int,
  system: Schema.Boolean,
});

/** When the thing changed and how many comments it has: GitLab may hold the time back a while. */
export const versionOf = (thing: {
  readonly updated_at: string;
  readonly user_notes_count?: number | null | undefined;
}) => `${thing.updated_at}/${thing.user_notes_count ?? 0}`;

/**
 * The newest comment by somebody else, from the thing's notes at `where`. They are read only when
 * the thing's `version` is another, and by the first look, which must know the old ones.
 */
export const lastCommentOf = (
  account: Account,
  where: At,
  version: string,
  before: Seen<{ readonly last_comment_id: number | null }> | undefined
) =>
  Effect.gen(function* readLastComment() {
    const last = before?.snapshot.last_comment_id ?? null;
    if (before?.version === version) {
      return last;
    }
    const notes = yield* get(account, where, Schema.Array(Comment), {
      activity_filter: "only_comments",
      order_by: "created_at",
      per_page: MOST_COMMENTS,
      sort: "desc",
    });
    // An instance from before activity_filter answers GitLab's own notes too.
    const comments = notes.filter(({ system }) => !system);
    if (comments.length === 0) {
      return last;
    }
    const own = yield* ownId(account);
    const theirs = comments.flatMap(({ author, id }) =>
      author.id === own ? [] : [id]
    );
    // One that was deleted since does not make the one before it new.
    return theirs.length === 0 ? last : Math.max(last ?? 0, ...theirs);
  });

/** Whether somebody else commented since. */
export const isCommented = (
  told: { readonly last_comment_id: number | null },
  now: { readonly last_comment_id: number | null }
) => (now.last_comment_id ?? 0) > (told.last_comment_id ?? 0);

/** Comments alone lead nowhere: two agents can answer each other without end. */
export const progress = (kinds: readonly string[]) =>
  kinds.some((kind) => kind !== "commented");
