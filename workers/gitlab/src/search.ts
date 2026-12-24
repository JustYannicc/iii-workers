import { request, ServiceUnavailable } from "connect/contracts";
import { ServiceRefused } from "connect/service";
// Search, releases, and the way to everything else in GitLab's API.
import { Effect, pipe, Record, Schema } from "effect";
import { call, implement } from "iii-effect";

import {
  api,
  apiGet,
  CodeHit,
  Commit,
  Issue,
  listReleases,
  MergeRequest,
  NotOffered,
  Project,
  Release,
  searchCode,
  searchCommits,
  searchIssues,
  searchMrs,
  searchRepos,
  viewRelease,
} from "./contracts.ts";
import { refusedFields } from "./graphql.ts";
import {
  below,
  credentialsSent,
  get,
  getPage,
  listAt,
  pageOf,
  projectAt,
  slipsPastWithhold,
} from "./requests.ts";
import { API, note, pagingHeaders, service } from "./service.ts";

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
    note({ project, tag }).pipe(
      Effect.andThen(
        get(
          account,
          below(projectAt(project), "/releases/{tag}", { tag }),
          Release
        )
      )
    )
);

/**
 * Any request, answered with GitLab's status and body as they are: a refusal is GitLab's answer
 * to read, not a failure. Fields that hold a credential are withheld by connect as everywhere.
 */
const GRAPHQL = "/api/graphql";

const REST = `${API}/`;

// What the contract lets through that `{+raw}` takes only encoded: `[`, `]` and `|`, which a URL
// leaves bare in a path and GitLab decodes to the same path. A `%` starts the caller's own encoding.
const NOT_PATH = /[^A-Za-z0-9\-._~!$&'()*+,;=:@/%]/gu;

/**
 * A path the caller gave whole, already encoded: GraphQL's own address, and a REST path as `{+raw}`
 * after the API's prefix, which connect puts in byte for byte and records as `<raw path>`.
 */
// The contract lets through nothing but a REST path and GraphQL's one address.
const asRaw = (path: string) =>
  path.startsWith(REST)
    ? {
        params: {
          raw: path
            .slice(REST.length)
            .replaceAll(NOT_PATH, (character) => encodeURIComponent(character)),
        },
        path: `${REST}{+raw}`,
      }
    : { path: GRAPHQL };

interface Asked {
  readonly account?: string | undefined;
  readonly body?: unknown;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly path: string;
  readonly query?: Readonly<Record<string, string>> | undefined;
}

/** Fails for a request that may not go to GitLab, each one a redirect asks for included. */
const mayGo = (input: Asked) =>
  Effect.gen(function* mayItGo() {
    if (slipsPastWithhold(input.path)) {
      return yield* new NotOffered({
        capability: "Reaching a credential endpoint by another spelling",
        reason: `${input.path} names an endpoint whose credentials are withheld, spelled so they would not be.`,
        route:
          "spell the path plainly: an encoded / only inside an id, no ending such as .json.",
      });
    }
    const carried = credentialsSent(input.path, input.body, input.query);
    if (carried.length > 0) {
      yield* note({ refused: carried.join(",") });
      return yield* new NotOffered({
        capability: "Sending a credential to GitLab",
        reason: `the request carries ${carried.join(", ")}, which hold a secret, and a secret never passes through a function.`,
        route:
          "connect filling the field from a secret:// name as it sends; until then a person sets it in GitLab.",
      });
    }
    if (input.path === GRAPHQL) {
      const fields = refusedFields(input.body, input.query);
      if (fields.length > 0) {
        yield* note({ refused: fields.join(",") });
        return yield* new NotOffered({
          capability: "Reading or sending credentials through GraphQL",
          reason: `the request selects or sends ${fields.join(", ")}, which can hold a secret, and a secret never passes through a function.`,
          route:
            "select and send other fields; gitlab::variable::list gives variables' names and flags. Sending a secret waits on connect filling it from a secret:// name.",
        });
      }
    }
  });

const isOffered = Schema.is(apiGet.input);

/** Most redirects within GitLab one call follows. */
const MOST_REDIRECTS = 5;

/**
 * What a redirect within GitLab asks for, when the contract offers that path: 307 and 308 repeat
 * the request, the others read. A name given twice in its query has no place in ours.
 */
const redirectedTo = (
  input: Asked,
  { redirect, status }: { readonly redirect: string; readonly status: number }
): Asked | undefined => {
  const at = redirect.indexOf("?");
  const path = at === -1 ? redirect : redirect.slice(0, at);
  const given = [
    ...new URLSearchParams(at === -1 ? "" : redirect.slice(at)).entries(),
  ];
  const query = Object.fromEntries(given);
  return isOffered({ path, query }) &&
    Object.keys(query).length === given.length
    ? {
        ...(status === 307 || status === 308
          ? { body: input.body, method: input.method }
          : { method: "GET" as const }),
        path,
        query,
      }
    : undefined;
};

/** One request as it is. Connect does not follow a redirect within GitLab, and says where it goes. */
const sendOnce = (input: Asked) =>
  call(request, {
    ...(input.account === undefined ? {} : { account: input.account }),
    ...(input.body === undefined ? {} : { body: input.body }),
    method: input.method,
    redirects: "away",
    ...asRaw(input.path),
    ...(input.query === undefined ? {} : { query: input.query }),
    service: service.id,
  }).pipe(
    Effect.catchTags({
      CallFailed: ({ message }) =>
        Effect.fail(
          new ServiceUnavailable({
            reason: `connect did not answer: ${message}`,
            service: service.id,
          })
        ),
      // Connect refuses this to a worker that may not send for the service, and this one is the
      // service's own: a fault, as in connect's kit.
      NotOwner: Effect.die,
      RequestRefused: ({ reason }) =>
        Effect.fail(
          new ServiceRefused({ reason, service: "GitLab", status: 400 })
        ),
      UnknownService: Effect.die,
    })
  );

/** Any request, and what a redirect within GitLab asks for in turn, held to the same rules. */
const anything = (input: Asked) =>
  Effect.gen(function* send() {
    let asked = input;
    for (let sent = 0; sent <= MOST_REDIRECTS; sent += 1) {
      yield* note({ method: asked.method, path: asked.path });
      yield* mayGo(asked);
      const answer = yield* sendOnce(asked);
      yield* note({ status: answer.status });
      const { redirect, status } = answer;
      if (redirect === undefined) {
        // From another path, perhaps: connect did not say where the answer is from.
        return yield* new ServiceUnavailable({
          reason:
            "connect is older than this worker and may have followed a redirect. Update connect.",
          service: service.id,
        });
      }
      if (redirect === null) {
        return {
          body: answer.body,
          // Only the typed list readers consume the extra paging headers.
          headers: pipe(
            answer.headers ?? {},
            Record.filter((_, name) => !pagingHeaders.includes(name))
          ),
          status,
        };
      }
      const next = redirectedTo(asked, { redirect, status });
      if (next === undefined) {
        break;
      }
      // The account that was redirected, also when the default changes meanwhile.
      asked = { ...next, account: answer.account };
    }
    yield* note({ refused: "redirect" });
    return yield* new NotOffered({
      capability: "Following this redirect",
      reason:
        "GitLab answered with a redirect to an address that is not offered here, or with too many of them.",
      route: "open it in GitLab.",
    });
  });

export const apiGetLive = implement(apiGet, ({ account, path, query }) =>
  anything({ account, method: "GET", path, query })
);

export const apiLive = implement(api, (input) => anything(input));
