// What the rules that match the same branches make of each other, and what protecting, changing and
// unprotecting does and says.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Answer } from "connect/testing";
import { Predicate } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import {
  covers,
  loosened,
  looser,
  overlaps,
  stillForced,
} from "../src/branch-rules.ts";
import {
  changeRule,
  describeChangeRule,
  describeProtectBranchAny,
  describeUnprotectBranch,
  NotWhatWasApproved,
  protectBranchAny,
  unprotectBranch,
  viewRules,
} from "../src/contracts.ts";
import type { Allowed, BranchRule } from "../src/contracts.ts";
import { HIDDEN, role, ruleOf, withRules } from "./branch-rules-world.ts";
import { lineOf } from "./change.ts";
import { fromSession, gate, gitlab, ok, SESSION } from "./fixtures.ts";
import {
  asksInstead,
  endless,
  files,
  mine,
  NAMED,
  P as OWN,
  protectBranch as protectOwn,
  refusal,
  runs,
  says,
  topOf,
} from "./own-world.ts";
import type { Answers } from "./own-world.ts";

const P = "/api/v4/projects/team%2Fengine";
const project = "team/engine";
const RULES = `${OWN}/protected_branches`;

const MATCHES: readonly (readonly [
  string,
  string,
  overlaps: boolean,
  covers: boolean,
])[] = [
  ["main", "main", true, true],
  ["main", "Main", false, false],
  ["m*", "main", true, true],
  ["main", "m*", true, false],
  ["*", "release/*", true, true],
  ["release/*", "*", true, false],
  ["release/*", "release/1.*", true, true],
  ["release/*", "*/1.0", true, false],
  ["*-stable", "prod*", true, false],
  ["release/*", "release-*", false, false],
  ["a*b", "ab", true, true],
  ["a*b", "a*c", false, false],
  ["a*b*", "ab", true, true],
  ["v1.*", "v1x", false, false],
  ["*a", "*b", false, false],
  ["**", "*", true, true],
  [`${"*a".repeat(120)}b`, "a".repeat(250), false, false],
];
for (const [one, other, meets, all] of MATCHES) {
  test(`${one.slice(0, 20)} and ${other.slice(0, 20)}: ${meets}, ${all}`, () => {
    assert.equal(overlaps(one, other), meets);
    assert.equal(overlaps(other, one), meets);
    assert.equal(covers(one, other), all);
  });
}

const rule = (
  name: string,
  push: Allowed,
  merge: Allowed,
  more: Partial<BranchRule> = {}
): BranchRule => ({
  allow_force_push: false,
  lets_in_others: false,
  merge,
  name,
  of_group: false,
  push,
  ...more,
});
const names = (rules: readonly BranchRule[]) => rules.map(({ name }) => name);
const MAIN = rule("main", "nobody", "maintainers");

const OPENED: readonly (readonly [
  string,
  BranchRule,
  readonly BranchRule[],
  readonly string[],
])[] = [
  ["a stricter one", rule("m*", "nobody", "nobody"), [MAIN], []],
  ["the same", rule("m*", "nobody", "maintainers"), [MAIN], []],
  ["more may push", rule("m*", "maintainers", "maintainers"), [MAIN], ["main"]],
  ["more may merge", rule("m*", "nobody", "developers"), [MAIN], ["main"]],
  [
    "who may push may merge",
    rule("m*", "developers", "nobody"),
    [rule("main", "nobody", "developers")],
    ["main"],
  ],
  [
    "force push",
    rule("m*", "maintainers", "maintainers", { allow_force_push: true }),
    [rule("main", "maintainers", "maintainers")],
    ["main"],
  ],
  [
    "force push that nobody may",
    rule("m*", "nobody", "maintainers", { allow_force_push: true }),
    [MAIN],
    [],
  ],
  [
    "force push for whom another rule lets push",
    rule("m*", "nobody", "nobody", { allow_force_push: true }),
    [rule("main", "maintainers", "maintainers")],
    ["main"],
  ],
  [
    "force push for somebody another rule names",
    rule("m*", "nobody", "nobody", { allow_force_push: true }),
    [rule("main", "nobody", "nobody", { lets_in_others: true })],
    ["main"],
  ],
  [
    "pushing where another rule has force push on",
    rule("m*", "maintainers", "maintainers"),
    [rule("main", "nobody", "maintainers", { allow_force_push: true })],
    ["main"],
  ],
  [
    "what another rule allows on all of it already",
    rule("m*", "developers", "developers"),
    [MAIN, rule("*", "developers", "developers")],
    [],
  ],
  [
    "what another rule allows on some of it only",
    rule("*", "developers", "developers"),
    [rule("m*", "nobody", "nobody"), rule("main", "developers", "developers")],
    ["m*"],
  ],
];
for (const [name, one, others, expected] of OPENED) {
  test(`a new rule opens others: ${name}`, () => {
    assert.deepEqual(names(loosened(one, others)), expected);
  });
}
test("a changed rule opens only what it did not open before", () => {
  const was = rule("m*", "developers", "developers");
  const less = rule("m*", "maintainers", "maintainers");
  assert.deepEqual(names(loosened(less, [MAIN], was)), []);
  assert.deepEqual(names(loosened(was, [MAIN], less)), ["main"]);
});
test("the rules that still allow more are those with more rights, or with names", () => {
  const one = rule("m*", "nobody", "maintainers");
  assert.deepEqual(
    names(
      looser(one, [
        MAIN,
        rule("a", "maintainers", "nobody"),
        rule("b", "nobody", "developers"),
        rule("c", "nobody", "nobody", { lets_in_others: true }),
        rule("d", "nobody", "nobody", { allow_force_push: true }),
      ])
    ),
    ["a", "b", "c"]
  );
});

/** Whether somebody of a role may push, merge or force push where these rules hold, as GitLab decides it. */
const WHO: readonly Allowed[] = ["administrators", "maintainers", "developers"];
const reaches = (allowed: Allowed, one: Allowed) =>
  allowed !== "nobody" && WHO.indexOf(one) <= WHO.indexOf(allowed);
const inGitLab = (rules: readonly BranchRule[]) =>
  WHO.flatMap((one) => {
    const push = rules.some((each) => reaches(each.push, one));
    const merge = push || rules.some((each) => reaches(each.merge, one));
    const force = push && rules.some((each) => each.allow_force_push);
    return [push, merge, force];
  });
test("for every two rules, what is said to be opened is what GitLab opens", () => {
  const words: readonly Allowed[] = ["nobody", ...WHO];
  const all = words.flatMap((push) =>
    words.flatMap((merge) =>
      [true, false].map((allow_force_push) =>
        rule("main", push, merge, { allow_force_push })
      )
    )
  );
  const wrong = all.flatMap((one) =>
    all.flatMap((other) => {
      const both = inGitLab([one, other]);
      const more = (than: BranchRule) =>
        inGitLab([than]).some((may, at) => !may && both[at] === true);
      const isLoosened = loosened(one, [other]).length > 0;
      const isLooser =
        looser(one, [other]).length + stillForced(one, [other]).length > 0;
      return isLoosened === more(other) && isLooser === more(one)
        ? []
        : [{ isLoosened, isLooser, one, other }];
    })
  );
  assert.equal(all.length, 32);
  assert.deepEqual(wrong, []);
});

const viewed = async (
  name: string,
  ...rules: readonly ReturnType<typeof ruleOf>[]
) => {
  const { run } = gitlab(withRules(...rules));
  return await run(call(viewRules, { name, project }));
};
const seen = async (
  name: string,
  ...rules: readonly ReturnType<typeof ruleOf>[]
) => {
  const result = await viewed(name, ...rules);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

test("what protects a branch is its own rule and all that match it too, the group's among them", async () => {
  const found = await seen(
    "main",
    ruleOf("main", 0, 40),
    ruleOf("main", 40, 30, { inherited: true }),
    ruleOf("m*", 60, 0, { allow_force_push: true }),
    ruleOf("next", 30, 30)
  );
  assert.deepEqual(found, {
    covers_default: true,
    has_branches: true,
    other_rules: [
      rule("main", "maintainers", "developers", { of_group: true }),
      rule("m*", "administrators", "nobody", { allow_force_push: true }),
    ],
    rule: { ...MAIN, code_owners: false, is_plain: true },
  });
  const nothing = await seen("next", ruleOf("main", 0, 40));
  assert.deepEqual(nothing, {
    covers_default: false,
    has_branches: false,
    other_rules: [],
    rule: null,
  });
});

const { id: noNumber, ...NUMBERLESS } = role(1, 0);
const NOT_PLAIN = [
  ["a group the account cannot see", { push_access_levels: [HIDDEN] }],
  [
    "somebody by name",
    { merge_access_levels: [{ ...role(4, 40), user_id: 5 }] },
  ],
  [
    "a deploy key",
    { push_access_levels: [{ ...role(4, 40), deploy_key_id: 5 }] },
  ],
  ["two roles", { push_access_levels: [role(1, 40), role(4, 30)] }],
  ["code owners", { code_owner_approval_required: true }],
  [
    "another role that may take it off",
    { unprotect_access_levels: [role(3, 60)] },
  ],
  ["a role GitLab gives no number of", { push_access_levels: [NUMBERLESS] }],
] as const;
const onMain = {
  allow_force_push_now: false,
  covers_default: true,
  merge_now: "maintainers",
  name: "main",
  other_rules: [],
  project,
  push_now: "nobody",
} as const;
const CHANGE = {
  ...onMain,
  allow_force_push: false,
  merge: "maintainers",
  push: "maintainers",
} as const;
const PROTECT = {
  allow_force_push: false,
  covers_default: false,
  merge: "developers",
  name: "release/*",
  other_rules: [],
  project,
  push: "nobody",
} as const;

const GONE: Answer = { body: null, status: 204 };
const approved = async <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  rules: readonly ReturnType<typeof ruleOf>[],
  answers: Answer = GONE
) => {
  gate.clear();
  gate.allow(contract, input, SESSION);
  const has = withRules(...rules);
  const { run, sent } = gitlab((one) =>
    one.method === "GET" ? has(one) : answers
  );
  const result = await run(call(contract, input, fromSession));
  return { result, writes: sent.filter(({ method }) => method !== "GET") };
};
const done = async <I, O, E>(...args: Parameters<typeof approved<I, O, E>>) => {
  const { result, writes } = await approved(...args);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return { answer: result.success, writes };
};
const refusedFor = async <I, O, E>(
  ...args: Parameters<typeof approved<I, O, E>>
) => {
  const { result, writes } = await approved(...args);
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  assert.deepEqual(writes, []);
  const { failure } = result;
  if (failure instanceof NotWhatWasApproved) {
    return `${failure.what}: ${failure.reason}`;
  }
  assert.ok(Predicate.hasProperty(failure, "_tag"));
  return failure._tag;
};

for (const [name, more] of NOT_PLAIN) {
  test(`a rule with ${name} is said to be more, and stays as it is`, async () => {
    const one = ruleOf("main", 0, 40, more);
    const { rule: own } = await seen("main", one);
    assert.equal(own?.is_plain, false);
    assert.equal(await refusedFor(changeRule, CHANGE, [one]), "NotOffered");
    assert.equal(
      await refusedFor(unprotectBranch, onMain, [one]),
      "NotOffered"
    );
  });
}

test("a hundred rules are more than GitLab lists, so nothing is said or done", async () => {
  const rules = Array.from({ length: 100 }, (_, at) => ruleOf(`b${at}`, 0, 0));
  const result = await viewed("main", ...rules);
  assert.ok(result._tag === "Failure");
  assert.ok(Predicate.isTagged(result.failure, "NotOffered"));
  assert.equal(
    await refusedFor(protectBranchAny, PROTECT, rules),
    "NotOffered"
  );
});

test("a pattern is protected with both roles sent, nobody too", async () => {
  const { answer, writes } = await done(
    protectBranchAny,
    PROTECT,
    [],
    ok(ruleOf("release/*", 0, 30))
  );
  assert.equal(answer.protected, true);
  assert.equal(answer.why_not, undefined);
  assert.deepEqual(writes[0]?.body, {
    allow_force_push: false,
    merge_access_level: 30,
    name: "release/*",
    push_access_level: 0,
  });
});

test("a role is changed in the place it has, and one that stays is not sent", async () => {
  const { answer, writes } = await done(
    changeRule,
    { ...CHANGE, merge: "developers", push: "nobody" },
    [ruleOf("main", 0, 40)],
    ok(ruleOf("main", 0, 30))
  );
  assert.equal(answer.changed, true);
  assert.deepEqual(answer.before, {
    ...MAIN,
    code_owners: false,
    is_plain: true,
  });
  assert.deepEqual(writes.map(wentTo), [`PATCH ${P}/protected_branches/main`]);
  assert.deepEqual(writes[0]?.body, {
    allow_force_push: false,
    allowed_to_merge: [{ access_level: 30, id: 2 }],
  });
});

test("a GitLab that passes over a change is not said to have made it", async () => {
  const same = ruleOf("main", 0, 40);
  const { answer } = await done(changeRule, CHANGE, [same], ok(same));
  assert.equal(answer.changed, false);
  assert.match(
    answer.why_not ?? "",
    /is not what was asked for: push nobody\./u
  );
  const other = await approved(
    changeRule,
    CHANGE,
    [same],
    ok(ruleOf("x", 40, 40))
  );
  assert.ok(other.result._tag === "Failure");
});

for (const [name, answer] of [
  ["may be force pushed", ruleOf("main", 40, 40, { allow_force_push: true })],
  ["lets more merge", ruleOf("main", 40, 30)],
  [
    "names somebody besides",
    ruleOf("main", 40, 40, { push_access_levels: [role(1, 40), HIDDEN] }),
  ],
] as const) {
  test(`a rule that then ${name} is not what was asked for`, async () => {
    const { answer: said } = await done(
      changeRule,
      CHANGE,
      [ruleOf("main", 0, 40)],
      ok(answer)
    );
    assert.equal(said.changed, false);
  });
}

/** What a change of a rule comes to, by what GitLab answers its first request with, and its second. */
const changing = async (
  input: typeof changeRule.input.Type,
  before: ReturnType<typeof ruleOf>,
  ...answers: readonly Answer[]
) => {
  gate.clear();
  gate.allow(changeRule, input, SESSION);
  const has = withRules(before);
  const left = [...answers];
  const { run, sent } = gitlab((one) =>
    one.method === "GET" ? has(one) : (left.shift() ?? GONE)
  );
  const result = await run(call(changeRule, input, fromSession));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return {
    answer: result.success,
    bodies: sent
      .filter(({ method }) => method !== "GET")
      .map(({ body }) => body),
  };
};
const OPENED_UP = {
  ...CHANGE,
  allow_force_push: true,
  merge: "maintainers",
  merge_now: "developers",
  push: "maintainers",
  push_now: "developers",
} as const;
const WAS = ruleOf("main", 30, 30);
const ROLES = {
  allowed_to_merge: [{ access_level: 40, id: 2 }],
  allowed_to_push: [{ access_level: 40, id: 1 }],
};
test("force pushes are turned on only once the roles are the ones approved", async () => {
  const { answer, bodies } = await changing(
    OPENED_UP,
    WAS,
    ok(ruleOf("main", 40, 40)),
    ok(ruleOf("main", 40, 40, { allow_force_push: true }))
  );
  assert.equal(answer.changed, true);
  assert.deepEqual(bodies, [ROLES, { allow_force_push: true }]);
});
test("a GitLab that passes over the roles never gets to turn force pushes on", async () => {
  const { answer, bodies } = await changing(OPENED_UP, WAS, ok(WAS));
  assert.equal(answer.changed, false);
  assert.deepEqual(bodies, [ROLES]);
  assert.equal(answer.rule?.allow_force_push, false);
  assert.match(answer.why_not ?? "", /: push developers, merge developers\./u);
  assert.doesNotMatch(answer.why_not ?? "", /What did change/u);
});
test("roles that changed are said when force pushes did not, or GitLab does not say", async () => {
  const changed = ruleOf("main", 40, 40);
  const not = await changing(OPENED_UP, WAS, ok(changed), ok(changed));
  assert.equal(not.answer.changed, false);
  assert.match(
    not.answer.why_not ?? "",
    /: force push no\. What did change: push maintainers, merge maintainers\./u
  );
  const unsaid = await changing(OPENED_UP, WAS, ok(changed), {
    body: {},
    status: 500,
  });
  assert.equal(unsaid.answer.changed, false);
  assert.match(unsaid.answer.why_not ?? "", /gitlab::branch::rules/u);
  assert.equal(unsaid.answer.rule?.push, "maintainers");
});
test("force pushes turned off, or on alone, go in one request", async () => {
  const forced = ruleOf("main", 30, 30, { allow_force_push: true });
  const off = await changing(
    { ...OPENED_UP, allow_force_push: false, allow_force_push_now: true },
    forced,
    ok(ruleOf("main", 40, 40))
  );
  assert.deepEqual(off.bodies, [{ ...ROLES, allow_force_push: false }]);
  assert.equal(off.answer.changed, true);
  const half = await changing(
    { ...OPENED_UP, allow_force_push: false, allow_force_push_now: true },
    forced,
    ok(WAS)
  );
  assert.match(
    half.answer.why_not ?? "",
    /: push developers, merge developers\. What did change: force push no\./u
  );
  const on = await changing(
    { ...OPENED_UP, merge: "developers", push: "developers" },
    WAS,
    ok(forced)
  );
  assert.deepEqual(on.bodies, [{ allow_force_push: true }]);
});

test("a branch is unprotected by its own rule, whose rights are handed back", async () => {
  const { answer, writes } = await done(
    unprotectBranch,
    { ...onMain, name: "fix/Q3 plan*", covers_default: false },
    [ruleOf("fix/Q3 plan*", 0, 40)]
  );
  assert.equal(answer.unprotected, true);
  assert.equal(answer.before.merge, "maintainers");
  assert.deepEqual(writes.map(wentTo), [
    `DELETE ${P}/protected_branches/fix%2FQ3%20plan*`,
  ]);
});

const main = ruleOf("main", 0, 40);
const OTHERWISE = [
  ["there is no such rule", [], "branch rule: not_found"],
  [
    "only the group has it",
    [ruleOf("main", 0, 40, { inherited: true })],
    "branch rule: reads_otherwise",
  ],
  [
    "who may push is another",
    [ruleOf("main", 40, 40)],
    "branch rule: reads_otherwise",
  ],
  [
    "who may merge is another",
    [ruleOf("main", 0, 30)],
    "branch rule: reads_otherwise",
  ],
  [
    "force push is another",
    [ruleOf("main", 0, 40, { allow_force_push: true })],
    "branch rule: reads_otherwise",
  ],
  [
    "another rule matches it by now",
    [main, ruleOf("m*", 30, 30)],
    "branch rule: reads_otherwise",
  ],
] as const;
for (const [name, rules, expected] of OTHERWISE) {
  test(`a rule is neither changed nor taken off when ${name}`, async () => {
    assert.equal(await refusedFor(changeRule, CHANGE, rules), expected);
    assert.equal(await refusedFor(unprotectBranch, onMain, rules), expected);
  });
}
test("nothing changes when the default branch is another than was read", async () => {
  assert.equal(
    await refusedFor(unprotectBranch, { ...onMain, covers_default: false }, [
      main,
    ]),
    "project: reads_otherwise"
  );
});
test("a branch with a rule of its own is not protected again", async () => {
  assert.equal(
    await refusedFor(protectBranchAny, PROTECT, [ruleOf("release/*", 0, 0)]),
    "branch rule: other_state"
  );
});
test("other rules hold in whatever order they came", async () => {
  const others = [
    rule("*", "maintainers", "maintainers"),
    rule("m*", "nobody", "nobody"),
  ];
  const { answer } = await done(
    unprotectBranch,
    { ...onMain, other_rules: others },
    [ruleOf("m*", 0, 0), main, ruleOf("*", 40, 40)]
  );
  assert.equal(answer.unprotected, true);
});

test("a new rule says which one it loosens, and which still allows more", async () => {
  const loosens = await lineOf(describeProtectBranchAny, {
    ...PROTECT,
    covers_default: true,
    name: "m*",
    other_rules: [{ ...MAIN, of_group: true }],
  });
  assert.match(
    loosens,
    /LOOSENS what the group's "main" protects|The group's "main": LOOSENED/u
  );
  assert.match(loosens, /the default branch/u);
  const still = await lineOf(describeProtectBranchAny, {
    ...PROTECT,
    other_rules: [rule("*", "developers", "developers")],
  });
  assert.match(still, /"\*".* still allows more/u);
  assert.doesNotMatch(still, /LOOSENS/u);
  const alone = await lineOf(describeProtectBranchAny, PROTECT);
  assert.doesNotMatch(alone, /LOOSENS|still allows/u);
});
test("a rule without force pushes says which one keeps them on", async () => {
  const forced = rule("*", "nobody", "nobody", { allow_force_push: true });
  const made = await lineOf(describeProtectBranchAny, {
    ...PROTECT,
    other_rules: [forced],
    push: "maintainers",
  });
  assert.match(
    made,
    /"\*".*(?:force pushes stay allowed|still allows force pushes)/u
  );
  const changed = await lineOf(describeChangeRule, {
    ...CHANGE,
    allow_force_push_now: true,
    other_rules: [forced],
    push_now: "maintainers",
  });
  assert.match(
    changed,
    /"\*".*(?:force pushes stay allowed|still allows force pushes)/u
  );
  const nobody = await lineOf(describeProtectBranchAny, {
    ...PROTECT,
    other_rules: [forced],
  });
  assert.doesNotMatch(nobody, /still allows|stay allowed/u);
});
/** What is said to be left where another rule has force pushes on, and lets these people push. */
const leftWith = async (push: Allowed) =>
  await lineOf(describeUnprotectBranch, {
    ...onMain,
    other_rules: [rule("*", push, "maintainers", { allow_force_push: true })],
  });
test("what still protects a branch has force pushes on only where somebody may push", async () => {
  assert.doesNotMatch(await leftWith("nobody"), /force push/u);
  assert.match(await leftWith("maintainers"), /force push/u);
});
test("only a rule that has force pushes on is said to keep them on", () => {
  const forcing = rule("m*", "nobody", "nobody", { allow_force_push: true });
  const pushed = rule("main", "maintainers", "maintainers");
  assert.deepEqual(names(stillForced(forcing, [pushed])), []);
  assert.deepEqual(names(loosened(forcing, [pushed])), ["main"]);
});
test("one rule can keep on force pushes for whom a third lets push", () => {
  const forcing = rule("*", "nobody", "nobody", { allow_force_push: true });
  const pushed = rule("m*", "maintainers", "maintainers");
  const elsewhere = rule("next", "maintainers", "maintainers");
  assert.deepEqual(names(stillForced(MAIN, [pushed, forcing])), ["*"]);
  const only = rule("x*", "nobody", "nobody", { allow_force_push: true });
  assert.deepEqual(names(stillForced(MAIN, [elsewhere, only])), []);
});
test("the default branch is never said to be deleted", async () => {
  const one = await lineOf(describeUnprotectBranch, onMain);
  assert.doesNotMatch(one, /delete/u);
  const pattern = await lineOf(describeUnprotectBranch, {
    ...onMain,
    name: "m*",
  });
  assert.match(
    pattern,
    /(?:push and force push all of them|push, force push all),/u
  );
  assert.match(pattern, /delete all but the default/u);
  const other = await lineOf(describeUnprotectBranch, {
    ...onMain,
    covers_default: false,
    name: "next",
  });
  assert.match(other, /delete/u);
  assert.doesNotMatch(other, /default branch|but the default/u);
});
/** What is said of whether `relase/*` matches a branch, where these are there, and what was searched for. */
const branches = async (
  body: readonly { readonly name: string }[],
  name = "relase/*"
) => {
  const has = withRules();
  const { run, sent } = gitlab((one) =>
    one.path.endsWith("/repository/branches") ? ok(body) : has(one)
  );
  const result = await run(call(viewRules, { name, project }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return {
    has: result.success.has_branches,
    search: sent.at(-1)?.query?.search,
  };
};
test("whether a pattern matches any branch today is said, unless there are too many", async () => {
  assert.deepEqual(await branches([{ name: "release/1" }]), {
    has: false,
    search: "relase/",
  });
  assert.deepEqual(await branches([{ name: "relase/1" }]), {
    has: true,
    search: "relase/",
  });
  const many = await branches(
    Array.from({ length: 100 }, () => ({ name: "x/relase/" }))
  );
  assert.equal(many.has, undefined);
  assert.deepEqual(await branches([{ name: "a$b" }], "a$*"), {
    has: true,
    search: undefined,
  });
});
test("a changed rule says which other one it loosens", async () => {
  const line = await lineOf(describeChangeRule, {
    ...CHANGE,
    name: "m*",
    other_rules: [MAIN],
  });
  assert.match(line, /LOOSENS what "main"|"main": LOOSENED/u);
});
test("a change that changes nothing is refused", async () => {
  assert.match(
    await lineOf(describeChangeRule, { ...CHANGE, push: "nobody" }),
    /^This will be refused: it changes nothing/u
  );
});
test("unprotecting says what is open then, or what still protects it", async () => {
  const open = await lineOf(describeUnprotectBranch, onMain);
  assert.match(open, /Developers?.*push.*force push/u);
  assert.match(open, /loses|no longer get/u);
  const some = await lineOf(describeUnprotectBranch, {
    ...onMain,
    name: "m*",
    other_rules: [MAIN],
  });
  assert.match(some, /Developers?.*push.*force push/u);
  assert.match(some, /Not where "main" matches|Rule "main" stays/u);
  assert.doesNotMatch(open, /Not where|Rule /u);
  const still = await lineOf(describeUnprotectBranch, {
    ...onMain,
    other_rules: [
      rule("*", "maintainers", "nobody"),
      rule("m*", "nobody", "nobody", { lets_in_others: true }),
    ],
  });
  assert.match(
    still,
    /protect(?:ed)?.*push Maintainers.*merge Maintainers.*by name/u
  );
  assert.doesNotMatch(still, /delete/u);
});
test("a line names three rules and counts the others", async () => {
  const line = await lineOf(describeProtectBranchAny, {
    ...PROTECT,
    name: "*",
    other_rules: ["a", "b", "c", "d", "e"].map((name) =>
      rule(name, "nobody", "nobody")
    ),
  });
  assert.match(
    line,
    /LOOSENS what "a", "b", "c" and 2 more|"a", "b", "c" and 2 more: LOOSENED/u
  );
});

const BESIDE: readonly (readonly [string, Answers])[] = [
  ["a wider rule", { [RULES]: ok([ruleOf("*", 0, 0)]) }],
  ["a narrower one", { [RULES]: ok([ruleOf("release/1.0", 40, 40)]) }],
  ["one that only meets it", { [RULES]: ok([ruleOf("*/1.0", 0, 0)]) }],
  [
    "a group's of another name",
    { [RULES]: ok([ruleOf("rel*", 0, 0, { inherited: true })]) },
  ],
  [
    "a group's of the same name",
    { [RULES]: ok([ruleOf("release/*", 0, 0, { inherited: true })]) },
  ],
  ["rules withheld", { [RULES]: refusal(403) }],
  ["rules GitLab says otherwise", { [RULES]: ok([{ name: "x" }]) }],
  [
    "as many rules as GitLab lists",
    {
      [RULES]: ok(
        Array.from({ length: 100 }, (_, at) => ruleOf(`b${at}`, 0, 0))
      ),
    },
  ],
];
for (const [what, answers] of BESIDE) {
  test(`with ${what} a branch is not protected without asking`, async () => {
    await asksInstead(protectOwn, answers);
  });
}
test("beside a rule for other branches one is protected without asking", async () => {
  await runs(protectOwn, { [RULES]: ok([ruleOf("main", 0, 40)]) });
});

const BRANCHES = `${OWN}/repository/branches`;
const CI = files("README.md", ".gitlab-ci.yml");
const project42 = (
  fields: Readonly<Record<string, boolean | string | null | undefined>>
) => ({
  [NAMED]: says({ ...mine, ...fields }),
});
const MAY_RUN: readonly (readonly [string, Answers])[] = [
  [
    "a configuration on a branch it matches",
    { [topOf("refs/heads/release/1.0")]: CI },
  ],
  ["one on the default branch", { [topOf("refs/heads/main")]: CI }],
  [
    "one the project keeps elsewhere",
    project42({ ci_config_path: "ci/a.yml" }),
  ],
  ["Auto DevOps", project42({ auto_devops_enabled: true })],
  ["a pipeline that ran before", { [`${OWN}/pipelines`]: ok([{ id: 900 }]) }],
  ["pipelines withheld", { [`${OWN}/pipelines`]: refusal(403) }],
  ["branches withheld", { [BRANCHES]: refusal(403) }],
  [
    "more branches than GitLab lists",
    { [BRANCHES]: endless({ name: "main" }) },
  ],
  [
    "more branches it matches than are looked at",
    {
      [BRANCHES]: ok(
        Array.from({ length: 21 }, (_, at) => ({ name: `release/${at}` }))
      ),
    },
  ],
  ["no default branch", project42({ default_branch: null })],
  ["no commit yet", project42({ empty_repo: true })],
  ["nothing said of a commit", project42({ empty_repo: undefined })],
  ["a pull mirror", project42({ mirror: true })],
];
test.each(MAY_RUN)(
  "with %s a branch is not protected without asking",
  async (_, answers) => {
    await asksInstead(protectOwn, answers);
  }
);
test.each(["nightly", "*"])(
  "beside a schedule, a protected variable and an earlier pipeline %s is not protected without asking",
  async (name) => {
    const beside = {
      [BRANCHES]: ok([{ name: "main" }, { name: "nightly" }]),
      [`${OWN}/pipeline_schedules`]: ok([
        { active: true, id: 3, ref: "refs/heads/nightly" },
      ]),
      [`${OWN}/variables`]: ok([{ key: "TOKEN", protected: true }]),
    };
    const which = { covers_default: name === "*", name };
    const ran = await protectOwn.run(
      { ...beside, [`${OWN}/pipelines`]: ok([{ id: 900 }]) },
      which
    );
    assert.deepEqual(ran.writes, []);
    assert.equal(ran.refused?.status, 403);
    assert.match(ran.refused?.reason ?? "", /a pipeline may run/u);
  }
);
test("with CI/CD off no pipeline is trusted with more, whatever is there", async () => {
  await runs(protectOwn, {
    ...project42({
      auto_devops_enabled: true,
      builds_access_level: "disabled",
    }),
    [BRANCHES]: refusal(403),
    [topOf("refs/heads/main")]: CI,
    [`${OWN}/pipelines`]: ok([{ id: 900 }]),
  });
});
test("with more branches than are looked at the refusal says so", async () => {
  const names21 = Array.from({ length: 21 }, (_, at) => `release/${at}`);
  const { refused } = await protectOwn.run({
    [BRANCHES]: ok(names21.map((name) => ({ name }))),
  });
  assert.match(refused?.reason ?? "", /more than 20 branches match/u);
});
test("twenty branches it matches are all looked at", async () => {
  const twenty = Array.from({ length: 20 }, (_, at) => `release/${at}`);
  const there = { [BRANCHES]: ok(twenty.map((name) => ({ name }))) };
  await runs(protectOwn, there);
  await asksInstead(protectOwn, {
    ...there,
    [topOf("refs/heads/release/19")]: CI,
  });
});
