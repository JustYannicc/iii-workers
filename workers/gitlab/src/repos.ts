// The account, its projects, and what is in their repositories: one or two GETs each.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import {
  Branch,
  Commit,
  compareRefs,
  Diff,
  listBranches,
  listCommits,
  listRepos,
  listTree,
  Project,
  readFile,
  TreeEntry,
  User,
  viewCommit,
  viewRepo,
  viewUser,
} from "./contracts.ts";
import {
  below,
  everyPage,
  fixedAt,
  get,
  getPage,
  groupAt,
  pageOf,
  projectAt,
  textOrBase64,
} from "./requests.ts";
import { API, note } from "./service.ts";

const repoAt = (project: string) => below(projectAt(project), "/repository");

export const viewUserLive = implement(viewUser, ({ account }) =>
  get(account, fixedAt(`${API}/user`), User)
);

export const listReposLive = implement(
  listRepos,
  ({ account, archived, group, member, search, starred, ...paging }) =>
    Effect.gen(function* listProjects() {
      yield* note({ group, search });
      const page = yield* pageOf(paging);
      const query = { archived, order_by: "last_activity_at", search, ...page };
      const found = yield* group === undefined
        ? getPage(account, fixedAt(`${API}/projects`), Project, {
            ...query,
            membership: member ?? true,
            starred,
          })
        : getPage(account, below(groupAt(group), "/projects"), Project, {
            ...query,
            include_subgroups: true,
          });
      return { next_page: found.next_page, projects: found.items };
    })
);

export const viewRepoLive = implement(viewRepo, ({ account, project }) =>
  note({ project }).pipe(
    Effect.andThen(get(account, projectAt(project), Project))
  )
);

export const listTreeLive = implement(
  listTree,
  ({ account, path, project, recursive, ref, ...paging }) =>
    Effect.gen(function* listEntries() {
      yield* note({ path, project, ref });
      const page = yield* pageOf(paging);
      const found = yield* getPage(
        account,
        below(repoAt(project), "/tree"),
        TreeEntry,
        {
          path,
          recursive,
          ref,
          ...page,
        }
      );
      return { entries: found.items, next_page: found.next_page };
    })
);

const FileAnswer = Schema.Struct({
  blob_id: Schema.String,
  content: Schema.String,
  file_path: Schema.String,
  last_commit_id: Schema.String,
  ref: Schema.String,
  size: Schema.Int,
});

/** The ref asked for, or the project's default branch: GitLab's files API needs one. */
const refOf = (
  account: string | undefined,
  project: string,
  ref: string | undefined
) =>
  ref === undefined
    ? get(account, projectAt(project), Project).pipe(
        Effect.map(({ default_branch }) => default_branch ?? "HEAD")
      )
    : Effect.succeed(ref);

// The JSON form, not /raw: its content is base64, so nothing in the file is read as GitLab's
// own JSON and blanked by the fields connect withholds.
export const readFileLive = implement(
  readFile,
  ({ account, path, project, ref }) =>
    Effect.gen(function* readOne() {
      yield* note({ path, project, ref });
      const at = yield* refOf(account, project, ref);
      const file = yield* get(
        account,
        below(repoAt(project), "/files/{path}", { path }),
        FileAnswer,
        { ref: at }
      );
      yield* note({ bytes: file.size });
      return {
        blob_id: file.blob_id,
        ...textOrBase64(file.content),
        last_commit_id: file.last_commit_id,
        path: file.file_path,
        ref: file.ref,
        size: file.size,
      };
    })
);

export const compareRefsLive = implement(
  compareRefs,
  ({ account, from, project, straight, to }) =>
    note({ from, project, to }).pipe(
      Effect.andThen(
        get(
          account,
          below(repoAt(project), "/compare"),
          Schema.Struct({
            commits: Schema.Array(Commit),
            compare_timeout: Schema.optionalKey(Schema.Boolean),
            diffs: Schema.Array(Diff),
          }),
          { from, straight, to }
        )
      )
    )
);

export const listBranchesLive = implement(
  listBranches,
  ({ account, project, search, ...paging }) =>
    Effect.gen(function* branches() {
      yield* note({ project, search });
      const page = yield* pageOf(paging);
      const found = yield* getPage(
        account,
        below(repoAt(project), "/branches"),
        Branch,
        {
          search,
          ...page,
        }
      );
      return { branches: found.items, next_page: found.next_page };
    })
);

export const listCommitsLive = implement(
  listCommits,
  ({ account, author, path, project, ref, since, until, ...paging }) =>
    Effect.gen(function* commits() {
      yield* note({ path, project, ref });
      const page = yield* pageOf(paging);
      const found = yield* getPage(
        account,
        below(repoAt(project), "/commits"),
        Commit,
        {
          author,
          path,
          ref_name: ref,
          since,
          until,
          ...page,
        }
      );
      return { commits: found.items, next_page: found.next_page };
    })
);

export const viewCommitLive = implement(
  viewCommit,
  ({ account, project, sha }) =>
    Effect.gen(function* commit() {
      yield* note({ project, sha });
      const at = below(repoAt(project), "/commits/{sha}", { sha });
      const [found, diffs] = yield* Effect.all(
        [
          get(account, at, Commit),
          everyPage(account, below(at, "/diff"), Diff),
        ],
        { concurrency: 2 }
      );
      return { commit: found, diffs: diffs.items, more_diffs: diffs.more };
    })
);
