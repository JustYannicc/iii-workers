// A merge request's diff as GitLab keeps it: each push, and each other target, makes a version, which
// never changes again. So all of one comes from one request, and no push can fall between two pages.
// https://docs.gitlab.com/api/merge_requests/#retrieve-a-merge-request-diff-version
import { Effect, Schema } from "effect";

import { Diff, maybe, UnexpectedAnswer } from "../contracts.ts";
import type { Change } from "../contracts/items-files.ts";
import { ItemsFailed } from "../contracts/items-format.ts";
import { commitDiffAt, versionAt, versionsAt } from "../item-places.ts";
import { everyPage, get } from "../requests.ts";
import type { Address } from "./address.ts";
import { graph } from "./graph.ts";
import { keeping } from "./kept.ts";
import { asPage } from "./problems.ts";
import type { Who } from "./problems.ts";

const DAY = 24 * 60 * 60_000;
/** Whether there is a newer version is asked this often. */
const NEWEST = 25_000;

const RawVersion = Schema.Struct({
  base_commit_sha: maybe(Schema.String),
  head_commit_sha: maybe(Schema.String),
  id: Schema.Int,
});
const WholeVersion = Schema.Struct({
  diffs: Schema.Array(Diff),
  state: maybe(Schema.String),
});

export interface Version {
  /** Where the branch left the other one. */
  readonly base: string;
  readonly head: string;
  readonly id: number;
}
type Files = readonly (Omit<Change, "no_patch" | "open_threads" | "patch"> & {
  readonly text: string;
})[];
export interface Changes {
  readonly files: Files;
  /** GitLab keeps no more files of so large a diff. */
  readonly isCut: boolean;
}

const versions = keeping<Version>();
const changes = keeping<Changes>();

/** The newest version, and when it was read. */
const newestOf = (
  who: Who,
  { iid, scope }: Address,
  fresh: boolean | undefined
) =>
  versions(
    who,
    `${scope.toLowerCase()}!${iid}`,
    { age: NEWEST, fresh },
    get(who.account, versionsAt(scope, iid), Schema.Array(RawVersion), {
      per_page: 1,
    }).pipe(
      Effect.flatMap(([newest]) => {
        const base = newest?.base_commit_sha ?? undefined;
        const head = newest?.head_commit_sha ?? undefined;
        return newest === undefined || base === undefined || head === undefined
          ? Effect.fail(
              new UnexpectedAnswer({
                reason: "GitLab has no diff of this merge request yet",
                service: "GitLab",
              })
            )
          : Effect.succeed({ base, head, id: newest.id });
      }),
      asPage(who, { place: scope, what: `${scope}!${iid}` })
    )
  );

/** The newest version, asked for once more when it is not the one somebody has already seen. */
export const newestFor = (
  who: Who,
  address: Address,
  head: string | undefined,
  fresh: boolean | undefined
) =>
  Effect.gen(function* readNewest() {
    const got = yield* newestOf(who, address, fresh);
    return head === undefined || got.value.head === head || fresh === true
      ? got
      : yield* newestOf(who, address, true);
  });

/** In place of a diff Git says this of a file that is no text. */
const BINARY = /^Binary files [^\n]* differ\n?$/u;

const statusOf = (diff: Diff): Change["status"] => {
  if (diff.new_file) {
    return "added";
  }
  if (diff.deleted_file) {
    return "removed";
  }
  if (diff.renamed_file) {
    return "renamed";
  }
  return diff.diff === "" && diff.a_mode !== diff.b_mode
    ? "changed"
    : "modified";
};

const isWithheld = ({ collapsed, too_large }: Diff) =>
  collapsed === true || too_large === true;
/** Lines of the hunks: GitLab's text has no header lines, which would look like some. */
const count = (text: string, sign: string) =>
  text.split("\n").filter((line) => line.startsWith(sign)).length;

const Stats = Schema.Struct({
  additions: Schema.Int,
  deletions: Schema.Int,
  path: Schema.String,
});
type Counted = ReadonlyMap<string, typeof Stats.Type>;

/** What GitLab counts of every file, for those whose text it keeps back. */
const statsOf = (who: Who, { iid, scope }: Address) =>
  graph(
    who,
    () =>
      "query($path: ID!, $iid: String!) { project(fullPath: $path) { mergeRequest(iid: $iid) { diffStats { path additions deletions } } } }",
    { iid: String(iid), path: scope },
    Schema.Struct({
      project: maybe(
        Schema.Struct({
          mergeRequest: maybe(
            Schema.Struct({ diffStats: maybe(Schema.Array(Stats)) })
          ),
        })
      ),
    })
  ).pipe(
    Effect.map(({ data }): Counted => {
      const all = data.project?.mergeRequest?.diffStats ?? [];
      return new Map(all.map((one) => [one.path, one]));
    }),
    Effect.orElseSucceed((): Counted => new Map())
  );

/** The file on GitLab; one that is gone where it last was. */
const urlOf = (
  { host }: Who,
  { scope }: Address,
  diff: Diff,
  at: { readonly base: string | undefined; readonly head: string }
) => {
  const [sha, path] = diff.deleted_file
    ? [at.base, diff.old_path]
    : [at.head, diff.new_path];
  return sha === undefined
    ? undefined
    : `https://${host}/${scope}/-/blob/${sha}/${path.split("/").map(encodeURIComponent).join("/")}`;
};

const fileOf =
  (
    who: Who,
    address: Address,
    at: { readonly base: string | undefined; readonly head: string },
    counted: Counted
  ) =>
  (diff: Diff): Files[number] => {
    const isBinary = BINARY.test(diff.diff);
    const stats =
      isWithheld(diff) || isBinary
        ? counted.get(diff.new_path)
        : {
            additions: count(diff.diff, "+"),
            deletions: count(diff.diff, "-"),
          };
    const url = urlOf(who, address, diff, at);
    return {
      path: diff.new_path,
      status: statusOf(diff),
      text: isWithheld(diff) || isBinary ? "" : diff.diff,
      ...(diff.renamed_file && { was: diff.old_path }),
      ...(stats !== undefined && {
        additions: stats.additions,
        deletions: stats.deletions,
      }),
      ...(url !== undefined && { url }),
    };
  };

/** All files of a version. */
export const changesOf = (who: Who, address: Address, version: Version) =>
  changes(
    who,
    `${address.scope.toLowerCase()}!${address.iid} ${version.id}`,
    { age: DAY, isFixed: true },
    Effect.gen(function* readVersion() {
      const { iid, scope } = address;
      const { diffs, state } = yield* get(
        who.account,
        versionAt(scope, iid, version.id),
        WholeVersion
      );
      const counted = diffs.some(isWithheld)
        ? yield* statsOf(who, address)
        : new Map();
      return {
        files: diffs.map(fileOf(who, address, version, counted)),
        isCut: state?.startsWith("overflow") === true,
      };
    }).pipe(
      asPage(who, {
        place: address.scope,
        what: `the changes of ${address.scope}!${address.iid}`,
      })
    )
  ).pipe(
    // It stays as it is, so an answer to a change of the item is no reason to call it late.
    Effect.map(({ value }) => value)
  );

/** What one commit changes. */
export const commitOf = (who: Who, address: Address, commit: string) =>
  changes(
    who,
    `${address.scope.toLowerCase()}@${commit}`,
    { age: DAY, isFixed: true },
    everyPage(who.account, commitDiffAt(address.scope, commit), Diff).pipe(
      Effect.map(({ items, more }) => ({
        files: items.map(
          fileOf(who, address, { base: undefined, head: commit }, new Map())
        ),
        isCut: more,
      })),
      asPage(who, {
        place: address.scope,
        what: `the commit ${commit.slice(0, 8)} of ${address.scope}`,
      })
    )
  ).pipe(Effect.map(({ value }) => value));

export const headMoved = ({ iid, scope }: Address, head: string) =>
  new ItemsFailed({
    code: "head_moved",
    place: scope,
    said: `${scope}!${iid} has a newer commit, ${head.slice(0, 8)}. Read it again.`,
  });
