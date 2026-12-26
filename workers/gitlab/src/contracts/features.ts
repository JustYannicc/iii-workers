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
  OUTSIDERS_READ,
  SITE_MAY_STAY,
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
      "What it is now, as gitlab::api::get of the project answers it in <feature>_access_level.",
  }),
  to: Access.annotate({
    description:
      "disabled: nobody, off. private: members only. enabled: whoever can open the project. public: anybody, also where the project is not open to them; only for pages and package_registry.",
  }),
});
type Change = typeof Change.Type;

/** How many people each lets in, the fewest first. */
const RANK = { anybody: 3, members: 1, nobody: 0, signed_in: 2 } as const;
type Who = keyof typeof RANK;
const WHO: Readonly<Record<Who, Phrase>> = {
  anybody: {
    brief: "anybody",
    full: "anybody, signed in or not,",
    small: "anybody",
  },
  members: { brief: "members", full: "members only", small: "members" },
  nobody: { brief: "nobody", full: "nobody" },
  signed_in: {
    brief: "all signed in",
    full: "everybody signed in",
    small: "all signed in",
  },
};
const OF_ENABLED: Readonly<Record<Visibility, Who>> = {
  internal: "signed_in",
  private: "members",
  public: "anybody",
};
/**
 * Who gets in to a part at a level, in a project of this visibility. Packages of a public project anybody
 * can read as long as they are on: app/models/project_feature.rb, `public_packages?`.
 */
const whoOf = (
  feature: Feature,
  access: Access,
  visibility: Visibility
): Who => {
  if (
    feature === "package_registry" &&
    visibility === "public" &&
    access !== "disabled"
  ) {
    return "anybody";
  }
  if (access === "enabled") {
    return OF_ENABLED[visibility];
  }
  return (
    { disabled: "nobody", private: "members", public: "anybody" } as const
  )[access];
};
const ALSO_PUBLIC: ReadonlySet<Feature> = new Set([
  "package_registry",
  "pages",
]);

/** What is wrong with one change, or undefined for none. */
const wrongOf = ({ feature, now, to }: Change, visibility: Visibility) => {
  if (!ALSO_PUBLIC.has(feature) && (to === "public" || now === "public")) {
    return `${feature} cannot be public, only pages and package_registry can: enabled is whoever can open the project`;
  }
  return whoOf(feature, to, visibility) === whoOf(feature, now, visibility)
    ? `${feature} from ${now} to ${to} changes nothing for anybody while the project is ${visibility}: leave it out`
    : undefined;
};

export const { contract: changeFeatures, describe: describeChangeFeatures } =
  asking({
    description:
      "Changes who can use parts of a project: issues, code, wiki, CI/CD, its website, packages and so on, or turns them off. What is in a part that is turned off or closed is kept, and is there again when it is opened. Merge requests and CI/CD cannot be open to more people than the code: change those in the same call. It is done only when the answer's changed is true.",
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
      const each = changes.map(({ feature, now, to }) => ({
        becomes: whoOf(feature, to, visibility_now),
        feature,
        was: whoOf(feature, now, visibility_now),
      }));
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
      const isCiOn = has(
        ({ feature, was }) => feature === "builds" && was === "nobody"
      );
      return fitted(
        (_, say) =>
          `Change who can use what in ${say(GITLAB)}${project} (${visibility_now}): ${said(say)}${ending(
            say,
            has(
              ({ becomes, feature, was }) =>
                feature !== "forking" &&
                RANK[becomes] > RANK.members &&
                RANK[becomes] > RANK[was]
            ) && OUTSIDERS_READ,
            has(
              ({ becomes, feature }) =>
                feature === "pages" &&
                becomes !== "nobody" &&
                becomes !== "anybody"
            ) && SITE_MAY_STAY,
            isCodeOff && GO_WITH_CODE,
            (isCodeOff ||
              has(
                ({ becomes, feature }) =>
                  feature === "builds" && becomes === "nobody"
              )) &&
              CI_OFF,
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
    shorter: () => "change fewer of them at once",
    wrong: ({ changes, visibility_now }) => {
      const names = changes.map(({ feature }) => feature);
      return new Set(names).size < names.length
        ? "each feature stands in changes once"
        : changes.map((one) => wrongOf(one, visibility_now)).find(isString);
    },
  });
