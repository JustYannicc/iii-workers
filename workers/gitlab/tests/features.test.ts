// Who can use the parts of a project, changed: whom each level lets in, what is held to and what is said.
import assert from "node:assert/strict";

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
  readonly answer?: Answer;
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
    /Merge requests, CI\/CD and packages .*No pipeline/u,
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
    /no access control/u,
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
    /issues: all signed in \(was members\), wiki: all signed in \(was nobody\), merge requests: all signed in \(was members\)/u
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
