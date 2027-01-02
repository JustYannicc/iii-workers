/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Who can use the parts of a project: its issues, code, wiki, CI/CD, website and so on. What each level
// means depends on who can open the project, so a call says that too, and the person reads people, not
// levels.
import { Schema } from "effect";
import { isString } from "effect/Predicate";

import {
  CI_OFF,
  CI_ON,
  GO_WITH_CODE,
  JOB_LOGS,
  OUTSIDERS_READ,
  PIPELINES_SHOW,
  SITE_MAY_BE_OPEN,
} from "../phrases.ts";
import { ending, GITLAB, MAY_RUN } from "../said.ts";
import { fitted } from "../words.ts";
import type { Phrase, Say } from "../words.ts";
import { asking, AskFailure } from "./asking.ts";
import { account, NamedProject, optional } from "./shapes.ts";

/** Each part by GitLab's own name for it, and how the person reads it. */
const PARTS = {
  analytics: "analytics",
  builds: "CI/CD",
  container_registry: "container images",
  environments: "environments",
  feature_flags: "feature flags",
  forking: "forking",
  infrastructure: "infrastructure",
  issues: "issues",
  merge_requests: "merge requests",
  monitor: "monitoring",
  package_registry: "packages",
  pages: "website",
  releases: "releases",
  repository: "code",
  security_and_compliance: "security",
  snippets: "snippets",
  wiki: "wiki",
} as const;
export const Feature = Schema.Literals([
  "analytics",
  "builds",
  "container_registry",
  "environments",
  "feature_flags",
  "forking",
  "infrastructure",
  "issues",
  "merge_requests",
  "monitor",
  "package_registry",
  "pages",
  "releases",
  "repository",
  "security_and_compliance",
  "snippets",
  "wiki",
]);
export type Feature = typeof Feature.Type;
const Access = Schema.Literals(["disabled", "private", "enabled", "public"]);
type Access = typeof Access.Type;
export const Visibility = Schema.Literals(["private", "internal", "public"]);
type Visibility = typeof Visibility.Type;

export const FeatureAccess = Schema.Struct({
  access: Schema.String,
  feature: Feature,
});
const Change = Schema.Struct({
  feature: Feature.annotate({
    description:
      "GitLab's name for it, without the _access_level behind it. builds is CI/CD, pages the website, repository the code.",
  }),
  now: Access.annotate({
    description:
      "What it is now, as gitlab::api::get of the project answers it in <feature>_access_level. package_registry is disabled too when packages_enabled is false, and enabled when that is true and the level says disabled.",
  }),
  to: Access.annotate({
    description:
      "disabled: nobody, off. private: members only, and for merge_requests, container_registry and environments those from Reporter on; for package_registry the same people as enabled. enabled: whoever can open the project; feature_flags, infrastructure, monitor and security_and_compliance stay with the members, and forking needs an account. public: anybody, also where the project is not open to them; only for pages and package_registry. A website is private, not enabled, in a private project, and enabled, not public, in a public one.",
  }),
});
type Change = typeof Change.Type;

/** How many people each lets in, the fewest first. */
const RANK = {
  anybody: 5,
  members: 3,
  nobody: 0,
  planners: 2,
  reporters: 1,
  signed_in: 4,
} as const;
type Who = keyof typeof RANK;
const WHO: Readonly<Record<Who, Phrase>> = {
  anybody: {
    brief: "anybody",
    full: "anybody, signed in or not,",
    small: "anybody",
  },
  members: { brief: "members", full: "members only", small: "members" },
  nobody: { brief: "nobody", full: "nobody" },
  planners: {
    brief: "Planners+",
    full: "members from Planner on",
    small: "Planners+",
  },
  reporters: {
    brief: "Reporters+",
    full: "members from Reporter on",
    small: "Reporters+",
  },
  signed_in: {
    brief: "all signed in",
    full: "everybody signed in",
    small: "all signed in",
  },
};
/** Parts no role outside the project has a right to: config/authz/roles/public_*.yml. */
const INSIDE: ReadonlySet<Feature> = new Set([
  "feature_flags",
  "infrastructure",
  "monitor",
  "security_and_compliance",
]);
/** Parts that `private` keeps to Reporters and up: `PRIVATE_FEATURES_MIN_ACCESS_LEVEL`, project_feature.rb. */
const FROM_REPORTER: ReadonlySet<Feature> = new Set([
  "container_registry",
  "environments",
  "merge_requests",
]);
const PACKAGES = "package_registry";
/** Whom `enabled` lets in: whoever can open the project, as far as the part is for them. */
const ofEnabled = (feature: Feature, visibility: Visibility): Who => {
  if (visibility === "private") {
    // By their role: a Planner reads merge requests, and none of the others.
    if (feature === "merge_requests") {
      return "planners";
    }
    return FROM_REPORTER.has(feature) || feature === PACKAGES
      ? "reporters"
      : "members";
  }
  if (INSIDE.has(feature)) {
    return "members";
  }
  // A fork is made in somebody's own namespace, so it needs an account.
  return visibility === "internal" || feature === "forking"
    ? "signed_in"
    : "anybody";
};
/**
 * Who gets in to a part at a level, in a project of this visibility. Packages are off, on, or anybody's:
 * GitLab holds their `private` against no role, only against CI job tokens (project_policy.rb,
 * `private_package_registry`), so it lets in whom `enabled` does.
 */
export const whoOf = (
  feature: Feature,
  access: Access,
  visibility: Visibility
): Who => {
  if (access === "disabled") {
    return "nobody";
  }
  if (access === "public") {
    return "anybody";
  }
  if (access === "enabled" || feature === PACKAGES) {
    return ofEnabled(feature, visibility);
  }
  return FROM_REPORTER.has(feature) ? "reporters" : "members";
};
const ALSO_PUBLIC: ReadonlySet<Feature> = new Set([PACKAGES, "pages"]);
/** The level of a website GitLab does not take, and the one that means the same there. */
const NO_SITE: Readonly<
  Record<Visibility, readonly [not: Access, but: Access] | undefined>
> = {
  internal: undefined,
  private: ["enabled", "private"],
  public: ["public", "enabled"],
};

/** What is wrong with one change, or undefined for none. */
const wrongOf = ({ feature, now, to }: Change, visibility: Visibility) => {
  if (!ALSO_PUBLIC.has(feature) && (to === "public" || now === "public")) {
    return `${feature} cannot be public, only pages and package_registry can: enabled is whoever can open the project`;
  }
  const site = feature === "pages" ? NO_SITE[visibility] : undefined;
  if (site?.[0] === to) {
    return `GitLab takes no website at ${to} in a ${visibility} project: give ${site[1]}, which lets in the same people`;
  }
  return whoOf(feature, to, visibility) === whoOf(feature, now, visibility)
    ? `${feature} from ${now} to ${to} changes nothing for anybody while the project is ${visibility}: leave it out${feature === PACKAGES ? ". Where packages are off all the same, turn them off first (disabled), then on" : ""}`
    : undefined;
};

export const { contract: changeFeatures, describe: describeChangeFeatures } =
  asking({
    title: "Turn a project's features on or off",
    description:
      "Changes who can use parts of a project: issues, code, wiki, CI/CD, its website, packages and so on, or turns them off. What is in a part that is turned off or closed is kept, and is there again when it is opened. Merge requests and CI/CD cannot be open to more people than the code: change those in the same call, or where one has no room, to close them before the code, and to open them after it. It is done only when the answer's changed is true.",
    error: AskFailure,
    id: "gitlab::project::change-features",
    input: Schema.Struct({
      account,
      changes: Schema.NonEmptyArray(Change).annotate({
        description: "Each part that changes, once.",
      }),
      project: NamedProject,
      visibility_now: Visibility.annotate({
        description:
          "Who can open the project (visibility of gitlab::repo::view). It says whom enabled lets in. The person reads it, and nothing changes when it is otherwise.",
      }),
    }),
    line: ({ account: as, changes, project, visibility_now }) => {
      // What opens stands first, whatever order the call has: it is what cannot be called back.
      const each = changes
        .map(({ feature, now, to }) => {
          const becomes = whoOf(feature, to, visibility_now);
          const was = whoOf(feature, now, visibility_now);
          return { becomes, feature, opens: RANK[becomes] > RANK[was], was };
        })
        .toSorted((one, other) => Number(other.opens) - Number(one.opens));
      const has = (holds: (one: (typeof each)[number]) => boolean) =>
        each.some(holds);
      const said = (say: Say) =>
        each
          .map(({ becomes, feature, was }) => {
            const to = say(WHO[becomes]);
            const from = say(WHO[was]).replace(/,$/u, "");
            const short = `${PARTS[feature]}: ${to} (was ${from})`;
            return say({
              brief: `${PARTS[feature]}: ${to} (WAS ${from})`,
              full: `${PARTS[feature]} for ${to} instead of ${from}`,
              small: short,
            });
          })
          .join(say({ brief: ", ", full: "; ", small: ", " }));
      const isCodeOff = has(
        ({ becomes, feature }) =>
          feature === "repository" && becomes === "nobody"
      );
      const isCiOff = has(
        ({ becomes, feature }) => feature === "builds" && becomes === "nobody"
      );
      const opensOutside = ({ becomes, opens }: (typeof each)[number]) =>
        opens && RANK[becomes] > RANK.members;
      const isCiOn = has(
        ({ feature, was }) => feature === "builds" && was === "nobody"
      );
      return fitted(
        (_, say) =>
          `Change who can use what in ${say(GITLAB)}${project} (${visibility_now}): ${said(say)}${ending(
            say,
            has((one) => one.feature !== "forking" && opensOutside(one)) &&
              OUTSIDERS_READ,
            has((one) => one.feature === "builds" && opensOutside(one)) &&
              JOB_LOGS,
            has(
              ({ becomes, feature }) =>
                feature === "pages" &&
                becomes !== "nobody" &&
                becomes !== "anybody"
            ) && SITE_MAY_BE_OPEN,
            isCodeOff && GO_WITH_CODE,
            (isCodeOff || isCiOff) && CI_OFF,
            isCiOff && !isCodeOff && PIPELINES_SHOW,
            isCiOn && CI_ON,
            isCiOn && MAY_RUN
          )}`,
        as
      );
    },
    output: Schema.Struct({
      before: Schema.Array(FeatureAccess).annotate({
        description: "What they were.",
      }),
      changed: Schema.Boolean.annotate({
        description: "Whether GitLab has all of them as asked.",
      }),
      features: Schema.Array(FeatureAccess).annotate({
        description: "What GitLab has now.",
      }),
      look_at: optional(
        Schema.String,
        "What to know, in words, when GitLab did not say that it finished."
      ),
      why_not: optional(
        Schema.String,
        "What is otherwise, in words, when something is."
      ),
    }),
    shorter: () =>
      "change fewer of them at once. To close, merge requests and CI/CD first and the code after; to open, the code first",
    wrong: ({ changes, visibility_now }) => {
      const names = changes.map(({ feature }) => feature);
      return new Set(names).size < names.length
        ? "each feature stands in changes once"
        : changes.map((one) => wrongOf(one, visibility_now)).find(isString);
    },
  });
