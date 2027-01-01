// The handlers: each is one request through connect, decoded with what Vercel answers and turned
// into the function's output. A query value left undefined is not sent.
import { Effect, Schema, Struct } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  Deployment,
  deploymentEvents,
  EnvVar,
  getDeployment,
  getProject,
  getUser,
  listDeployments,
  listEnv,
  listProjects,
  listTeams,
  Project,
  Team,
  User,
} from "./contracts.ts";
import type { Commit, BuildEvent } from "./contracts.ts";
import { vercel } from "./service.ts";

const PAGE = 20;
const LOG_LINES = 200;

/**
 * Which team a request is for. Vercel takes a team by id (`teamId`) or by slug; ids start with
 * `team_`, which a slug cannot. Without one, the key's own scope decides.
 */
const scope = (team: string | undefined) => {
  if (team === undefined) {
    return {};
  }
  return team.startsWith("team_") ? { teamId: team } : { slug: team };
};

/** Vercel's page marker: a time in milliseconds, or for projects a continuation token. */
const Pagination = Schema.Struct({
  next: Schema.NullOr(Schema.Union([Schema.String, Schema.Finite])),
});
const nextOf = ({ next }: typeof Pagination.Type) =>
  next === null ? null : String(next);

// A deployment as Vercel gives it: the commit is spread over `meta` under the git host's name
// (githubCommitSha, gitlabCommitRef…). Lists name the id `uid`.
const deploymentBase = {
  ...Struct.omit(Deployment.fields, ["commit", "id"]),
  meta: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
};
const RawDeployment = Schema.Struct({ ...deploymentBase, id: Schema.String });
const RawListedDeployment = Schema.Struct({
  ...deploymentBase,
  uid: Schema.String,
});

// githubCommitSha, gitlabCommitRef, bitbucketCommitMessage…: one per git host.
const COMMIT_FIELDS = [
  ["message", /^[A-Za-z]+CommitMessage$/u],
  ["ref", /^[A-Za-z]+CommitRef$/u],
  ["sha", /^[A-Za-z]+CommitSha$/u],
] as const;

const commitOf = (
  meta: Readonly<Record<string, unknown>>
): Commit | undefined => {
  const commit: { message?: string; ref?: string; sha?: string } = {};
  for (const [name, value] of Object.entries(meta)) {
    const field = COMMIT_FIELDS.find(([, pattern]) => pattern.test(name));
    if (field !== undefined && typeof value === "string" && value !== "") {
      commit[field[0]] = value;
    }
  }
  return Object.keys(commit).length === 0 ? undefined : commit;
};

const deploymentOf = ({
  meta,
  ...rest
}: typeof RawDeployment.Type): Deployment => {
  const commit = meta === undefined ? undefined : commitOf(meta);
  return commit === undefined ? rest : { ...rest, commit };
};

export const getUserLive = implement(getUser, ({ account }) =>
  vercel.send({ account, method: "GET", path: "/v2/user" }).pipe(
    vercel.as(Schema.Struct({ user: User })),
    Effect.map(({ user }) => user)
  )
);

export const listTeamsLive = implement(
  listTeams,
  ({ account, cursor, limit }) =>
    vercel
      .send({
        account,
        method: "GET",
        path: "/v2/teams",
        query: { limit: limit ?? PAGE, until: cursor },
      })
      .pipe(
        vercel.as(
          Schema.Struct({ pagination: Pagination, teams: Schema.Array(Team) })
        ),
        Effect.map(({ pagination, teams }) => ({
          next_cursor: nextOf(pagination),
          teams,
        }))
      )
);

export const listProjectsLive = implement(listProjects, (input) =>
  Effect.gen(function* listProjectsHandler() {
    const log = yield* EvlogLogger;
    const { account, cursor, limit, search, team } = input;
    const found = yield* vercel
      .send({
        account,
        method: "GET",
        path: "/v10/projects",
        query: { from: cursor, limit: limit ?? PAGE, search, ...scope(team) },
      })
      .pipe(
        vercel.as(
          Schema.Struct({
            pagination: Pagination,
            projects: Schema.Array(Project),
          })
        )
      );
    log.set({ vercel: { projects: found.projects.length, team } });
    return {
      next_cursor: nextOf(found.pagination),
      projects: found.projects,
    };
  })
);

export const getProjectLive = implement(
  getProject,
  ({ account, project, team }) =>
    Effect.gen(function* getProjectHandler() {
      const log = yield* EvlogLogger;
      log.set({ vercel: { project, team } });
      return yield* vercel
        .send({
          account,
          method: "GET",
          params: { project },
          path: "/v9/projects/{project}",
          query: scope(team),
        })
        .pipe(vercel.as(Project));
    })
);

export const listDeploymentsLive = implement(listDeployments, (input) =>
  Effect.gen(function* listDeploymentsHandler() {
    const log = yield* EvlogLogger;
    const { account, branch, cursor, limit, project, state, target, team } =
      input;
    const found = yield* vercel
      .send({
        account,
        method: "GET",
        path: "/v7/deployments",
        query: {
          branch,
          limit: limit ?? PAGE,
          projectId: project,
          state,
          target,
          until: cursor,
          ...scope(team),
        },
      })
      .pipe(
        vercel.as(
          Schema.Struct({
            deployments: Schema.Array(RawListedDeployment),
            pagination: Pagination,
          })
        )
      );
    log.set({
      vercel: { deployments: found.deployments.length, project, team },
    });
    return {
      deployments: found.deployments.map(({ uid, ...rest }) =>
        deploymentOf({ ...rest, id: uid })
      ),
      next_cursor: nextOf(found.pagination),
    };
  })
);

export const getDeploymentLive = implement(
  getDeployment,
  ({ account, deployment, team }) =>
    Effect.gen(function* getDeploymentHandler() {
      const log = yield* EvlogLogger;
      log.set({ vercel: { deployment, team } });
      const found = yield* vercel
        .send({
          account,
          method: "GET",
          params: { deployment },
          path: "/v13/deployments/{deployment}",
          query: scope(team),
        })
        .pipe(vercel.as(RawDeployment));
      log.set({ vercel: { state: found.readyState } });
      return deploymentOf(found);
    })
);

// A line of the build log comes flat, or with its text under `payload`; an alias-assigned event
// has `date` instead of `created`.
const RawEvent = Schema.Struct({
  created: Schema.optionalKey(Schema.Finite),
  date: Schema.optionalKey(Schema.Finite),
  level: Schema.optionalKey(Schema.String),
  payload: Schema.optionalKey(
    Schema.Struct({ text: Schema.optionalKey(Schema.String) })
  ),
  text: Schema.optionalKey(Schema.String),
  type: Schema.String,
});

const eventOf = ({
  created,
  date,
  payload,
  text,
  ...rest
}: typeof RawEvent.Type): BuildEvent => {
  const when = created ?? date;
  const line = text ?? payload?.text;
  return {
    ...rest,
    ...(when === undefined ? {} : { created: when }),
    ...(line === undefined ? {} : { text: line }),
  };
};

export const deploymentEventsLive = implement(deploymentEvents, (input) =>
  Effect.gen(function* deploymentEventsHandler() {
    const log = yield* EvlogLogger;
    const { account, deployment, limit, team } = input;
    const fromEnd = input.from !== "start";
    const found = yield* vercel
      .send({
        account,
        method: "GET",
        params: { deployment },
        path: "/v3/deployments/{deployment}/events",
        query: {
          direction: fromEnd ? "backward" : "forward",
          // Without it Vercel may hold the answer open and stream new lines as they come.
          follow: 0,
          limit: limit ?? LOG_LINES,
          ...scope(team),
        },
      })
      .pipe(vercel.as(Schema.Array(RawEvent)));
    log.set({ vercel: { deployment, events: found.length, team } });
    const events = found.map(eventOf);
    // Read from the end, Vercel gives the newest line first; a log reads oldest first.
    const more = events.length >= (limit ?? LOG_LINES);
    const result = { events: fromEnd ? events.toReversed() : events, more };
    if (!more) {
      return result;
    }
    const boundary = events.at(-1)?.created;
    const more_direction = fromEnd ? ("earlier" as const) : ("later" as const);
    return boundary === undefined
      ? { ...result, more_direction }
      : { ...result, boundary, more_direction };
  })
);

// One variable as Vercel lists it: `target` is one environment or several. `value` is never
// read; connect withholds it before the answer leaves it.
const RawEnvVar = Schema.Struct({
  ...Struct.omit(EnvVar.fields, ["target"]),
  target: Schema.optionalKey(
    Schema.Union([Schema.String, Schema.Array(Schema.String)])
  ),
});

const envOf = ({ target, ...rest }: typeof RawEnvVar.Type): EnvVar => ({
  ...rest,
  target: [target ?? []].flat(),
});

export const listEnvLive = implement(listEnv, ({ account, project, team }) =>
  Effect.gen(function* listEnvHandler() {
    const log = yield* EvlogLogger;
    const found = yield* vercel
      .send({
        account,
        method: "GET",
        params: { project },
        path: "/v10/projects/{project}/env",
        query: scope(team),
      })
      .pipe(
        vercel.as(
          // A project with one variable may answer with the variable itself.
          Schema.Union([
            Schema.Struct({
              envs: Schema.Array(RawEnvVar),
              hiddenProductionEnvCount: Schema.optionalKey(Schema.Int),
            }),
            RawEnvVar,
          ])
        )
      );
    if (!("envs" in found)) {
      log.set({ vercel: { env: 1, project, team } });
      return { env: [envOf(found)] };
    }
    const { envs, hiddenProductionEnvCount: hidden } = found;
    log.set({ vercel: { env: envs.length, project, team } });
    return {
      env: envs.map(envOf),
      ...(hidden === undefined ? {} : { hiddenProductionEnvCount: hidden }),
    };
  })
);
