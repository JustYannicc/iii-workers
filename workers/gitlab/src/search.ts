// Search and releases.
import type { Schema } from "effect";
import { Effect } from "effect";
import { implement } from "iii-effect";

import {
  CodeHit,
  Commit,
  Issue,
  listReleases,
  MergeRequest,
  Project,
  Release,
  searchCode,
  searchCommits,
  searchIssues,
  searchMrs,
  searchRepos,
  viewRelease,
} from "./contracts.ts";
import { below, get, getPage, listAt, pageOf, projectAt } from "./requests.ts";
import { note } from "./service.ts";

interface Where {
  readonly account?: string | undefined;
  readonly group?: string | undefined;
  readonly project?: string | undefined;
  readonly query: string;
  readonly page?: number | undefined;
  readonly per_page?: number | undefined;
}

/** One search in GitLab's scope, across GitLab, a group or a project. */
const search = <A>(
  scope: string,
  { account, group, page, per_page, project, query }: Where,
  schema: Schema.Codec<A, unknown>,
  extra: Readonly<Record<string, string | undefined>> = {}
) =>
  Effect.gen(function* searchIn() {
    yield* note({ group, project, scope });
    const paging = yield* pageOf({ page, per_page });
    const found = yield* getPage(
      account,
      listAt("search", { group, project }),
      schema,
      {
        scope,
        search: query,
        ...extra,
        ...paging,
      }
    );
    yield* note({ found: found.items.length });
    return found;
  });

export const searchCodeLive = implement(searchCode, ({ ref, ...where }) =>
  search("blobs", where, CodeHit, { ref }).pipe(
    Effect.map(({ items, next_page }) => ({ hits: items, next_page }))
  )
);

export const searchIssuesLive = implement(searchIssues, (where) =>
  search("issues", where, Issue).pipe(
    Effect.map(({ items, next_page }) => ({ issues: items, next_page }))
  )
);

export const searchMrsLive = implement(searchMrs, (where) =>
  search("merge_requests", where, MergeRequest).pipe(
    Effect.map(({ items, next_page }) => ({ merge_requests: items, next_page }))
  )
);

export const searchReposLive = implement(searchRepos, (where) =>
  search("projects", where, Project).pipe(
    Effect.map(({ items, next_page }) => ({ projects: items, next_page }))
  )
);

export const searchCommitsLive = implement(searchCommits, (where) =>
  search("commits", where, Commit).pipe(
    Effect.map(({ items, next_page }) => ({ commits: items, next_page }))
  )
);

export const listReleasesLive = implement(
  listReleases,
  ({ account, project, ...paging }) =>
    Effect.gen(function* releases() {
      yield* note({ project });
      const page = yield* pageOf(paging);
      const found = yield* getPage(
        account,
        below(projectAt(project), "/releases"),
        Release,
        page
      );
      return { next_page: found.next_page, releases: found.items };
    })
);

export const viewReleaseLive = implement(
  viewRelease,
  ({ account, project, tag }) =>
    note({ project }).pipe(
      Effect.andThen(
        get(
          account,
          below(projectAt(project), "/releases/{tag}", { tag }),
          Release
        )
      )
    )
);
