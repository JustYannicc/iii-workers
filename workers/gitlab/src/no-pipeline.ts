// Where a change can start nothing: no pipeline can run, and nobody pulls from the project. What a job
// does nobody can see from outside, since a plain script can deploy, so it is enough that there may be one.
import { Effect, Schema } from "effect";

import { maybe } from "./contracts.ts";
import {
  AT_ONCE,
  empty,
  Mr,
  noneMerges,
  orUnknown,
  wholeList,
  WithId,
} from "./own.ts";
import type { Condition, Own } from "./own.ts";
import { below, get, projectAt } from "./requests.ts";

/** A branch as a ref, also where a tag has its name. */
export const branchAt = (name: string) => `refs/heads/${name}`;

/** The configuration of a project that names no other. */
export const CI_FILE = ".gitlab-ci.yml";
/**
 * Nothing says what a pipeline runs there: no file at the top of the repository, where the project names
 * no other, and no Auto DevOps. An empty list of files says nothing.
 */
const hasNoCi = (own: Own, ref: string) => {
  const { auto_devops_enabled, ci_config_path } = own.place;
  return auto_devops_enabled !== false ||
    ci_config_path === undefined ||
    !["", CI_FILE].includes(ci_config_path ?? "")
    ? Effect.succeed(false)
    : wholeList(
        own,
        "/repository/tree",
        Schema.Struct({ name: Schema.String }),
        { ref }
      ).pipe(
        Effect.map(
          (files) =>
            files !== undefined &&
            files.length > 0 &&
            files.every(({ name }) => name !== CI_FILE)
        )
      );
};

/**
 * Whether no pipeline ever ran in the project, on any ref: one of a policy needs no configuration, and
 * runs for a merge request under a ref of its own.
 * https://docs.gitlab.com/user/application_security/policies/pipeline_execution_policies/
 */
const noneRan = ({ account, id }: Own) =>
  get(account, below(projectAt(id), "/pipelines"), Schema.Array(WithId), {
    per_page: 1,
  }).pipe(
    Effect.map((pipelines) => pipelines.length === 0),
    orUnknown
  );

/**
 * No pipeline can start: CI/CD is off in the project, or none of these refs has a configuration and no
 * pipeline ever ran. A new branch has what it starts from; without `refs` GitLab does not say all of them.
 */
const noPipeline = (own: Own, refs: readonly string[] | undefined) =>
  own.place.builds_access_level === "disabled"
    ? Effect.succeed(undefined)
    : Effect.all(
        [noneRan(own), ...(refs ?? []).map((ref) => hasNoCi(own, ref))],
        { concurrency: AT_ONCE }
      ).pipe(
        Effect.map((holds) =>
          refs !== undefined && holds.every((one) => one === true)
            ? undefined
            : "a pipeline may run, and nobody can see here what its jobs do: CI/CD is on in this project, and it has a configuration, Auto DevOps or a pipeline that ran before, or GitLab does not say"
        )
      );

/** The most branches whose files are looked at. */
const LOOKED = 20;
/**
 * For what changes only how a pipeline of these branches is trusted: none can run there, nor on the default
 * branch, which a later one mostly starts from. With more branches than are looked at, one may.
 */
export const noneRunsOn =
  (isOne: (branch: string) => boolean): Condition =>
  (own) =>
    own.place.builds_access_level === "disabled"
      ? Effect.succeed(undefined)
      : wholeList(
          own,
          "/repository/branches",
          Schema.Struct({ name: Schema.String })
        ).pipe(
          Effect.flatMap((branches) => {
            const main = own.place.default_branch ?? undefined;
            const names = new Set(
              branches?.flatMap(({ name }) => (isOne(name) ? [name] : []))
            );
            if (names.size > LOOKED) {
              return Effect.succeed(
                `more than ${LOOKED} branches match, and no more are looked at for whether a pipeline may run`
              );
            }
            return noPipeline(
              own,
              branches === undefined || main === undefined
                ? undefined
                : [...names.add(main)].map(branchAt)
            );
          })
        );

/** No fork, where a pipeline of its own could run, and whose list a merge request from here would stand in. */
const noFork: Condition = ({ place }) =>
  Effect.succeed(
    place.forks_count === 0 ? undefined : "this project may have a fork"
  );

/**
 * Nobody is known to pull from the project. Whoever does it by a token of a person's own stands in no list
 * (README, "What the worker cannot see"). A deploy token that is revoked or has expired does not count.
 * https://docs.gitlab.com/user/project/deploy_keys/, https://docs.gitlab.com/user/project/deploy_tokens/
 * and https://docs.gitlab.com/user/clusters/agent/gitops/
 */
const NOBODY_PULLS: readonly Condition[] = [
  noFork,
  empty(
    "/deploy_keys",
    "this project may have a deploy key, by which a server can pull and deploy it"
  ),
  empty(
    "/deploy_tokens",
    "this project may have a deploy token, by which a server can pull and deploy it",
    { active: true }
  ),
  empty(
    "/cluster_agents",
    "this project may have an agent for Kubernetes, which can deploy what is pushed"
  ),
];

type Asked = ReturnType<Condition>;
/** For a change of a merge request, which pushes nothing: no pipeline can start with what is at these refs. */
export const startsNothing = (
  refsOf: (
    own: Own
  ) => Effect.Effect<
    readonly string[],
    Effect.Error<Asked>,
    Effect.Services<Asked>
  >
): readonly Condition[] => [
  (own) => refsOf(own).pipe(Effect.flatMap((refs) => noPipeline(own, refs))),
  ...NOBODY_PULLS,
];

const Open = Schema.Struct({
  ...Mr.fields,
  source_branch: maybe(Schema.String),
  target_branch: maybe(Schema.String),
});
/**
 * For what pushes to `branch`: no pipeline can start with what is at `refs`, nor at the target of any open
 * merge request from that branch. GitLab looks at each of those after a push, and one with merged results
 * runs what its target says; a merge request can outlive its branch, so a new one of that name has them
 * too. It also looks at every one from or into the branch that is set to merge by itself, and does not say
 * which wait for it, so none in the project may be.
 * https://docs.gitlab.com/ci/pipelines/merged_results_pipelines/
 */
export const pushStartsNothing = (
  branch: string,
  ...refs: readonly string[]
): readonly Condition[] => [
  (own) =>
    wholeList(own, "/merge_requests", Open, { state: "opened" }).pipe(
      Effect.flatMap((open) => {
        const why = noneMerges(open);
        if (why !== undefined) {
          return Effect.succeed(why);
        }
        const theirs = (open ?? []).filter(
          ({ source_branch }) => (source_branch ?? branch) === branch
        );
        const targets = theirs.flatMap(
          ({ target_branch }) => target_branch ?? []
        );
        return noPipeline(
          own,
          targets.length === theirs.length
            ? [...new Set([...refs, ...targets.map(branchAt)])]
            : undefined
        );
      })
    ),
  ...NOBODY_PULLS,
];
