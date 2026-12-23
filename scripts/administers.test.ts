import assert from "node:assert/strict";

import { test } from "vitest";

import { administersProblems, deniedFirst } from "./administers.ts";
import { onBehalfProblems, SAYS_IT_ACTS } from "./on-behalf.ts";
import type { ActsFor } from "./on-behalf.ts";

const ID = "cloud::script::run";

const administers: ActsFor = {
  approvedBy: undefined,
  calledBy: undefined,
  callers: undefined,
  keeps: undefined,
  describes: true,
  errors: '{"_tag":{"const":"NeedsPersonApproval"}}',
  event: false,
  id: ID,
  name: "runScript",
  onBehalf: "administers",
  readOnly: false,
  refuses: "no single approval bounds what a script may do",
};

const refuser = `export const runScriptLive = implement(\n  runScript,\n  refusing(runScript, () => new NotPossible({ route: "the console" }))\n);`;

test("an administers write served by refusing(), with its failure and describe line, passes", () => {
  assert.deepEqual(onBehalfProblems([administers], refuser), []);
});

test("an administers write that does not refuse is named, with the fix", () => {
  const [problem, ...rest] = onBehalfProblems(
    [{ ...administers, refuses: undefined }],
    `export const runScriptLive = implement(runScript, (input) => runTool(input));`
  );
  assert.equal(rest.length, 0);
  assert.match(
    problem ?? "",
    /cloud::script::run is marked onBehalf: "administers", which always refuses for now, but says no refuses\. Fix: refuses:/u
  );
});

test("an administers write served by anything but refusing() is named", () => {
  assert.match(
    onBehalfProblems(
      [administers],
      `export const runScriptLive = implement(runScript, (input) => runTool(input));`
    )[0] ?? "",
    /a handler of it is not refusing\(runScript, …\)/u
  );
});

test("an administers write that asks for a person's approval is named", () => {
  const problems = onBehalfProblems(
    [administers],
    `${refuser}\nconst later = requirePersonApproval(runScript);`
  );
  assert.ok(
    problems.some((problem) =>
      /marked onBehalf: "administers" and asks for a person's approval/u.test(
        problem
      )
    ),
    problems.join("\n")
  );
});

test("an administers write keeps NeedsPersonApproval and a describe line", () => {
  const problems = onBehalfProblems(
    [{ ...administers, describes: false, errors: "{}" }],
    refuser
  );
  assert.equal(problems.length, 2, problems.join("\n"));
  assert.match(problems[0] ?? "", /NeedsPersonApproval is not among/u);
  assert.match(problems[1] ?? "", /names no describe function/u);
});

test("an administers write takes a write off the baseline, as a spend does", () => {
  assert.ok(SAYS_IT_ACTS.has("administers"));
});

const DENIED = `version: 1\nrules:\n  # Never through an agent.\n  - "!${ID}"\n  - cloud::*\n`;

test("an administers function in agent-guard's default and denied first in the permissions passes", () => {
  assert.deepEqual(
    administersProblems({
      contracts: [{ id: ID, onBehalf: "administers" }],
      deny: [ID],
      permissions: DENIED,
    }),
    []
  );
  // A glob of agent-guard's that holds it counts, and so does a deny glob in the permissions.
  assert.deepEqual(
    administersProblems({
      contracts: [{ id: ID, onBehalf: "administers" }],
      deny: ["cloud::script::*"],
      permissions: 'version: 1\nrules:\n  - "!cloud::script::*"\n',
    }),
    []
  );
});

test("an administers function missing from agent-guard's default deny list is named", () => {
  const [problem, ...rest] = administersProblems({
    contracts: [{ id: ID, onBehalf: "administers" }],
    deny: ["secrets::*"],
    permissions: DENIED,
  });
  assert.equal(rest.length, 0);
  assert.match(
    problem ?? "",
    /cloud::script::run is marked onBehalf: "administers".*agent-guard's default deny list does not hold it\. Fix: add "cloud::script::run" to DEFAULT_DENY/u
  );
});

test("an administers function its permissions do not deny first is named: no rule, or an allow above the deny", () => {
  for (const permissions of [
    "version: 1\nrules:\n  - cloud::accounts::list\n",
    `version: 1\nrules:\n  - cloud::*\n  - "!${ID}"\n`,
    `version: 1\nrules:\n  - { function: "${ID}", action: allow }\n  - "!${ID}"\n`,
  ]) {
    const [problem, ...rest] = administersProblems({
      contracts: [{ id: ID, onBehalf: "administers" }],
      deny: [ID],
      permissions,
    });
    assert.equal(rest.length, 0, permissions);
    assert.match(
      problem ?? "",
      /iii-permissions\.yaml does not deny it before anything allows it\. Fix: add the rule "!cloud::script::run" above/u,
      permissions
    );
  }
});

test("a function with another mark is not held to the deny lists", () => {
  assert.deepEqual(
    administersProblems({
      contracts: [
        { id: "cloud::orders::place", onBehalf: "spends" },
        { id: "cloud::notes::add" },
      ],
      deny: [],
      permissions: "version: 1\nrules: []\n",
    }),
    []
  );
});

test("deniedFirst reads the first matching rule, in both of iii's forms", () => {
  const denied = deniedFirst(
    `version: 1\nrules:\n  - { function: "cloud::a", action: deny }\n  - "!cloud::b"\n  - cloud::*\n`
  );
  assert.equal(denied("cloud::a"), true);
  assert.equal(denied("cloud::b"), true);
  assert.equal(denied("cloud::c"), false);
  assert.equal(denied("other::x"), false);
});
