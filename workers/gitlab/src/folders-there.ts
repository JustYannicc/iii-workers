// A commit's path that is a folder in the repository. Gitaly takes the whole folder away for a file that
// is deleted, created or moved there, and spoils it for one made executable, and GitLab does not look:
// so a commit that names one is refused, whoever approved it. Only a file is updated or moved away
// (applyAction in Gitaly's internal/gitaly/service/operations/commit_files.go).
import { Effect, Schema } from "effect";

import { ServiceRefused } from "./contracts.ts";
import type { commitFiles } from "./contracts.ts";
import { AT_ONCE, orUnknown, WithId } from "./own.ts";
import type { Condition } from "./own.ts";
import { inGit } from "./paths.ts";
import { fixedAt, get, projectAt } from "./requests.ts";
import { service } from "./service.ts";
import { isBlank } from "./texts.ts";

/**
 * The folders in a folder, asked of GraphQL, since REST lists every file beside them. The text is
 * fixed. A folder, a branch or a repository that is not there has none; what may not be read is an
 * error, or no repository at all.
 * https://docs.gitlab.com/api/graphql/reference/#repositorytree
 */
const FOLDERS = `query ($project: ID!, $ref: String!, $path: String!, $after: String) {
  projects(ids: [$project]) {
    nodes {
      repository {
        tree(ref: $ref, path: $path) {
          trees(first: 100, after: $after) {
            nodes { name }
            pageInfo { endCursor hasNextPage }
          }
        }
      }
    }
  }
}`;
const Tree = Schema.NullOr(
  Schema.Struct({
    trees: Schema.Struct({
      nodes: Schema.Array(Schema.Struct({ name: Schema.String })),
      pageInfo: Schema.Struct({
        endCursor: Schema.NullOr(Schema.String),
        hasNextPage: Schema.Boolean,
      }),
    }),
  })
);
const Repository = Schema.Struct({ tree: Tree });
const Folders = Schema.Struct({
  data: Schema.Struct({
    projects: Schema.Struct({
      nodes: Schema.Tuple([Schema.Struct({ repository: Repository })]),
    }),
  }),
  errors: Schema.optionalKey(Schema.Undefined),
});

/** A page of the folders in one, on a branch; undefined when GitLab does not say. */
const pageOf = (
  account: string | undefined,
  id: string,
  {
    after,
    branch,
    path,
  }: {
    readonly after: string | null;
    readonly branch: string;
    readonly path: string;
  }
) =>
  service
    .send({
      account,
      body: {
        query: FOLDERS,
        variables: {
          after,
          path,
          project: `gid://gitlab/Project/${id}`,
          // The branch, also where a tag has its name.
          ref: `refs/heads/${branch}`,
        },
      },
      method: "POST",
      ...fixedAt("/api/graphql"),
    })
    .pipe(
      service.as(Folders),
      Effect.map(({ data }) => {
        const [{ repository }] = data.projects.nodes;
        const { nodes = [], pageInfo } = repository.tree?.trees ?? {};
        return {
          names: nodes.map(({ name }) => name),
          next: pageInfo?.hasNextPage === true ? pageInfo.endCursor : undefined,
        };
      }),
      orUnknown
    );

type Page = NonNullable<Effect.Success<ReturnType<typeof pageOf>>>;
type Committing = Pick<
  typeof commitFiles.input.Type,
  "actions" | "branch" | "start_branch"
>;

/** How many requests one commit is looked at with, 100 folders each: what they do not reach is not known. */
const MOST = 50;
/** How many paths a refusal names. */
const NAMED = 5;

/** The paths of a commit that must not be a folder, each as the folder it lies in and its name there. */
const placesOf = (actions: Committing["actions"]) =>
  actions.flatMap(({ action, file_path }, at) => {
    const path = inGit(file_path);
    const end = path.lastIndexOf("/");
    return action === "update" || path === ""
      ? []
      : [
          {
            at,
            folder: path.slice(0, Math.max(end, 0)),
            name: path.slice(end + 1),
          },
        ];
  });

/** Fails when a path is known to be a folder where the commit starts; else whether all are known not to be. */
const isClear = Effect.fnUntraced(function* isClear(
  account: string | undefined,
  id: string,
  { actions, branch, start_branch = branch }: Committing
) {
  let left = MOST;
  const foldersIn = Effect.fnUntraced(function* foldersIn(path: string) {
    const names = new Set<string>();
    if (path !== "" && isBlank(path)) {
      // GitLab reads it as no path, and would answer with what is at the top.
      return { isWhole: false, names };
    }
    let after: string | null | undefined = null;
    while (after !== undefined && left > 0) {
      left -= 1;
      const page: Page | undefined = yield* pageOf(account, id, {
        after,
        branch: start_branch,
        path,
      });
      for (const name of page?.names ?? []) {
        names.add(name);
      }
      // Without a cursor the next page cannot be asked for.
      if (page === undefined || page.next === null) {
        return { isWhole: false, names };
      }
      after = page.next;
    }
    return { isWhole: after === undefined, names };
  });
  const places = placesOf(actions);
  const holding = [...new Set(places.map(({ folder }) => folder))];
  const looks = yield* Effect.all(holding.map(foldersIn), {
    concurrency: AT_ONCE,
  });
  const there = new Map(holding.map((folder, at) => [folder, looks[at]]));
  const folders = places.filter(
    ({ folder, name }) => there.get(folder)?.names.has(name) === true
  );
  if (folders.length > 0) {
    // Which of its paths by its place: a failure is kept in traces, and a path is the caller's own words.
    const which = folders
      .slice(0, NAMED)
      .map(({ at }) => `actions[${at}].file_path`)
      .join(", ");
    return yield* new ServiceRefused({
      reason: `a folder stands at ${which}${folders.length > NAMED ? " and others" : ""}, and nothing was done: name its files one by one`,
      service: "GitLab",
      status: 400,
    });
  }
  return looks.every(({ isWhole }) => isWhole);
});

/** For the function that runs without asking: no path is a folder, and GitLab said so of each. */
export const noFolder =
  (commit: Committing): Condition =>
  ({ account, id }) =>
    isClear(account, id, commit).pipe(
      Effect.map((clear) =>
        clear
          ? undefined
          : "a path may be a whole folder there, which GitLab does not say, or in more folders than are looked at"
      )
    );

/** For the one that asks: it refuses a folder it finds, and goes on where GitLab does not say. */
export const refusesFolders = (
  account: string | undefined,
  project: string,
  commit: Committing
) =>
  placesOf(commit.actions).length === 0
    ? Effect.void
    : get(account, projectAt(project), WithId).pipe(
        orUnknown,
        Effect.flatMap((found) =>
          found === undefined
            ? Effect.void
            : Effect.asVoid(isClear(account, String(found.id), commit))
        )
      );
