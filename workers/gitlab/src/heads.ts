// Which version of a merge request's diff something was read or commented at. GitLab
// makes a new version on every push and keeps the ones before.
import { given } from "connect/service";
import { Effect, Option, Schema } from "effect";

import { LineNotPlaced, maybe } from "./contracts.ts";
import type { Refs } from "./posted.ts";
import { below, everyPage, get, mrAt } from "./requests.ts";
import type { Which } from "./requests.ts";

const Version = Schema.Struct({
  base_commit_sha: maybe(Schema.String),
  head_commit_sha: maybe(Schema.String),
  id: Schema.Int,
  start_commit_sha: maybe(Schema.String),
});

/** The newest version, which GitLab lists first; nothing when it could not be read. */
const newestVersion = ({ account, iid, project }: Which) =>
  get(account, below(mrAt(project, iid), "/versions"), Schema.Array(Version), {
    per_page: 1,
  }).pipe(
    Effect.map(([newest]) => newest),
    // Only says which head it was: never a reason to fail what was asked for.
    Effect.option,
    Effect.map(Option.getOrUndefined)
  );

/**
 * Run `act` between two looks at the newest version. `met` is the version it met, and is missing
 * when somebody pushed meanwhile or a look failed, since then nobody can tell.
 */
export const versionDuring = <A, E, R>(
  mr: Which,
  act: Effect.Effect<A, E, R>
) =>
  Effect.gen(function* lookTwice() {
    const before = yield* newestVersion(mr);
    const result = yield* act;
    const after = before === undefined ? undefined : yield* newestVersion(mr);
    const head = before?.head_commit_sha ?? undefined;
    return {
      met:
        before === undefined || before.id !== after?.id || head === undefined
          ? undefined
          : { sha: head, version: before.id },
      result,
    };
  });

/** Which diff a line was read in, as the call says, and whether its number is the new file's. */
interface Read {
  readonly isAdded: boolean;
  readonly sha: string | undefined;
  readonly version: number | undefined;
}

/** Why these versions do not say which diff the line was read in; nothing when they do. */
const whyNot = (
  found: readonly (typeof Version.Type)[],
  { isAdded, sha, version }: Read
) => {
  const [first] = found;
  if (first === undefined) {
    return "GitLab has no such version of the diff.";
  }
  if (sha !== undefined && first.head_commit_sha !== sha) {
    return `that version belongs to the head ${first.head_commit_sha ?? "GitLab does not name"}.`;
  }
  // An added line has the number it has in the head's file, whatever that is compared with.
  return version === undefined && found.length > 1 && !isAdded
    ? "that head has several versions of the diff, as after a change of the target branch, and they number removed and unchanged lines differently. Give the version too."
    : undefined;
};

/** The diff a comment on a line is pinned to: its commits, whether it is the newest, and the head now. */
export interface Pinned {
  /** GitLab's number of that version; missing for the newest, where nobody named one. */
  readonly id?: number | undefined;
  readonly isNewest: boolean;
  readonly newest: string | null;
  readonly refs: Refs;
}

/** The diff a line was read in, from its `sha`, its `version` or both. */
export const pinnedTo = Effect.fnUntraced(function* pinnedTo(
  { account, iid, project }: Which,
  read: Read
) {
  const { sha, version } = read;
  const { items } = yield* everyPage(
    account,
    below(mrAt(project, iid), "/versions"),
    Version
  );
  const newest = items[0]?.head_commit_sha ?? null;
  const found = items.filter(({ head_commit_sha, id }) =>
    version === undefined ? head_commit_sha === sha : id === version
  );
  const reason = whyNot(found, read);
  const base_sha = found[0]?.base_commit_sha ?? undefined;
  const head_sha = found[0]?.head_commit_sha ?? undefined;
  const start_sha = found[0]?.start_commit_sha ?? undefined;
  if (
    reason !== undefined ||
    base_sha === undefined ||
    head_sha === undefined ||
    start_sha === undefined
  ) {
    return yield* new LineNotPlaced({
      ...given({ sha, version }),
      head_sha: newest,
      reason: reason ?? "GitLab does not say which commits that diff compares.",
    });
  }
  const pinned: Pinned = {
    id: found[0]?.id,
    isNewest: found[0]?.id === items[0]?.id,
    newest,
    refs: { base_sha, head_sha, start_sha },
  };
  return pinned;
});
