import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";
import { afterAll, test } from "vitest";
import { isMap, isSeq, parseDocument } from "yaml";

import { repo } from "./gate-fixtures.ts";

const workflow = parseDocument(
  readFileSync(".github/workflows/release-linux.yml", "utf-8")
);
const steps = workflow.getIn(["jobs", "pins", "steps"]);
assert.ok(isSeq(steps));
const pins = steps.items.find(
  (step) => isMap(step) && step.get("id") === "pins"
);
assert.ok(isMap(pins));
const run = Schema.decodeUnknownSync(Schema.String)(pins.get("run"));

const { root, git, commit, remove } = repo();
afterAll(remove);
const snapshot = commit({ ".node-version": "old" });
const base = commit({ ".node-version": "current" });
git("switch", "--quiet", "--detach", snapshot);
const head = commit({ feature: "change" });
const revision = (tree: string, ...parents: string[]) =>
  git(
    "commit-tree",
    `${tree}^{tree}`,
    "-m",
    "merge",
    ...parents.flatMap((sha) => ["-p", sha])
  ).trim();
git("tag", "--no-sign", "-a", "snapshot", "-m", "snapshot", snapshot);
const candidate = revision(base, base, head);
const octopus = revision(base, base, head, snapshot);
const output = path.join(root, ".git", "output");
const summary = path.join(root, ".git", "summary");

// Use real Git history and the workflow's shell.
const verify = ({
  checkout = candidate,
  sha = checkout,
  event = "pull_request",
  prBase = snapshot,
  prHead = head,
  earlier = "",
}: {
  checkout?: string;
  sha?: string;
  event?: string;
  prBase?: string;
  prHead?: string;
  earlier?: string;
}) => {
  git("switch", "--quiet", "--detach", checkout);
  writeFileSync(output, "");
  writeFileSync(summary, "");
  const result = spawnSync("bash", ["-e", "-c", run], {
    cwd: root,
    encoding: "utf-8",
    env: {
      CANDIDATE: sha,
      EARLIER: earlier,
      GITHUB_EVENT_NAME: event,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      PATH: process.env.PATH,
      PR_BASE: prBase,
      PR_HEAD: prHead,
    },
  });
  assert.ifError(result.error);
  return {
    output: readFileSync(output, "utf-8"),
    status: result.status,
    stdout: result.stdout,
    summary: readFileSync(summary, "utf-8"),
  };
};

for (const prBase of [base, snapshot]) {
  const result = verify({ prBase });
  test(`rollback uses the merge's first parent when the event base ${prBase === base ? "matches" : "is older"}`, () => {
    assert.equal(result.status, 0);
    assert.equal(result.output, `earlier=${base}\n`);
    assert.equal(result.stdout, `Rollback ${base}, candidate ${candidate}\n`);
    assert.equal(result.summary, "");
  });
}

for (const [name, options] of Object.entries({
  "wrong checkout": { sha: base },
  "wrong head": { prHead: base },
  "reversed parents": { checkout: revision(base, head, base) },
  "one parent": { checkout: base },
  "three parents": { checkout: octopus, prBase: base },
  "multiple head IDs": { checkout: octopus, prHead: `${head} ${snapshot}` },
  "unrelated base": { prBase: revision(base) },
  "newer base": { prBase: candidate },
  "missing base object": { prBase: "f".repeat(40) },
  "missing head": { prHead: "" },
  "missing base": { prBase: "" },
  "tag object": { prBase: git("rev-parse", "refs/tags/snapshot").trim() },
  "symbolic base": { prBase: "HEAD^1" },
})) {
  const result = verify(options);
  test(`release verification rejects ${name}`, () => {
    assert.ok(result.status !== null && result.status > 0);
    assert.equal(result.output, "");
    assert.equal(result.summary, "");
  });
}

// A train's prefix: two pull requests on main's tip, one of two commits. Its first parent is a commit
// that never was on main.
git("switch", "--quiet", "--detach", base);
commit({ first: "one" });
commit({ first: "two" });
const prefix = commit({ second: "one" });
{
  const event = "workflow_run";
  const result = verify({ checkout: prefix, earlier: base, event });
  test("a train rolls back to main's tip before it, not to a commit in its middle", () => {
    assert.equal(result.status, 0);
    assert.equal(result.output, `earlier=${base}\n`);
  });
  for (const [name, earlier] of Object.entries({
    "a commit off the train's history": head,
    "no commit": "main",
    "the candidate itself": prefix,
  })) {
    const refused = verify({ checkout: prefix, earlier, event });
    test(`a train refuses to roll back to ${name}`, () => {
      assert.ok(refused.status !== null && refused.status > 0);
      assert.equal(refused.output, "");
    });
  }
}

for (const event of ["schedule", "workflow_dispatch"]) {
  const result = verify({ checkout: head, event, prBase: "", prHead: "" });
  test(`${event} selects the first parent without a pull request`, () => {
    assert.equal(result.status, 0);
    assert.equal(result.output, `earlier=${snapshot}\n`);
  });
}

for (const pin of [
  ".node-version",
  "scripts/iii-release.json",
  "examples/pool-runtime/worker-compose.lock",
]) {
  git("switch", "--quiet", "--detach", base);
  const changed = commit({ [pin]: "new" });
  const checkout = revision(changed, base, changed);
  const result = verify({ checkout, prHead: changed });
  test(`a changed ${pin} warns and withholds the build pair`, () => {
    assert.equal(result.status, 0);
    assert.equal(result.output, "");
    assert.match(result.summary, /^Release rehearsal skipped\./u);
    assert.ok(result.stdout.includes(`::warning::${result.summary}`));
  });
}
