// Who can use the parts of a project, changed once GitLab has them as the person read them.
import { given, wasNotSent } from "connect/service";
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
const PACKAGES = "package_registry";
/**
 * What GitLab has a part at; it leaves out those it does not know. Packages have an older switch beside
 * their level. Up to 19.4 that one alone counts, and from 19.5 on both have to be on, so off is what the
 * switch says, and a level of `disabled` beside a switch that is on may still let people in.
 */
const levelOf = (project: typeof Levels.Type, feature: Feature) => {
  const level = project[fieldOf(feature)];
  if (!Predicate.isString(level)) {
    return "not said";
  }
  if (feature === PACKAGES && project.packages_enabled === false) {
    return "disabled";
  }
  return feature === PACKAGES &&
    project.packages_enabled === true &&
    level === "disabled"
    ? "enabled"
    : level;
};
type Change = (typeof changeFeatures.input.Type)["changes"][number];
/** Whether GitLab has a part as the call wants it, packages by both their level and their switch. */
const isAsAsked = (project: typeof Levels.Type, { feature, to }: Change) =>
  project[fieldOf(feature)] === to &&
  (feature !== PACKAGES || project.packages_enabled === (to !== "disabled"));
/** What a change sends: GitLab keeps the level it is given beside the switch. */
const sentFor = ({
  feature,
  to,
}: Change): readonly (readonly [string, boolean | string])[] => [
  [fieldOf(feature), to],
  ...(feature === PACKAGES
    ? [["packages_enabled", to !== "disabled"] as const]
    : []),
];

/**
 * Whether packages were turned on, but at another level than asked for. Where the level was as asked
 * before, GitLab sees only the switch change and sets the level by who can open the project
 * (app/models/project.rb, `set_package_registry_access_level`), so it is sent once more by itself.
 */
const isLevelLost = (project: typeof Levels.Type, { feature, to }: Change) =>
  feature === PACKAGES &&
  to !== "disabled" &&
  project.packages_enabled === true &&
  project[fieldOf(feature)] !== to;

const NOT_CHANGED =
  "GitLab did not change them. Merge requests and CI/CD cannot be open to more people than the code: give those in the same call, or to close them before the code, and to open them after it. A website open to anybody can be forbidden by a group above the project or by an administrator.";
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
      if (changes.every((one) => isAsAsked(had, one))) {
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
      const send = (body: Readonly<Record<string, boolean | string>>) =>
        orLook(
          write(account, "PUT", at, Levels, body).pipe(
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
      const first = yield* send(
        Object.fromEntries<boolean | string>(changes.flatMap(sentFor))
      );
      const level = changes.find((one) => isLevelLost(first.has, one));
      // The first one went through, so a refusal of the second leaves what that has, and so does a second
      // one that certainly was not sent: that nothing was sent would be true of it alone.
      const { has, isAnswered } =
        level === undefined || !first.isAnswered
          ? first
          : yield* send({ [fieldOf(level.feature)]: level.to }).pipe(
              Effect.catchIf(
                (failure) =>
                  failure._tag === "ServiceRefused" || wasNotSent(failure),
                () => Effect.succeed(first)
              )
            );
      const levels = (of: typeof Levels.Type) =>
        changes.map(({ feature }) => ({
          access: levelOf(of, feature),
          feature,
        }));
      const other = changes.flatMap((one) =>
        isAsAsked(has, one) ? [] : [one.feature]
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
              : `GitLab ${isAnswered ? "took the call, and has" : "has"} ${other.join(", ")} otherwise than asked for.`,
        }),
      };
    })
);
