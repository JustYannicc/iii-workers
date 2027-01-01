// How linked merge requests and issues stand, one GraphQL query for each project, and the merge
// requests of a branch. The item's host picks the account: a person may have one on gitlab.com and
// one on their employer's GitLab, and what is on one is never told to the other.
import {
  isServiceAccount,
  listAccounts,
  ServiceUnavailable,
} from "connect/contracts";
import { Effect, Schema } from "effect";
import { call, implement } from "iii-effect";
import { firstAnswer, inOrder, readInTurn, titleLine } from "linked-items";
import type { Group, Late, Why } from "linked-items";

import {
  findLinkedItems,
  maybe,
  ProjectId,
  readLinkedItems,
  Ref,
  UnexpectedAnswer,
} from "./contracts.ts";
import type {
  FoundItem,
  LinkedAnswer,
  LinkedChecks,
  LinkedItem,
} from "./contracts.ts";
import { get, projectAt } from "./requests.ts";
import { note, service } from "./service.ts";

/** GitLab counts what a query may cost; one with a job list for 50 merge requests costs half. */
const JOBS = 100;
const FOUND = 5;

export const Jobs = Schema.Struct({
  count: Schema.Int,
  nodes: Schema.NullOr(
    Schema.Array(
      Schema.NullOr(
        Schema.Struct({
          allowFailure: maybe(Schema.Boolean),
          status: maybe(Schema.String),
        })
      )
    )
  ),
});

const Mr = Schema.Struct({
  diffHeadSha: maybe(Schema.String),
  draft: maybe(Schema.Boolean),
  headPipeline: maybe(Schema.Struct({ jobs: maybe(Jobs) })),
  iid: Schema.String,
  sourceProject: maybe(Schema.Struct({ fullPath: Schema.String })),
  state: Schema.String,
  title: Schema.String,
  webUrl: maybe(Schema.String),
});
/** GitLab before 15.2 can't leave out the runs of a job that ran again, and refuses the query. */
const mrFields = (
  jobs: boolean
) => `nodes { iid title state draft webUrl diffHeadSha sourceProject { fullPath }
  ${jobs ? `headPipeline { jobs(retried: false, first: ${JOBS}) { count nodes { status allowFailure } } }` : ""} }`;

const Issue = Schema.Struct({
  iid: Schema.String,
  state: Schema.String,
  title: Schema.String,
});

const listOf = <S extends Schema.Top>(item: S) =>
  maybe(Schema.Struct({ nodes: maybe(Schema.Array(Schema.NullOr(item))) }));

/** What a list holds, without the ones GitLab kept back. */
export const nodesOf = <A>(
  list:
    | { readonly nodes?: readonly (A | null)[] | null | undefined }
    | null
    | undefined
): A[] => (list?.nodes ?? []).filter((node) => node !== null);

/** What a query of this worker is filled in with. */
type Variables = Readonly<
  Record<string, string | boolean | readonly string[] | undefined>
>;

/** What GitLab failed on: a place in the answer, or all of it without a path. */
const Refusal = Schema.Struct({
  message: Schema.String,
  path: maybe(Schema.Array(Schema.Union([Schema.String, Schema.Int]))),
});
/** The question itself is refused, now and later, for its jobs: too old for it, or too much. */
const isForJobs = ({ message }: typeof Refusal.Type) =>
  /\bretried\b|\bcomplexity\b/iu.test(message);

/** One query as the account. */
const send = <A>(
  account: string,
  query: string,
  variables: Variables,
  data: Schema.Codec<A, unknown>
) =>
  service
    .send({
      account,
      body: { query, variables },
      method: "POST",
      reads: true,
      redirects: "none",
      path: "/api/graphql",
    })
    .pipe(
      service.as(
        Schema.Struct({
          data: maybe(data),
          errors: maybe(Schema.Array(Refusal)),
        })
      ),
      Effect.map((answer) => ({
        data: answer.data ?? undefined,
        errors: answer.errors ?? [],
      }))
    );

const unexpected = (reason: string) =>
  new UnexpectedAnswer({ reason, service: "GitLab" });

/**
 * The same with the jobs of merge requests, or without them where GitLab never answers that. Any
 * other refusal is no reason to ask for less: counts that are left out read as none.
 */
const ask = <A>(
  account: string,
  query: (fields: string) => string,
  variables: Variables,
  data: Schema.Codec<A, unknown>
) =>
  Effect.gen(function* askOnce() {
    const first = yield* send(account, query(mrFields(true)), variables, data);
    const withJobs = first.data !== undefined || !first.errors.some(isForJobs);
    const answer = withJobs
      ? first
      : yield* send(account, query(mrFields(false)), variables, data);
    // Nothing is known from an answer without data.
    if (answer.data === undefined) {
      return yield* unexpected("GitLab refused the query for linked items");
    }
    return { data: answer.data, errors: answer.errors, withJobs };
  });

/** The connected accounts on a host, the default first; one that waits for a person only alone. */
const accountsOn = call(listAccounts, { service: service.id }).pipe(
  Effect.mapError(
    ({ message }) =>
      new ServiceUnavailable({
        reason: `connect did not answer: ${message}`,
        service: service.id,
      })
  ),
  Effect.map(({ accounts }) => (host: string) => {
    const there = accounts
      .filter(isServiceAccount)
      .filter(
        (each) =>
          each.services.includes(service.id) &&
          each.site?.toLowerCase() === host.toLowerCase()
      )
      .toSorted((a, b) => Number(b.default) - Number(a.default));
    const works = there.filter((each) => each.status === "connected");
    return (works.length > 0 ? works : there.slice(0, 1)).map(
      ({ account }) => account
    );
  })
);

const FAILED = new Set(["FAILED", "CANCELED"]);
/** Skipped, or manual and not started: neither passed nor waited for. */
const IDLE = new Set(["SKIPPED", "MANUAL"]);

/** The counts of a pipeline's jobs, when all of them were read. */
export const checksOf = (
  jobs: typeof Jobs.Type | null | undefined
): LinkedChecks | undefined => {
  const nodes = jobs?.nodes;
  if (!nodes || jobs.count !== nodes.length || nodes.length === 0) {
    return undefined;
  }
  let [passed, failed, running] = [0, 0, 0];
  for (const job of nodes) {
    if (job?.status === undefined || job.status === null) {
      return undefined;
    }
    if (job.status === "SUCCESS") {
      passed += 1;
    } else if (FAILED.has(job.status)) {
      // GitLab passes a pipeline over a job that is allowed to fail.
      if (job.allowFailure === true) {
        passed += 1;
      } else {
        failed += 1;
      }
    } else if (!IDLE.has(job.status)) {
      running += 1;
    }
  }
  return { failed, passed, running, total: passed + failed + running };
};

export const categoryOf = (
  state: string,
  draft: boolean
): LinkedAnswer["state"]["category"] => {
  if (state === "merged" || state === "closed") {
    return state;
  }
  return draft ? "draft" : "open";
};

/** Whether a pipeline has, or may have, jobs that were not counted. */
const isUncounted = ({ headPipeline }: typeof Mr.Type, withJobs: boolean) =>
  !withJobs || (Boolean(headPipeline) && headPipeline?.jobs?.count !== 0);

const standingOf = (mr: typeof Mr.Type, withJobs: boolean) => {
  const checks = checksOf(mr.headPipeline?.jobs);
  const standing = {
    state: { category: categoryOf(mr.state, mr.draft === true) },
    title: titleLine(mr.title),
  };
  if (checks !== undefined) {
    return { ...standing, checks };
  }
  return isUncounted(mr, withJobs)
    ? { ...standing, checks_unread: true as const }
    : standing;
};

// ── read ──

const isProject = Schema.is(ProjectId);
/** A project's full path; its numeric id is no address. */
const isPath = (scope: string) => scope.includes("/") && isProject(scope);

const READ = (
  fields: string
) => `query($project: ID!, $mrs: [String!], $issues: [String!], $withMrs: Boolean!, $withIssues: Boolean!) {
  project(fullPath: $project) {
    mergeRequests(iids: $mrs, first: 50) @include(if: $withMrs) { ${fields} }
    issues(iids: $issues, first: 50) @include(if: $withIssues) { nodes { iid title state } }
  }
}`;
const ReadAnswer = Schema.Struct({
  project: maybe(
    Schema.Struct({ issues: listOf(Issue), mergeRequests: listOf(Mr) })
  ),
});

/** Tells of the items of one project, as one account sees them. One it isn't shown is left out. */
const readAs = (
  account: string,
  { items }: Group<LinkedItem>,
  tell: (found: readonly LinkedAnswer[]) => void
) =>
  Effect.gen(function* readOne() {
    const keys = (kind: string) =>
      items.flatMap((item) => (item.kind === kind ? [item.key] : []));
    const issueKeys = keys("issue");
    const mrKeys = keys("pull_request");
    const { data, errors, withJobs } = yield* ask(
      account,
      READ,
      {
        issues: issueKeys,
        mrs: mrKeys,
        project: items[0]?.scope,
        // GitLab reads an empty list as no filter, and would send whatever there is.
        withIssues: issueKeys.length > 0,
        withMrs: mrKeys.length > 0,
      },
      ReadAnswer
    );
    const { project } = data;
    // One without counts may be one whose counts GitLab failed on, unless it failed elsewhere.
    const inDoubt = (place: number) =>
      withJobs &&
      errors.some(
        ({ path }) =>
          !path || (path[1] === "mergeRequests" && (path[3] ?? place) === place)
      );
    const mrs = new Map<string, Omit<LinkedAnswer, "id">>();
    for (const [place, mr] of (project?.mergeRequests?.nodes ?? []).entries()) {
      if (mr !== null) {
        const standing = standingOf(mr, withJobs);
        if ("checks" in standing || !inDoubt(place)) {
          mrs.set(mr.iid, standing);
        }
      }
    }
    const issues = new Map(
      nodesOf(project?.issues).map(({ iid, state, title }) => [
        iid,
        {
          state: { category: categoryOf(state, false) },
          title: titleLine(title),
        },
      ])
    );
    tell(
      items.flatMap((item): LinkedAnswer[] => {
        const from = item.kind === "issue" ? issues : mrs;
        const found = from.get(item.key);
        return found === undefined ? [] : [{ id: item.id, ...found }];
      })
    );
    if (errors.length > 0) {
      return yield* unexpected("GitLab failed on some of the linked items");
    }
    return true;
  });

const late: Late<ServiceUnavailable> = (waitedFor) =>
  new ServiceUnavailable({
    reason: `${waitedFor === "accounts" ? "connect" : "GitLab"} did not answer in time`,
    service: service.id,
  });

const OTHER_HOST: Why = {
  message: "No GitLab account on this host is connected: connect one.",
  reason: "other_host",
};

/** Why GitLab can't be asked about an item. Of the item it says nothing: that is outside text. */
const whyNot = ({ key, kind, scope }: LinkedItem): Why | undefined => {
  if (kind !== "pull_request" && kind !== "issue") {
    return {
      message: "`kind` is pull_request (a merge request) or issue.",
      reason: "invalid_kind",
    };
  }
  if (!isPath(scope)) {
    return {
      message:
        "`scope` is the project's full path, such as group/project, without the host.",
      reason: "invalid_scope",
    };
  }
  return /^[1-9]\d{0,9}$/u.test(key)
    ? undefined
    : {
        message: "`key` is the number alone, such as 12.",
        reason: "invalid_key",
      };
};

export const readLinkedItemsLive = implement(readLinkedItems, ({ items }) =>
  Effect.gen(function* read() {
    const projects = new Map<string, LinkedItem[]>();
    const refused = new Map<string, Why>();
    for (const item of items) {
      const why = whyNot(item);
      if (why === undefined) {
        const at = `${item.host}/${item.scope}`.toLowerCase();
        projects.set(at, [...(projects.get(at) ?? []), item]);
      } else {
        refused.set(item.id, why);
      }
    }
    const known = yield* readInTurn({
      accounts: accountsOn,
      ask: readAs,
      groups: [...projects.values()].map((own) => ({
        host: own[0]?.host.toLowerCase() ?? "",
        items: own,
      })),
      late,
    });
    for (const id of known.unreached) {
      refused.set(id, OTHER_HOST);
    }
    const answer = inOrder(items, known, refused);
    yield* note({
      asked: items.length,
      found: answer.items.length,
      refused: answer.refused.length,
      unread: answer.unread.length,
    });
    return answer;
  })
);

// ── find ──

const foundIn = (fields: string) => `
    open: mergeRequests(sourceBranches: $branch, state: opened, sort: CREATED_DESC, first: 20) { pageInfo { hasNextPage } ${fields} }
    ended: mergeRequests(sourceBranches: $branch, sort: CREATED_DESC, first: 20) { pageInfo { hasNextPage } ${fields} }`;
const FIND = (
  fields: string
) => `query($project: ID!, $parent: ID!, $fork: Boolean!, $branch: [String!]) {
  own: project(fullPath: $project) {${foundIn(fields)}
  }
  parent: project(fullPath: $parent) @include(if: $fork) {${foundIn(fields)}
  }
}`;
const FoundList = maybe(
  Schema.Struct({
    nodes: maybe(Schema.Array(Schema.NullOr(Mr))),
    pageInfo: maybe(Schema.Struct({ hasNextPage: maybe(Schema.Boolean) })),
  })
);
const FoundIn = maybe(Schema.Struct({ ended: FoundList, open: FoundList }));
const FindAnswer = Schema.Struct({ own: FoundIn, parent: FoundIn });

const Project = Schema.Struct({
  default_branch: maybe(Schema.String),
  forked_from_project: maybe(
    Schema.Struct({ path_with_namespace: Schema.String })
  ),
  path_with_namespace: Schema.String,
});

const isBranch = Schema.is(Ref);

/** The merge requests of a branch, as one account sees them, and whether there may be more. */
const findAs = (account: string, scope: string, branch: string) =>
  Effect.gen(function* findOne() {
    // Refused when the account may not see it: that is no branch without merge requests.
    const project = yield* get(account, projectAt(scope), Project);
    if (project.default_branch === branch) {
      return { items: [], more: false };
    }
    const own = project.path_with_namespace;
    const parent = project.forked_from_project?.path_with_namespace;
    const {
      data: found,
      errors,
      withJobs,
    } = yield* ask(
      account,
      FIND,
      {
        branch: [branch],
        fork: parent !== undefined,
        parent: parent ?? own,
        project: own,
      },
      FindAnswer
    );
    if (!found.own) {
      return yield* unexpected(
        "GitLab does not show this project's merge requests"
      );
    }
    // Without its pipeline a merge request is still known. Any other failure may hide one.
    if (errors.some(({ path }) => !(path ?? []).includes("headPipeline"))) {
      return yield* unexpected("GitLab failed on the branch's merge requests");
    }
    const lists = [found.own, found.parent];
    // Another fork can have a branch of that name.
    const mrs = [
      ...lists.flatMap((list) => nodesOf(list?.open)),
      ...lists.flatMap((list) => nodesOf(list?.ended)),
    ].filter((mr) => mr.sourceProject?.fullPath === own);
    const items = new Map<string, FoundItem>();
    for (const mr of mrs) {
      const head = mr.diffHeadSha ?? undefined;
      const url = mr.webUrl ?? undefined;
      if (url !== undefined && !items.has(url)) {
        const item = { ...standingOf(mr, withJobs), url };
        items.set(url, head === undefined ? item : { ...item, head });
      }
    }
    return {
      items: [...items.values()].slice(0, FOUND),
      more:
        items.size > FOUND ||
        lists.some(
          (list) =>
            list?.open?.pageInfo?.hasNextPage === true ||
            list?.ended?.pageInfo?.hasNextPage === true
        ),
    };
  });

export const findLinkedItemsLive = implement(
  findLinkedItems,
  ({ branch, host, scope }) =>
    Effect.gen(function* find() {
      if (!isPath(scope) || !isBranch(branch)) {
        return { items: [] };
      }
      const found = yield* firstAnswer({
        accounts: accountsOn.pipe(Effect.map((on) => on(host))),
        ask: (account) => findAs(account, scope, branch),
        late,
      });
      const { items, more } = found ?? { items: [], more: false };
      yield* note({ found: items.length });
      return more ? { items, more: true as const } : { items };
    })
);
