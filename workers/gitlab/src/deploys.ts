// Where a merge may deploy to, as the call carries it for the person to read: the environments that
// are up in the project. GitLab does not say which of them a pipeline of the target deploys to.
import { Effect, Schema } from "effect";

import { maybe, Project } from "./contracts.ts";
import { Rebases } from "./held.ts";
import { below, everyPage, projectAt } from "./requests.ts";

const Up = Schema.Struct({ name: Schema.String, tier: maybe(Schema.String) });
/** What GitLab takes an environment for, the one a person has to know of first. */
const TIERS = ["production", "staging", "testing", "development"];
const placeOf = (tier: string | null | undefined) => {
  const place = TIERS.indexOf(tier ?? "");
  return place === -1 ? TIERS.length : place;
};
/** GitLab shows those of one beginning as a folder, such as a review app for each branch. */
const folderOf = (name: string) =>
  name.includes("/") ? `${name.split("/")[0]}/*` : name;

/** Their names, each folder once, production first. */
const namesOf = (up: readonly (typeof Up.Type)[]) => {
  const first = new Map<string, number>();
  for (const { name, tier } of up) {
    const folder = folderOf(name);
    const before = first.get(folder) ?? TIERS.length;
    first.set(folder, Math.min(before, placeOf(tier)));
  }
  return [...first]
    .toSorted(
      ([one, place], [other, otherPlace]) =>
        place - otherPlace || (one < other ? -1 : 1)
    )
    .map(([name]) => name);
};
/** The names of those that are up; undefined when GitLab does not give them all. */
export const environmentsUp = (account: string | undefined, project: string) =>
  everyPage(account, below(projectAt(project), "/environments"), Up, {
    states: "available",
  }).pipe(
    Effect.option,
    Effect.map((found) =>
      found._tag === "None" || found.value.more
        ? undefined
        : namesOf(found.value.items)
    )
  );

/** What of a project decides how a merge goes. */
export const Merges = Schema.Struct({
  ...Rebases.fields,
  builds_access_level: maybe(Schema.String),
  path_with_namespace: maybe(Schema.String),
  squash_option: Project.fields.squash_option,
});
/** What a merge there may start, as a call says it: with CI/CD off there is nothing to deploy. */
export const startsBy = (
  { builds_access_level }: typeof Merges.Type,
  up: readonly string[] | undefined
) =>
  builds_access_level === "disabled"
    ? { ci_off: true as const, deploys_to: undefined }
    : { ci_off: undefined, deploys_to: up };
