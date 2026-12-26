// Who can use the parts of a project, changed once GitLab has them as the person read them.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import * as Predicate from "effect/Predicate";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { isSameAddress, nothingDone } from "./addresses.ts";
import { changeFeatures } from "./contracts.ts";
import type { Feature } from "./contracts.ts";
import { heldTo } from "./held.ts";
import { get, projectAt, reworded, write } from "./requests.ts";
import { note, service } from "./service.ts";
import { orLook } from "./unsure.ts";

/** A project with whatever else GitLab says of it, the level of each part among that. */
const Levels = Schema.StructWithRest(
  Schema.Struct({
    id: Schema.Int,
    path_with_namespace: Schema.String,
    visibility: Schema.String,
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
);
const fieldOf = (feature: Feature) => `${feature}_access_level`;
/** What GitLab has a part at; it leaves out those it does not know. */
const levelOf = (project: typeof Levels.Type, feature: Feature) => {
  const level = project[fieldOf(feature)];
  return Predicate.isString(level) ? level : "not said";
};

const NOT_CHANGED =
  "GitLab did not change them. Merge requests and CI/CD cannot be open to more people than the code: give those in the same call. A website open to anybody can be forbidden by a group above the project or by an administrator.";
/** What GitLab answers a change with that it does not make. */
const INVALID = new Set([400, 422]);

export const changeFeaturesLive = implement(
  changeFeatures,
  ({ changes, project, visibility_now, ...input }) =>
    Effect.gen(function* change() {
      yield* requirePersonApproval(changeFeatures);
      yield* note({
        features: changes.map(({ feature }) => feature).join(","),
        project,
      });
      // By its name from here on: the default account can be another one a moment later.
      const { account } = yield* service.find(input.account);
      const had = yield* get(account, projectAt(project), Levels);
      if (changes.every(({ feature, to }) => levelOf(had, feature) === to)) {
        return yield* nothingDone(
          `${had.path_with_namespace} has all of that already, and nothing was sent now.`
        );
      }
      yield* heldTo(
        "project",
        isSameAddress(had.path_with_namespace, project) &&
          changes.every(({ feature, now }) => levelOf(had, feature) === now)
      );
      yield* heldTo(
        "project",
        had.visibility === visibility_now,
        "other_audience"
      );
      const at = projectAt(String(had.id));
      const { has, isAnswered } = yield* orLook(
        write(
          account,
          "PUT",
          at,
          Levels,
          Object.fromEntries(
            changes.map(({ feature, to }) => [fieldOf(feature), to])
          )
        ).pipe(
          Effect.catchTag("ServiceRefused", (refused) =>
            Effect.fail(
              INVALID.has(refused.status)
                ? reworded(refused, NOT_CHANGED)
                : refused
            )
          )
        ),
        get(account, at, Levels),
        `who can use what in project ${had.id}`
      );
      const levels = (of: typeof Levels.Type) =>
        changes.map(({ feature }) => ({
          access: levelOf(of, feature),
          feature,
        }));
      const other = changes.flatMap(({ feature, to }) =>
        levelOf(has, feature) === to ? [] : [feature]
      );
      return {
        before: levels(had),
        changed: other.length === 0,
        features: levels(has),
        ...given({
          look_at: isAnswered
            ? undefined
            : "GitLab did not say that it finished: features is what it has now.",
          why_not:
            other.length === 0
              ? undefined
              : `GitLab took the call, and has ${other.join(", ")} otherwise than asked for.`,
        }),
      };
    })
);
