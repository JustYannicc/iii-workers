// Who can use the parts of a project, changed: whom each level lets in, what is held to and what is said.
import assert from "node:assert/strict";

import { ServiceUnavailable } from "connect/service";
import { refusedWith, wentTo } from "connect/testing";
import type { Answer } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  changeFeatures,
  describeChangeFeatures,
  NotWhatWasApproved,
} from "../src/contracts.ts";
import { fromSession, gate, gitlab, project, SESSION } from "./fixtures.ts";
import { says } from "./own-world.ts";

type Input = Omit<typeof changeFeatures.input.Type, "project">;
type Level = Input["changes"][number]["to"];
type Has = Readonly<Record<string, boolean | string | null | undefined>>;
const HAS = {
  builds_access_level: "enabled",
  issues_access_level: "private",
  pages_access_level: "private",
  repository_access_level: "enabled",
  visibility: "public",
  wiki_access_level: "disabled",
};
const OPENS: Input = {
  changes: [{ feature: "issues", now: "private", to: "enabled" }],
  visibility_now: "public",
};
const AWAY: Answer = { body: {}, status: 503 };
interface World {
  readonly answer?: Answer | ServiceUnavailable;
  readonly has?: Has;
  /** What GitLab has once the change was sent. */
  readonly later?: Answer;
}
const change = async (
  asked: Input,
  { answer, has = HAS, later = AWAY }: World = {}
) => {
  const input = { ...asked, project: "team/engine" };
  const becomes = Object.fromEntries(
    asked.changes.map(({ feature, to }) => [`${feature}_access_level`, to])
  );
  gate.clear();
  gate.allow(changeFeatures, input, SESSION);
  let isSent = false;
  const { run, sent } = gitlab(({ method }) => {
    if (method !== "GET") {
      isSent = true;
      return answer ?? says({ ...project, ...has, ...becomes });
    }
    return isSent ? later : says({ ...project, ...has });
  });
  const result = await run(call(changeFeatures, input, fromSession));
  return {
    result,
    sent,
    writes: sent.filter(({ method }) => method !== "GET"),
  };
};

test("only what changes is sent, by the project's number", async () => {
  const { result, sent, writes } = await change({
    changes: [
      { feature: "issues", now: "private", to: "enabled" },
      { feature: "wiki", now: "disabled", to: "private" },
    ],
    visibility_now: "public",
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    before: [
      { access: "private", feature: "issues" },
      { access: "disabled", feature: "wiki" },
    ],
    changed: true,
    features: [
      { access: "enabled", feature: "issues" },
      { access: "private", feature: "wiki" },
    ],
  });
  assert.deepEqual(sent.map(wentTo), [
    "GET /api/v4/projects/team%2Fengine",
    "PUT /api/v4/projects/42",
  ]);
  assert.deepEqual(writes[0]?.body, {
    issues_access_level: "enabled",
    wiki_access_level: "private",
  });
});

const OTHERWISE: readonly (readonly [string, Has])[] = [
  ["the part is at another level", { issues_access_level: "disabled" }],
  ["GitLab does not say its level", { issues_access_level: undefined }],
  ["others can open the project", { visibility: "internal" }],
  ["the project was moved", { path_with_namespace: "team/motor" }],
];
test.each(OTHERWISE)("nothing changes when %s", async (_, has) => {
  const { result, writes } = await change(OPENS, { has: { ...HAS, ...has } });
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof NotWhatWasApproved);
  assert.deepEqual(writes, []);
});
test("asked for once more, what it has already is not sent again", async () => {
  const { result, writes } = await change(OPENS, {
    has: { ...HAS, issues_access_level: "enabled" },
  });
  assert.ok(result._tag === "Failure");
  assert.equal(refusedWith(result.failure)?.status, 409);
  assert.deepEqual(writes, []);
});

test("what GitLab leaves as it was is not said to be changed", async () => {
  const { result } = await change(OPENS, {
    answer: says({ ...project, ...HAS }),
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.changed, false);
  assert.match(result.success.why_not ?? "", /has issues otherwise/u);
});
test("a change GitLab turns down says what may be in the way", async () => {
  const { result } = await change(OPENS, {
    answer: { body: { message: "words of the service" }, status: 400 },
  });
  assert.ok(result._tag === "Failure");
  assert.equal(refusedWith(result.failure)?.status, 400);
  const said = JSON.stringify(result.failure);
  assert.match(said, /more people than the code/u);
  assert.doesNotMatch(said, /words of the service/u);
});
test("when GitLab does not answer the change, the project is looked at", async () => {
  const made = await change(OPENS, {
    answer: AWAY,
    later: says({ ...project, ...HAS, issues_access_level: "enabled" }),
  });
  assert.ok(made.result._tag === "Success", JSON.stringify(made.result));
  assert.equal(made.result.success.changed, true);
  assert.match(
    made.result.success.look_at ?? "",
    /did not say that it finished/u
  );
  const unknown = await change(OPENS, { answer: AWAY });
  assert.ok(unknown.result._tag === "Failure");
  assert.match(
    JSON.stringify(unknown.result.failure),
    /may have been changed/u
  );
});

const line = (
  visibility_now: Input["visibility_now"],
  ...changes: Input["changes"]
) =>
  describeChangeFeatures.line({
    account: "work",
    changes,
    project: "team/engine",
    visibility_now,
  });
const WHOM = [
  [
    "private",
    "wiki",
    "disabled",
    "enabled",
    /wiki for members only instead of nobody/u,
  ],
  [
    "internal",
    "wiki",
    "private",
    "enabled",
    /wiki for everybody signed in instead of members only/u,
  ],
  [
    "public",
    "wiki",
    "private",
    "enabled",
    /wiki for anybody, signed in or not, instead of members only/u,
  ],
  [
    "private",
    "pages",
    "private",
    "public",
    /website for anybody, signed in or not, instead of members only/u,
  ],
  [
    "public",
    "issues",
    "enabled",
    "disabled",
    /issues for nobody instead of anybody, signed in or not/u,
  ],
] as const;
test.each(WHOM)(
  "in a %s project %s from %s to %s is said by whom it lets in",
  (visibility, feature, now, to, said) => {
    assert.match(line(visibility, { feature, now, to }), said);
  }
);
const BRINGS = [
  [
    "opening it to outsiders",
    "public",
    "wiki",
    "private",
    "enabled",
    /outside the project can then read/u,
  ],
  [
    "a website for anybody",
    "private",
    "pages",
    "private",
    "public",
    /outside the project can then read/u,
  ],
  [
    "the code turned off",
    "private",
    "repository",
    "enabled",
    "disabled",
    /Merge requests and CI\/CD are off with the code, packages and container images are not\. No pipeline/u,
  ],
  [
    "CI/CD turned off",
    "private",
    "builds",
    "enabled",
    "disabled",
    /No pipeline/u,
  ],
  [
    "CI/CD turned on",
    "private",
    "builds",
    "disabled",
    "enabled",
    /start pipelines again\. May deploy/u,
  ],
  [
    "a website closed",
    "public",
    "pages",
    "enabled",
    "private",
    /open to anybody if this GitLab has no access control/u,
  ],
] as const;
test.each(BRINGS)(
  "%s says what it brings",
  (_, visibility, feature, now, to, said) => {
    assert.match(line(visibility, { feature, now, to }), said);
  }
);
const SAYS_NOTHING = [
  ["members", "private", "wiki", "disabled", "enabled"],
  ["whoever could already", "public", "forking", "private", "enabled"],
] as const;
test.each(SAYS_NOTHING)(
  "opening to %s shows outsiders nothing",
  (_, visibility, feature, now, to) => {
    assert.doesNotMatch(line(visibility, { feature, now, to }), /outside/iu);
  }
);

const WRONG = [
  [
    "private",
    "wiki",
    "private",
    "enabled",
    /changes nothing for anybody while the project is private/u,
  ],
  ["public", "wiki", "private", "public", /wiki cannot be public/u],
  ["public", "wiki", "public", "private", /wiki cannot be public/u],
] as const;
test.each(WRONG)(
  "in a %s project %s from %s to %s is refused",
  (visibility, feature, now, to, why) => {
    const said = line(visibility, { feature, now, to });
    assert.match(said, /^This will be refused: /u);
    assert.match(said, why);
  }
);
test("each part stands in a call once, and a call has one at least", () => {
  const off = { feature: "wiki", now: "enabled", to: "disabled" } as const;
  const on = { feature: "wiki", now: "enabled", to: "private" } as const;
  assert.match(line("public", off, on), /each feature stands in changes once/u);
  assert.ok(
    !Schema.is(changeFeatures.input)({
      changes: [],
      project: "team/engine",
      visibility_now: "public",
    })
  );
});
test("several at once say each in few words", () => {
  const said = line(
    "internal",
    { feature: "issues", now: "private", to: "enabled" },
    { feature: "wiki", now: "disabled", to: "enabled" },
    { feature: "merge_requests", now: "private", to: "enabled" }
  );
  assert.match(
    said,
    /issues: all signed in \(was members\), wiki: all signed in \(was nobody\), merge requests: all signed in \(was Reporters\+\)/u
  );
  assert.match(said, /People outside the project can then read/u);
});
test("packages of a public project are anybody's while they are on", () => {
  const packages = { feature: "package_registry", now: "enabled" } as const;
  assert.match(
    line("public", { ...packages, to: "private" }),
    /changes nothing for anybody while the project is public/u
  );
  assert.match(
    line("public", { ...packages, to: "disabled" }),
    /packages for nobody instead of anybody/u
  );
});

const off = {
  changes: [{ feature: "package_registry", now: "enabled", to: "disabled" }],
  visibility_now: "public",
} satisfies Input;
const PACKAGES = {
  ...HAS,
  package_registry_access_level: "enabled",
  packages_enabled: true,
};
test("packages are turned off by both of their switches", async () => {
  const both = await change(off, {
    answer: says({
      ...project,
      ...PACKAGES,
      package_registry_access_level: "disabled",
      packages_enabled: false,
    }),
    has: PACKAGES,
  });
  assert.ok(both.result._tag === "Success", JSON.stringify(both.result));
  assert.equal(both.result.success.changed, true);
  assert.deepEqual(both.writes[0]?.body, {
    package_registry_access_level: "disabled",
    packages_enabled: false,
  });
  // One of them alone may leave them open, or closed, by GitLab's version.
  const one = await change(off, {
    answer: says({
      ...project,
      ...PACKAGES,
      package_registry_access_level: "disabled",
    }),
    has: PACKAGES,
  });
  assert.ok(one.result._tag === "Success");
  assert.equal(one.result.success.changed, false);
  assert.match(one.result.success.why_not ?? "", /has package_registry other/u);
});
const isPackages = Schema.is(
  Schema.Struct({
    package_registry_access_level: Schema.String,
    packages_enabled: Schema.optionalKey(Schema.Boolean),
  })
);
/** What GitLab makes of a change of packages: app/models/project.rb, `set_package_registry_access_level`. */
const packagesAfter = (
  had: { readonly level: string; readonly on: boolean },
  { level = had.level, on = had.on }: { level?: string; on?: boolean },
  visibility: Input["visibility_now"]
) => {
  const own = { internal: "enabled", private: "private", public: "public" };
  // The switch sets the level only where the level does not change with it.
  const isByItself = on !== had.on && level === had.level;
  const set = on ? own[visibility] : "disabled";
  return { level: isByItself ? set : level, on };
};
const ON_OFF: readonly (readonly [
  string,
  { readonly level: string; readonly on: boolean },
  Input["visibility_now"],
  now: Level,
  to: Level,
  sent: number,
])[] = [
  [
    "both on",
    { level: "enabled", on: true },
    "public",
    "enabled",
    "disabled",
    1,
  ],
  [
    "both off",
    { level: "disabled", on: false },
    "internal",
    "disabled",
    "enabled",
    1,
  ],
  [
    "the level on, the switch off",
    { level: "enabled", on: false },
    "public",
    "disabled",
    "enabled",
    2,
  ],
  [
    "the level at anybody, the switch off",
    { level: "public", on: false },
    "private",
    "disabled",
    "public",
    2,
  ],
  [
    "the level off, the switch on",
    { level: "disabled", on: true },
    "public",
    "enabled",
    "disabled",
    1,
  ],
];
test.each(ON_OFF)(
  "packages with %s end as asked, by GitLab's own handling of both",
  async (_, start, visibility, now, to, count) => {
    const input = {
      changes: [{ feature: "package_registry", now, to }],
      project: "team/engine",
      visibility_now: visibility,
    } as const;
    gate.clear();
    gate.allow(changeFeatures, input, SESSION);
    let has = start;
    const { run, sent } = gitlab(({ body, method }) => {
      if (method !== "GET" && isPackages(body)) {
        has = packagesAfter(
          has,
          {
            level: body.package_registry_access_level,
            on: body.packages_enabled ?? has.on,
          },
          visibility
        );
      }
      return says({
        ...project,
        package_registry_access_level: has.level,
        packages_enabled: has.on,
        visibility,
      });
    });
    const result = await run(call(changeFeatures, input, fromSession));
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success.changed, true);
    assert.deepEqual(has, { level: to, on: to !== "disabled" });
    assert.equal(sent.filter(({ method }) => method !== "GET").length, count);
  }
);
/**
 * The level of packages, sent once more by itself, answered with `answer`; `later` is what a look after
 * it finds.
 */
const byItself = async (
  answer: Answer | ServiceUnavailable,
  later: Answer = AWAY
) => {
  const has = {
    ...HAS,
    package_registry_access_level: "public",
    packages_enabled: true,
    visibility: "private",
    wiki_access_level: "private",
  };
  const input = {
    changes: [
      { feature: "wiki", now: "disabled", to: "private" },
      { feature: "package_registry", now: "disabled", to: "public" },
    ],
    project: "team/engine",
    visibility_now: "private",
  } as const;
  gate.clear();
  gate.allow(changeFeatures, input, SESSION);
  let isSent = false;
  const { run, sent } = gitlab(({ body, method }) => {
    if (method === "GET") {
      return isSent
        ? later
        : says({
            ...project,
            ...has,
            packages_enabled: false,
            wiki_access_level: "disabled",
          });
    }
    isSent = true;
    return isPackages(body) && body.packages_enabled === undefined
      ? answer
      : says({
          ...project,
          ...has,
          package_registry_access_level: "private",
        });
  });
  const result = await run(call(changeFeatures, input, fromSession));
  assert.equal(sent.filter(({ method }) => method !== "GET").length, 2);
  return result;
};
const NOBODY = new ServiceUnavailable({
  not_sent: true,
  reason: "GitLab did not answer: it could not be reached",
  service: "gitlab",
});
test.each([
  ["GitLab refuses the level by itself with 400", { body: {}, status: 400 }],
  ["GitLab refuses the level by itself with 403", { body: {}, status: 403 }],
  // That nothing was sent would be true of the second alone.
  ["the level by itself certainly was not sent", NOBODY],
] as const)(
  "when %s, the answer is what went through before",
  async (_, answer) => {
    const result = await byItself(answer);
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success.changed, false);
    assert.match(result.success.why_not ?? "", /has package_registry other/u);
    assert.deepEqual(result.success.features, [
      { access: "private", feature: "wiki" },
      { access: "private", feature: "package_registry" },
    ]);
  }
);
test("when the level by itself is sent on to elsewhere, the project is looked at", async () => {
  const moved: Answer = {
    body: null,
    headers: { location: "/api/v4/user" },
    status: 303,
  };
  const unknown = await byItself(moved);
  assert.ok(unknown._tag === "Failure", JSON.stringify(unknown));
  assert.match(String(unknown.failure), /may have been changed/u);
  const made = await byItself(
    moved,
    says({
      ...project,
      ...HAS,
      package_registry_access_level: "public",
      packages_enabled: true,
      wiki_access_level: "private",
    })
  );
  assert.ok(made._tag === "Success", JSON.stringify(made));
  assert.equal(made.success.changed, true);
  assert.match(made.success.look_at ?? "", /did not say that it finished/u);
});
test("a change that certainly was not sent is not looked at, and nobody says that it may have been made", async () => {
  const { result, sent } = await change(OPENS, { answer: NOBODY });
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  assert.equal(result.failure._tag, "ServiceUnavailable");
  assert.doesNotMatch(String(result.failure), /may have/u);
  assert.equal(sent.at(-1)?.method, "PUT");
});
test("packages that are off though their level is on are turned on by way of off", () => {
  assert.match(
    line("public", {
      feature: "package_registry",
      now: "enabled",
      to: "public",
    }),
    /turn them off first \(disabled\), then on/u
  );
});

/** Each part, and whom it lets in when it is open to whoever can open the project. */
const PARTS = [
  ["analytics", "all"],
  ["builds", "all"],
  ["container_registry", "all"],
  ["environments", "all"],
  ["feature_flags", "inside"],
  ["forking", "account"],
  ["infrastructure", "inside"],
  ["issues", "all"],
  ["merge_requests", "all"],
  ["monitor", "inside"],
  ["package_registry", "all"],
  ["pages", "all"],
  ["releases", "all"],
  ["repository", "all"],
  ["security_and_compliance", "inside"],
  ["snippets", "all"],
  ["wiki", "all"],
] as const;
type Part = (typeof PARTS)[number][0];
/** Parts no role outside the project has a right to, and the one that needs an account. */
const INSIDE = new Set<Part>(
  PARTS.flatMap(([part, who]) => (who === "inside" ? [part] : []))
);
/** Everybody there is, from GitLab's own roles: nobody signed in, an account, and members by role. */
const EVERYBODY = [
  "nobody signed in",
  "an account",
  "Guest",
  "Planner",
  "Reporter",
] as const;
type Somebody = (typeof EVERYBODY)[number];
const REPORTERS: ReadonlySet<Part> = new Set([
  "container_registry",
  "environments",
  "merge_requests",
]);
/** Whom packages let in, written down by hand from project_policy.rb: their level is held against no role. */
const PACKAGES_LET_IN = {
  internal: {
    disabled: [],
    enabled: ["an account", "Guest", "Planner", "Reporter"],
    private: ["an account", "Guest", "Planner", "Reporter"],
    public: EVERYBODY,
  },
  private: {
    disabled: [],
    enabled: ["Reporter"],
    private: ["Reporter"],
    public: EVERYBODY,
  },
  public: {
    disabled: [],
    enabled: EVERYBODY,
    private: EVERYBODY,
    public: EVERYBODY,
  },
} as const satisfies Record<
  Input["visibility_now"],
  Record<Level, readonly Somebody[]>
>;
/**
 * Whether GitLab lets somebody in to a part, worked out for each person by themselves: from
 * config/authz/roles, project_feature.rb and project_policy.rb.
 */
const letsIn = (
  part: Part,
  level: Level,
  visibility: Input["visibility_now"],
  who: Somebody
): boolean => {
  if (part === "package_registry") {
    const people: readonly Somebody[] = PACKAGES_LET_IN[visibility][level];
    return people.includes(who);
  }
  if (level === "disabled") {
    return false;
  }
  const isMember = !["nobody signed in", "an account"].includes(who);
  if (level === "public") {
    return true;
  }
  if (level === "private" || (visibility === "private" && isMember)) {
    if (part === "merge_requests" && level === "enabled") {
      return who === "Planner" || who === "Reporter";
    }
    return REPORTERS.has(part) ? who === "Reporter" : isMember;
  }
  if (visibility === "private") {
    return false;
  }
  if (INSIDE.has(part)) {
    return isMember;
  }
  return (
    isMember ||
    who === "an account" ||
    (visibility === "public" && part !== "forking")
  );
};
/** How the line says each set of people, in full and in few words. */
const SAID = {
  "": /^nobody$/u,
  Reporter: /^(?:members from Reporter on|Reporters\+)$/u,
  "Planner,Reporter": /^(?:members from Planner on|Planners\+)$/u,
  "Guest,Planner,Reporter": /^members(?: only)?$/u,
  "an account,Guest,Planner,Reporter": /^(?:everybody|all) signed in$/u,
  "nobody signed in,an account,Guest,Planner,Reporter":
    /^anybody(?:, signed in or not)?$/u,
};
/** Where the line says whom a part lets in, in full and in few words. */
const FULLY = /: [^:]+ for (?<after>.+?),? instead of (?<before>[^.]+)\. /u;
const IN_FEW_WORDS =
  /\): [^:]+: (?<after>[^(]+) \((?:was|WAS) (?<before>[^)]+)\)\. /u;
const isSet = (key: string): key is keyof typeof SAID => key in SAID;
test("every change says whom each part lets in, before and after", () => {
  let said = 0;
  let same = 0;
  for (const visibility of ["private", "internal", "public"] as const) {
    for (const [part] of PARTS) {
      const levels =
        part === "pages" || part === "package_registry"
          ? (["disabled", "private", "enabled", "public"] as const)
          : (["disabled", "private", "enabled"] as const);
      for (const now of levels) {
        for (const to of levels) {
          const people = (level: Level) =>
            EVERYBODY.filter((who) =>
              letsIn(part, level, visibility, who)
            ).join(",");
          const isNoSite =
            part === "pages" &&
            ((visibility === "private" && to === "enabled") ||
              (visibility === "public" && to === "public"));
          if (now !== to && !isNoSite) {
            const card = line(visibility, { feature: part, now, to });
            if (people(now) === people(to)) {
              same += 1;
              assert.match(card, /changes nothing for anybody/u);
            } else {
              said += 1;
              const found = (FULLY.exec(card) ?? IN_FEW_WORDS.exec(card))
                ?.groups;
              for (const [level, words] of [
                [to, found?.after],
                [now, found?.before],
              ] as const) {
                const key = people(level);
                assert.ok(isSet(key), key);
                assert.match(words ?? card, SAID[key], card);
              }
            }
          }
        }
      }
    }
  }
  assert.deepEqual([said, same], [280, 56]);
});

test("a level GitLab takes for no website is refused with the one to give", () => {
  assert.match(
    line("private", { feature: "pages", now: "disabled", to: "enabled" }),
    /^This will be refused: .*give private/u
  );
  assert.match(
    line("public", { feature: "pages", now: "private", to: "public" }),
    /^This will be refused: .*give enabled/u
  );
});
test("what opens stands first, wherever the call has it", () => {
  const card = line(
    "public",
    { feature: "issues", now: "enabled", to: "private" },
    { feature: "snippets", now: "enabled", to: "disabled" },
    { feature: "wiki", now: "private", to: "enabled" }
  );
  assert.ok(card.indexOf("wiki") < card.indexOf("issues"), card);
  assert.ok(card.indexOf("issues") < card.indexOf("snippets"), card);
});
test("CI/CD opened to outsiders shows what jobs printed", () => {
  assert.match(
    line("public", { feature: "builds", now: "private", to: "enabled" }),
    /job logs and artifacts from before too/iu
  );
  assert.doesNotMatch(
    line("private", { feature: "builds", now: "disabled", to: "enabled" }),
    /job logs/iu
  );
});
test("CI/CD turned off leaves old pipelines to be looked up, but not without the code", () => {
  const ci = { feature: "builds", now: "enabled", to: "disabled" } as const;
  const code = { ...ci, feature: "repository" } as const;
  assert.match(line("private", ci), /can still be looked up/u);
  assert.doesNotMatch(line("private", code, ci), /looked up/iu);
});
