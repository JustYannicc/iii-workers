// A commit's path that is a folder in the repository. Gitaly takes the whole folder away for a file that
// is deleted, created or moved there, and spoils it for one made executable, and GitLab does not look:
// so a commit that names one is refused, whoever approved it. Only a file is updated or moved away
// (applyAction in Gitaly's internal/gitaly/service/operations/commit_files.go). A path below a file is
// refused too: Gitaly writes that file without its content, and beside another such one Git takes it.
import { Effect, Schema } from "effect";

import { ServiceRefused } from "./contracts.ts";
import type { commitFiles } from "./contracts.ts";
import { AT_ONCE, orUnknown, WithId } from "./own.ts";
import type { Condition } from "./own.ts";
import { beginningsOf, inGit } from "./paths.ts";
import { fixedAt, get, projectAt } from "./requests.ts";
import { service } from "./service.ts";
import { isBlank } from "./texts.ts";

/**
 * The folders in a folder, and what `above` is, that folder and those it lies in. Asked of
 * GraphQL, since REST lists every file beside them. The text is fixed. A folder, a branch or a repository
 * that is not there has none; what may not be read is an error, or no repository at all. HEADS means the
 * branch, also where a tag has its name.
 * https://docs.gitlab.com/api/graphql/reference/#repositorytree and #repositoryblobs
 */
const FOLDERS = `query ($project: ID!, $branch: String!, $path: String!, $above: [String!]!, $after: String) {
  projects(ids: [$project]) {
    nodes {
      repository {
        tree(ref: $branch, refType: HEADS, path: $path) {
          trees(first: 100, after: $after) {
            nodes { name }
            pageInfo { endCursor hasNextPage }
          }
        }
        blobs(ref: $branch, refType: HEADS, paths: $above) {
          nodes { path mode }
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
const Files = Schema.Struct({
  nodes: Schema.Array(
    Schema.Struct({ mode: Schema.NullOr(Schema.String), path: Schema.String })
  ),
});
const Repository = Schema.Struct({ blobs: Files, tree: Tree });
const Folders = Schema.Struct({
  data: Schema.Struct({
    projects: Schema.Struct({
      nodes: Schema.Tuple([Schema.Struct({ repository: Repository })]),
    }),
  }),
  errors: Schema.optionalKey(Schema.Undefined),
});

/** What `blobs` says of a folder: it names those too, and submodules, below which nothing can be written. */
const FOLDER = "40000";
/** How many of `above` GitLab says at most. */
const MOST_ABOVE = 100;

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
          above: path === "" ? [] : beginningsOf(path),
          after,
          branch,
          path,
          project: `gid://gitlab/Project/${id}`,
        },
      },
      method: "POST",
      reads: true,
      redirects: "none",
      ...fixedAt("/api/graphql"),
    })
    .pipe(
      service.as(Folders),
      Effect.map(({ data }) => {
        const [{ repository }] = data.projects.nodes;
        const { nodes = [], pageInfo } = repository.tree?.trees ?? {};
        const above = repository.blobs.nodes;
        return {
          files: above
            .filter(({ mode }) => mode !== null && mode !== FOLDER)
            .map((file) => file.path),
          isSaid:
            above.length < MOST_ABOVE &&
            above.every(({ mode }) => mode !== null),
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

/** From which action on a file is out of the way: one deleted or moved away can give its name to a folder. */
const goneFrom = (actions: Committing["actions"]) => {
  const gone = new Map<string, number>();
  for (const [
    at,
    { action, file_path, previous_path = "" },
  ] of actions.entries()) {
    const file = inGit(action === "delete" ? file_path : previous_path);
    gone.set(file, Math.min(gone.get(file) ?? at, at));
  }
  return gone;
};

/** Refuses these of a commit's paths, by their places: a failure is kept in traces, and a path is the caller's own words. */
const refuse = (
  places: readonly { readonly at: number }[],
  what: string,
  instead: string
) => {
  const which = places
    .slice(0, NAMED)
    .map(({ at }) => `actions[${at}].file_path`)
    .join(", ");
  return new ServiceRefused({
    reason: `${what} ${which}${places.length > NAMED ? " and others" : ""}, and nothing was done: ${instead}`,
    service: "GitLab",
    status: 400,
  });
};

/**
 * Fails when a path is known to be a folder, or below a file, where the commit starts; else whether all are
 * known to be neither.
 */
const isClear = Effect.fnUntraced(function* isClear(
  account: string | undefined,
  id: string,
  { actions, branch, start_branch = branch }: Committing
) {
  let left = MOST;
  const foldersIn = Effect.fnUntraced(function* foldersIn(path: string) {
    const files = new Set<string>();
    const names = new Set<string>();
    if (path !== "" && isBlank(path)) {
      // GitLab reads it as no path, and would answer with what is at the top.
      return { files, isWhole: false, names };
    }
    let after: string | null | undefined = null;
    let isSaid = true;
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
      for (const file of page?.files ?? []) {
        files.add(file);
      }
      // Without a cursor the next page cannot be asked for.
      isSaid &&= page?.isSaid === true && page.next !== null;
      after = page?.next ?? undefined;
    }
    return { files, isWhole: isSaid && after === undefined, names };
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
    return yield* refuse(
      folders,
      "a folder stands at",
      "name its files one by one"
    );
  }
  const gone = goneFrom(actions);
  const below = places.filter(({ at, folder }) =>
    [...(there.get(folder)?.files ?? [])].some(
      (file) => (gone.get(file) ?? actions.length) > at
    )
  );
  if (below.length > 0) {
    return yield* refuse(
      below,
      "a file stands where a folder is needed for",
      "delete or move that file first, which the same commit can do before"
    );
  }
  return looks.every(({ isWhole }) => isWhole);
});

/** For the function that runs without asking: no path is a folder or below a file, and GitLab said so of each. */
export const noFolder =
  (commit: Committing): Condition =>
  ({ account, id }) =>
    isClear(account, id, commit).pipe(
      Effect.map((clear) =>
        clear
          ? undefined
          : "a path may be a whole folder there, or below a file, which GitLab does not say, or in more folders than are looked at"
      )
    );

/** For the one that asks: it refuses what it finds, and goes on where GitLab does not say. */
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
