// How the lines about protected branches use their room: the longest names that fit, how many calls do not,
// and that a short line still says all that the other rules make of one.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { loosened, looser, stillForced } from "../src/branch-rules.ts";
import {
  changeRule,
  describeChangeRule,
  describeProtectBranchAny,
  describeUnprotectBranch,
  protectBranchAny,
  unprotectBranch,
} from "../src/contracts.ts";
import type { Allowed, BranchRule } from "../src/contracts.ts";
import { fromSession, gate, gitlab, ok, SESSION } from "./fixtures.ts";

const SHOWN = 256;
const REFUSED = "This will be refused: ";

const ROLES = ["nobody", "maintainers", "developers"] as const;
/** What a rule can let happen, where who may push may merge too. */
const RIGHTS = ROLES.flatMap((push, least) =>
  ROLES.slice(least).flatMap((merge) =>
    [false, true].map((allow_force_push) => ({ allow_force_push, merge, push }))
  )
);
type Rights = (typeof RIGHTS)[number];
const asNow = ({ allow_force_push, merge, push }: Rights) => ({
  allow_force_push_now: allow_force_push,
  merge_now: merge,
  push_now: push,
});
const rule = (
  name: string,
  more: Partial<BranchRule> & { readonly push?: Allowed } = {}
): BranchRule => ({
  allow_force_push: false,
  lets_in_others: false,
  merge: "maintainers",
  name,
  of_group: false,
  push: "maintainers",
  ...more,
});

const SHORT = "team/engine";
const LONG = "company-platform/infrastructure/engine-large";
const ACCOUNTS = [{}, { account: "work" }, { account: "work-gitlab-main" }];
/** Every call about a branch, in a project, as each of the accounts. */
const about = (
  name: string,
  other_rules: readonly BranchRule[],
  project: string
) =>
  ACCOUNTS.map((as) => ({
    ...as,
    covers_default: true,
    name,
    other_rules,
    project,
  }));

type Others = readonly BranchRule[];
const unprotecting = (name: string, others: Others) => (project: string) =>
  about(name, others, project).flatMap((one) =>
    RIGHTS.map((was) => describeUnprotectBranch.line({ ...one, ...asNow(was) }))
  );
const protecting = (name: string, others: Others) => (project: string) =>
  about(name, others, project).flatMap((one) =>
    RIGHTS.map((rights) => describeProtectBranchAny.line({ ...one, ...rights }))
  );
const changing = (name: string, others: Others) => (project: string) =>
  about(name, others, project).flatMap((one) =>
    RIGHTS.flatMap((was) =>
      RIGHTS.flatMap((rights) =>
        rights === was
          ? []
          : [describeChangeRule.line({ ...one, ...rights, ...asNow(was) })]
      )
    )
  );

const main = rule("main");
/** How many calls have no room for all they say, in a project with a short path and in one with a long one. */
const NO_ROOM = [
  ["unprotecting * beside main", unprotecting("*", [main]), 0, 10],
  [
    "unprotecting * beside main and release/*",
    unprotecting("*", [main, rule("release/*")]),
    0,
    27,
  ],
  ["unprotecting main alone", unprotecting("main", []), 0, 0],
  ["changing main beside *", changing("main", [rule("*")]), 0, 0],
  [
    "changing main beside the group's",
    changing("main", [rule("main", { of_group: true })]),
    0,
    0,
  ],
  [
    "changing main beside the group's, which allows more and force pushes",
    changing("main", [
      rule("main", {
        allow_force_push: true,
        merge: "developers",
        of_group: true,
      }),
    ]),
    0,
    12,
  ],
  [
    "protecting * beside main and release/*",
    protecting("*", [main, rule("release/*")]),
    0,
    0,
  ],
] as const;
test.each(NO_ROOM)(
  "%s has no room in no more calls than these",
  (_, lines, atShort, atLong) => {
    for (const [project, most] of [
      [SHORT, atShort],
      [LONG, atLong],
    ] as const) {
      const all = lines(project);
      const refused = all.filter((line) => line.startsWith(REFUSED));
      assert.ok(refused.length <= most, `${project}: ${refused.length}`);
      for (const line of all) {
        assert.ok(line.length <= SHOWN || refused.includes(line), line);
      }
      for (const line of refused) {
        assert.match(line, /leave no room: a person does it in GitLab/u);
      }
    }
  }
);

/** What a line has to say of the other rules, by what each of them and this one make of each other. */
const SAID = [
  [loosened, /LOOSEN/u],
  [looser, /allows more/iu],
  [stillForced, /still allows force pushes|force pushes stay|KEEPS FORCE/u],
] as const;
/** Two other rules with everything they can let happen, beside each other. */
const PAIRS = RIGHTS.flatMap((one) =>
  RIGHTS.map((other) => [rule("m*", one), rule("*", other)] as const)
);
test("a line of any length says all that the other rules make of a new one", () => {
  const lengths = new Set<string>();
  const refused: string[] = [];
  for (const others of PAIRS) {
    for (const rights of RIGHTS) {
      const made = rule("main", rights);
      for (const project of [SHORT, LONG]) {
        const line = describeProtectBranchAny.line({
          ...rights,
          account: "work-gitlab-main",
          covers_default: true,
          name: "main",
          other_rules: others,
          project,
        });
        if (line.startsWith(REFUSED)) {
          refused.push(project);
          continue;
        }
        lengths.add(
          /CI GETS|Its CI gets|Its pipelines get/u.exec(line)?.[0] ?? ""
        );
        for (const [which, said] of SAID) {
          const named = which(made, others);
          assert.equal(said.test(line), named.length > 0, line);
          for (const { name } of named) {
            assert.ok(line.includes(`"${name}"`), line);
          }
        }
      }
    }
  }
  assert.equal(lengths.size, 3);
  assert.ok(!refused.includes(SHORT));
  // Of 1,728 with the long path.
  assert.ok(refused.length <= 10, `${refused.length}`);
});
test("a short line names each other rule once", () => {
  const line = describeProtectBranchAny.line({
    account: "work",
    allow_force_push: false,
    covers_default: true,
    merge: "maintainers",
    name: "main",
    other_rules: [
      rule("*", {
        allow_force_push: true,
        merge: "developers",
        push: "nobody",
      }),
    ],
    project: LONG,
    push: "maintainers",
  });
  assert.match(
    line,
    /\. "\*": LOOSENED by this, still allows more, still allows force pushes\. /u
  );
});
test("a short change says what was only where it becomes something else", () => {
  const line = describeChangeRule.line({
    account: "work",
    allow_force_push: false,
    allow_force_push_now: false,
    covers_default: true,
    merge: "maintainers",
    merge_now: "maintainers",
    name: "main",
    other_rules: [rule("main", { merge: "developers", of_group: true })],
    project: LONG,
    push: "maintainers",
    push_now: "nobody",
  });
  assert.match(
    line,
    /Push: Maintainers\S*(?: and up)? \(was nobody\)\. Merge: Maintainers\S*(?: and up)?\. Force push: no\. /u
  );
});

const on = {
  account: "a".repeat(16),
  covers_default: false,
  other_rules: [],
  project: SHORT,
};
const OPEN = {
  allow_force_push: true,
  merge: "developers",
  push: "developers",
} as const;
const SHUT = {
  allow_force_push_now: false,
  merge_now: "nobody",
  push_now: "nobody",
} as const;
const CARDS = [
  [
    protectBranchAny.id,
    (name: string) => describeProtectBranchAny.line({ ...on, ...OPEN, name }),
    (name: string) =>
      Schema.is(protectBranchAny.input)({ ...on, ...OPEN, name }),
  ],
  [
    changeRule.id,
    (name: string) =>
      describeChangeRule.line({ ...on, ...OPEN, ...SHUT, name }),
    (name: string) =>
      Schema.is(changeRule.input)({ ...on, ...OPEN, ...SHUT, name }),
  ],
  [
    unprotectBranch.id,
    (name: string) => describeUnprotectBranch.line({ ...on, ...SHUT, name }),
    (name: string) =>
      Schema.is(unprotectBranch.input)({ ...on, ...SHUT, name }),
  ],
] as const;
/** Names GitLab takes, as long as one wants. */
const NAMES = [
  ["letters", "release-"],
  ["quotes and stars", 'a"*'],
  ["what a line itself says", '".As"account"other"'],
] as const;
for (const [id, line, takes] of CARDS) {
  test.each(NAMES)(
    `${id} shows the longest name of %s whole, and refuses one character more`,
    (_, part) => {
      const named = (length: number) =>
        part.repeat(Math.ceil(length / part.length)).slice(0, length);
      const isShown = (length: number) =>
        !line(named(length)).startsWith(REFUSED);
      const lengths = Array.from({ length: 250 }, (_one, at) => at + 1);
      const longest = lengths.findLast(isShown) ?? 0;
      assert.ok(longest >= 20, `${longest}`);
      // Every shorter one fits too, and at the edge the line and the call agree.
      assert.ok(lengths.slice(0, longest).every(isShown));
      const said = line(named(longest));
      assert.ok(said.length <= SHOWN, said);
      assert.ok(said.includes(JSON.stringify(named(longest))), said);
      assert.match(said, /\. As a{16}$/u);
      assert.ok(takes(named(longest)));
      assert.ok(!takes(named(longest + 1)));
      assert.match(
        line(named(longest + 1)),
        /the branch's name leave no room: a person does it in GitLab/u
      );
    }
  );
}
test("a name without room is refused before anything is sent, approved or not", async () => {
  const input = { ...on, ...SHUT, name: "release-".repeat(30) };
  gate.decide("person_allows", SESSION, unprotectBranch.id, input);
  const { run, sent } = gitlab(ok({}));
  const result = await run(call(unprotectBranch, input, fromSession));
  assert.equal(result._tag, "Failure");
  assert.equal(sent.length, 0);
});
