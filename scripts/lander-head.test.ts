import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, test } from "vitest";

import { PINS } from "./land-decision.ts";
import { SPLIT_TRAIN, splitNote } from "./lander-decision.ts";
import type { Suspect } from "./lander-decision.ts";
import { MOST_READ } from "./lander-queue.ts";

// Run pick against a local origin. Only GitHub's API is simulated. The second read
// happens after Git has returned a different commit for the pull ref.
const gh = String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const calls = fs.readFileSync("calls", "utf8").split("\n");
const call = args.join(" ");
fs.appendFileSync("calls", call + "\n");
const again = calls.includes(call);
const heads = JSON.parse(process.env.HEADS);
const at = process.env.NOW;
const comment = (n) => ({
  id: n, by: "writer", body: "Queued to land at " + heads[n] + ".", at, updatedAt: at
});
const stacks = JSON.parse(process.env.STACKS);
const send = value => console.log(JSON.stringify(value));
if (args.includes("graphql")) {
  const nodes = Object.keys(heads).map(Number).map(number => ({
    __typename: "PullRequest", number, state: "OPEN", updatedAt: at,
    headRefOid: heads[number], baseRefName: "main", isDraft: false,
    stack: stacks[number] ? { number: stacks[number] } : null,
    comments: { pageInfo: { hasPreviousPage: false }, nodes: [{
      author: { login: "writer" }, authorAssociation: "OWNER", databaseId: number,
      body: comment(number).body, createdAt: at, updatedAt: at
    }] }
  }));
  send({ data: { repository: { pullRequests: {
    nodes, pageInfo: { hasNextPage: false, endCursor: null }
  } } } });
} else if (call.includes("/issues?labels=")) {
  for (const number of Object.keys(heads)) {
    send({ number: Number(number), state: "open", updatedAt: at });
  }
} else if (/\/pulls\/\d+ --jq \.stack/.test(call)) {
  console.log(call.includes("/pulls/17 ") ? "54" : "");
} else if (/\/pulls\/\d+ --jq "/.test(call)) {
  const n = Number(call.match(/pulls\/(\d+)/)[1]);
  if (n === 22) {
    console.error("gh: Bad Gateway (HTTP 502)");
    process.exitCode = 1;
  } else {
    console.log(heads[n] + " " + ({ 21: "false", 23: "null", 25: "false" }[n] || "true"));
  }
} else if (call.includes("/unstack")) {
  const status = { 51: 200, 52: 422, 53: 409, 54: 200, 55: 404 }[call.match(/stacks\/(\d+)/)[1]];
  if (status !== 200) {
    console.error("gh: Refused (HTTP " + status + ")");
    process.exitCode = 1;
  }
} else if (call.includes("land.yml/runs?") && process.env.PREVIOUS) {
  send({ id: 41, conclusion: "failure", createdAt: at, event: "schedule", headBranch: "main",
    path: ".github/workflows/land.yml", headRepository: "owner/repo", repository: "owner/repo",
    checkSuiteId: 410, runStartedAt: at, updatedAt: at });
} else if (call.includes("check-suites/410/")) {
  send({ id: 411, name: "finish", status: "completed", conclusion: "failure", startedAt: at,
    completedAt: at, annotationsCount: 1 });
} else if (call.includes("check-runs/411/annotations")) {
  send({ title: process.env.PREVIOUS, message: process.env.NOTE });
} else if (call.includes("/permission")) {
  console.log("write");
} else if (call.includes("/comments?")) {
  const n = Number(call.match(/issues\/(\d+)/)[1]);
  if (n === 26) {
    console.error("gh: Bad Gateway (HTTP 502)");
    process.exitCode = 1;
    return;
  }
  send(comment(n));
  if (n === 20) {
    const { execFileSync } = require("node:child_process");
    execFileSync("git", ["-C", "../origin", "update-ref", "refs/heads/main", process.env.WORKFLOW]);
  }
  if (again && n === 3) {
    send({ ...comment(n), id: 30, body: "Not landed at " + heads[n] + ": cancelled." });
  }
} else if (args[0] === "pr") {
  const n = Number(args[2]);
  if (n === 12) {
    const { execFileSync } = require("node:child_process");
    execFileSync("git", ["-C", "../origin", "update-ref", "refs/pull/11/head", process.env.MOVED]);
  }
  if (again && n === 10) {
    console.error("gh: API rate limit exceeded (HTTP 403)");
    process.exitCode = 1;
  } else if (again && n === 4) {
    console.error("gh: Internal Server Error (HTTP 500)");
    process.exitCode = 1;
  } else {
    send({ baseRefName: "main", isDraft: false, state: again && n === 5 ? "CLOSED" : "OPEN",
      headRefOid: again && n === 2 ? process.env.MOVED : heads[n] });
  }
} else if (call.includes("/statuses?")) {
  send({ context: "build", state: again && call.includes(heads[6]) ? "pending" : "success" });
}
`;

const setup = () => {
  const directory = mkdtempSync(path.join(tmpdir(), "lander-head-"));
  const origin = path.join(directory, "origin");
  const checkout = path.join(directory, "checkout");
  const env = {
    GIT_ALLOW_PROTOCOL: "file",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    HOME: directory,
    PATH: [directory, path.dirname(process.execPath), process.env.PATH].join(
      path.delimiter
    ),
  };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Writer",
        "-c",
        "user.email=writer@example.org",
        ...args,
      ],
      {
        cwd,
        env,
        encoding: "utf-8",
      }
    ).trim();
  const remote = (...args: string[]) => git(origin, ...args);
  const cleanup = () => {
    rmSync(directory, { force: true, recursive: true });
  };
  try {
    mkdirSync(origin);
    mkdirSync(checkout);
    remote("init", "-q", "-b", "main");
    remote("commit", "-qm", "base", "--allow-empty");
    const base = remote("rev-parse", "HEAD");
    const commit = (name: string, file = name, content = name) => {
      remote("switch", "-qc", name, base);
      mkdirSync(path.dirname(path.join(origin, file)), { recursive: true });
      writeFileSync(path.join(origin, file), content);
      remote("add", file);
      remote("commit", "-qm", name);
      return remote("rev-parse", "HEAD");
    };
    const stale = commit("old");
    const head = commit("topic");
    const normal = commit("normal");
    const missing = "f".repeat(40);
    const workflow = commit("workflow", ".github/workflows/ci.yml");
    const pins = commit(
      "pins",
      PINS,
      JSON.stringify({ "a.ts": { sha256: "aa", skips: [] } })
    );
    const checks = commit("checks", "scripts/check-public.ts", "export {};");
    const heads = {
      1: missing,
      2: head,
      3: head,
      4: head,
      5: head,
      6: commit("pending"),
      7: head,
    };
    for (const number of Object.keys(heads)) {
      remote("update-ref", `refs/pull/${number}/head`, stale);
    }
    remote("update-ref", "refs/pull/8/head", normal);
    remote("update-ref", "refs/pull/9/head", stale);
    remote("update-ref", "refs/pull/10/head", stale);
    remote("update-ref", "refs/pull/11/head", head);
    remote("update-ref", "refs/pull/12/head", normal);
    remote("update-ref", "refs/pull/19/head", head);
    remote("update-ref", "refs/pull/23/head", head);
    remote("update-ref", "refs/pull/27/head", checks);
    remote("update-ref", "refs/pull/28/head", normal);
    for (const number of [13, 14, 15, 17, 18, 20, 21, 22]) {
      remote("update-ref", `refs/pull/${number}/head`, normal);
    }
    git(checkout, "init", "-q", "-b", "main");
    git(checkout, "remote", "add", "origin", origin);
    writeFileSync(path.join(directory, "gh"), gh, { mode: 0o755 });
    const read = (file: string) =>
      readFileSync(path.join(checkout, file), "utf-8");
    // Two commits on one line land, rebased as GitHub does it; what was opened on them still has
    // the originals, which do not replay onto their own result.
    const landLower = (): string => {
      const write = (name: string, value: string) => {
        writeFileSync(path.join(origin, name), value);
        remote("add", name);
        remote("commit", "-qm", `${name} ${value}`);
      };
      remote("switch", "-qc", "lower", base);
      write("line", "one");
      write("line", "two");
      remote("switch", "-qc", "upper");
      write("own", "own");
      const upper = remote("rev-parse", "HEAD");
      remote("update-ref", "refs/pull/16/head", upper);
      remote("switch", "-q", "main");
      write("moved", "moved");
      remote("cherry-pick", `${base}..lower`);
      return upper;
    };
    const run = (
      queued: Record<number, string>,
      stacks: Record<number, number> = {},
      previous = "",
      started = "",
      note = ""
    ) => {
      for (const file of ["calls", "summary", "output"]) {
        writeFileSync(path.join(checkout, file), "");
      }
      const log = execFileSync(
        process.execPath,
        [path.resolve("scripts/lander.ts"), "pick"],
        {
          cwd: checkout,
          encoding: "utf-8",
          env: {
            ...env,
            GITHUB_OUTPUT: path.join(checkout, "output"),
            GITHUB_REPOSITORY: "owner/repo",
            GITHUB_RUN_ID: "42",
            GITHUB_SHA: started,
            GITHUB_STEP_SUMMARY: path.join(checkout, "summary"),
            HEADS: JSON.stringify(queued),
            MOVED: stale,
            NOTE: note,
            NOW: new Date().toISOString(),
            PREVIOUS: previous,
            STACKS: JSON.stringify(stacks),
            WORKFLOW: workflow,
          },
        }
      );
      const tree = remote(
        "for-each-ref",
        "--format=%(tree)",
        "refs/heads/land-queue/train-42-1"
      );
      return {
        calls: read("calls"),
        log,
        output: read("output"),
        summary: read("summary"),
        tree,
      };
    };
    // Pull request 20's queue entry is read, and somebody merges a workflow by hand meanwhile.
    const overtakenRun = () => {
      const main = remote("rev-parse", "main");
      try {
        return run({ 20: normal }, {}, "", main);
      } finally {
        remote("update-ref", "refs/heads/main", main);
      }
    };
    // Main changed a line that 24 puts back, and 25 was made before: it fits only behind 24.
    const fitsBehindRun = () => {
      const main = remote("rev-parse", "main");
      const write = (value: string) => {
        writeFileSync(path.join(origin, "shared"), value);
        remote("add", "shared");
        remote("commit", "-qm", `shared ${value}`);
        return remote("rev-parse", "HEAD");
      };
      remote("switch", "-q", "--detach", base);
      const before = write("before");
      const later = write("changed by main");
      const back = write("before");
      remote("switch", "-q", "--detach", before);
      const behind = write("changed by 25");
      remote("update-ref", "refs/pull/24/head", back);
      remote("update-ref", "refs/pull/25/head", behind);
      remote("update-ref", "refs/heads/main", later);
      try {
        return run({ 24: back, 25: behind }, {}, "Anything else");
      } finally {
        remote("update-ref", "refs/heads/main", main);
      }
    };
    return {
      cleanup,
      fitsBehindRun,
      overtakenRun,
      head,
      heads,
      landLower,
      missing,
      normal,
      run,
      stale,
      tree: remote("rev-parse", `${head}^{tree}`),
      pins,
      checks,
      workflow,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
};

type Fixture = ReturnType<typeof setup>;
type PickResult = ReturnType<Fixture["run"]>;
let fixture: Fixture;
let ordinary: PickResult;
let limited: PickResult;
let blocked: PickResult;
let pinned: PickResult;
let checksChanged: PickResult;
let movedLate: PickResult;
let recovered: PickResult;
let stacked: PickResult;
let alreadyGone: PickResult;
let refused: PickResult;
let leftovers: PickResult;
let upper: string;
let batch: PickResult;
let split: PickResult;
let suspectOnly: PickResult;
let pushedSuspect: PickResult;
let unreadySuspect: PickResult;
let unreadSuspect: PickResult;
let unknownSuspects: PickResult;
let overtaken: PickResult;
let notRebaseable: PickResult;
let noWord: PickResult;
let fitsBehind: PickResult;
let refusedBehind: PickResult;

// Five picks together can exceed Vitest's hook timeout. Keep their order on
// one origin: the rate-limited pick must leave the ordinary pick's tree intact.
beforeAll(() => {
  fixture = setup();
});
afterAll(() => {
  fixture?.cleanup();
});

beforeAll(() => {
  ordinary = fixture.run({ 8: fixture.normal });
  limited = fixture.run({ 8: fixture.normal, 10: fixture.head });
});

beforeAll(() => {
  blocked = fixture.run({ 9: fixture.workflow });
  pinned = fixture.run({ 9: fixture.pins });
});

beforeAll(() => {
  const { checks, normal } = fixture;
  checksChanged = fixture.run({ 27: checks, 28: normal }, {}, "Anything else");
});

beforeAll(() => {
  movedLate = fixture.run({ 11: fixture.head, 12: fixture.normal });
});

beforeAll(() => {
  recovered = fixture.run(fixture.heads);
});

beforeAll(() => {
  const { normal } = fixture;
  refused = fixture.run(
    { 14: normal, 15: normal, 17: normal },
    { 14: 52, 15: 53, 17: 54 }
  );
});

beforeAll(() => {
  stacked = fixture.run({ 13: fixture.normal }, { 13: 51 });
});

beforeAll(() => {
  alreadyGone = fixture.run({ 18: fixture.normal }, { 18: 55 });
});

beforeAll(() => {
  const both = { 13: fixture.normal, 19: fixture.head };
  batch = fixture.run(both, {}, "Anything else");
  split = fixture.run(both, {}, SPLIT_TRAIN);
});

/** A pick after a red batch that held these. */
const pickAfter = (
  queued: Record<number, string>,
  ...suspects: readonly Suspect[]
): PickResult =>
  fixture.run(queued, {}, SPLIT_TRAIN, "", splitNote("CI was red", suspects));

// One pick a hook: two can outlast a hook's time on a busy machine.
beforeAll(() => {
  const { head, normal, stale } = fixture;
  suspectOnly = pickAfter(
    { 9: stale, 13: normal, 19: head },
    { head, number: 19 },
    { head: normal, number: 13 }
  );
});

beforeAll(() => {
  const { head, normal, stale } = fixture;
  pushedSuspect = pickAfter(
    { 13: normal, 19: head },
    { head: stale, number: 19 }
  );
});

beforeAll(() => {
  const { missing, normal } = fixture;
  unreadySuspect = pickAfter(
    { 1: missing, 13: normal },
    { head: missing, number: 1 }
  );
});

beforeAll(() => {
  const { heads, normal } = fixture;
  // The checks of 6 change between the two reads a stale pull ref costs.
  unreadSuspect = pickAfter(
    { 6: heads[6], 13: normal },
    { head: heads[6], number: 6 }
  );
});

beforeAll(() => {
  const { head, normal } = fixture;
  // Listed but queued at no head, as many as leave the last one, 99, past what a pick reads.
  const fillers = Object.fromEntries(
    Array.from({ length: MOST_READ - 2 }, (_, index) => [30 + index, ""])
  );
  // The comments of 26 cannot be read.
  unknownSuspects = pickAfter(
    { ...fillers, 13: normal, 26: head, 99: head },
    { head, number: 26 },
    { head, number: 99 }
  );
});

beforeAll(() => {
  overtaken = fixture.overtakenRun();
});

beforeAll(() => {
  notRebaseable = fixture.run(
    { 21: fixture.normal, 23: fixture.head },
    {},
    "Anything else"
  );
});

beforeAll(() => {
  refusedBehind = fixture.run(
    { 19: fixture.head, 21: fixture.normal },
    {},
    "Anything else"
  );
});

beforeAll(() => {
  fitsBehind = fixture.fitsBehindRun();
});

beforeAll(() => {
  noWord = fixture.run(
    { 22: fixture.normal, 23: fixture.head },
    {},
    "Anything else"
  );
});

/** The prefixes a pick has CI run on. */
const prefixesOf = (run: PickResult): readonly string[] =>
  [...run.output.matchAll(/"prefix":(?<prefix>\d)/gu)].map(
    (match) => match.groups?.prefix ?? ""
  );

test("pick has CI run once on a batch, and on each prefix after a red one", () => {
  assert.deepEqual(prefixesOf(batch), ["2"], batch.log);
  assert.match(batch.output, /"split":false/u);
  assert.deepEqual(prefixesOf(split), ["1", "2"], split.log);
  assert.match(split.output, /"split":true/u);
});

test("after a red batch a pick takes only its suspects, oldest first, though another was queued before", () => {
  assert.deepEqual(prefixesOf(suspectOnly), ["1", "2"], suspectOnly.log);
  assert.match(suspectOnly.log, /#13: .*prefix-1\n/u);
  assert.match(suspectOnly.log, /#19: .*prefix-2\n/u);
  assert.ok(!suspectOnly.output.includes('"number":9,'));
  assert.match(suspectOnly.output, /"split":true/u);
  assert.match(suspectOnly.log, /Suspects of a red batch: #13, #19; this/u);
});

test("a suspect pushed to since is an ordinary one, and with none left the train is a batch", () => {
  assert.deepEqual(prefixesOf(pushedSuspect), ["2"], pushedSuspect.log);
  assert.match(pushedSuspect.output, /"split":false,"suspects":\[\]/u);
});

test("a suspect that cannot be proved now holds nobody up, and stays one", () => {
  const { heads, missing } = fixture;
  const cases = [
    [unreadySuspect, 1, missing, /None of the suspects can be proved now/u],
    [unreadSuspect, 6, heads[6], /is not known this time: the rest/u],
  ] as const;
  for (const [run, number, head, says] of cases) {
    assert.match(run.log, says);
    assert.ok(run.output.includes('"number":13'), run.log);
    assert.ok(
      run.output.includes(
        `"split":false,"suspects":[{"head":"${head}","number":${number}}]`
      )
    );
  }
});

test("a suspect whose comments, or that itself, a pick could not read stays one", () => {
  const { head } = fixture;
  assert.match(unknownSuspects.log, /1 more listed pull requests are read by/u);
  assert.match(
    unknownSuspects.log,
    /passed over #26 \(queue state unreadable/u
  );
  assert.deepEqual(prefixesOf(unknownSuspects), ["1"], unknownSuspects.log);
  assert.ok(unknownSuspects.output.includes('"number":13'));
  assert.ok(
    unknownSuspects.output.includes(
      `"suspects":[{"head":"${head}","number":26},{"head":"${head}","number":99}]`
    )
  );
});

// Last: it moves main.
beforeAll(() => {
  upper = fixture.landLower();
  leftovers = fixture.run({ 16: upper });
});

test("a pull request in a GitHub stack is taken out of it before CI", () => {
  assert.match(
    stacked.calls,
    /-X POST repos\/owner\/repo\/stacks\/51\/unstack/u
  );
  assert.ok(stacked.output.includes(`"head":"${fixture.normal}","number":13`));
  assert.doesNotMatch(ordinary.calls, /unstack/u);
  // A stack somebody dissolved first is a 404, and the pull request read again is in none.
  assert.ok(
    alreadyGone.output.includes(`"head":"${fixture.normal}","number":18`)
  );
});

test("a workflow merged while pick reads the queue leaves the train to a run that has it", () => {
  assert.match(
    overtaken.log,
    /Main's workflows changed since this run started/u
  );
  assert.equal(overtaken.output, "");
  assert.equal(overtaken.tree, "");
  assert.match(overtaken.calls, /land\.yml\/dispatches/u);
});

test("one GitHub cannot rebase is turned away before CI, and the others go on", () => {
  assert.ok(
    notRebaseable.calls.includes(
      `body=Not landed at ${fixture.normal}: GitHub cannot rebase it onto main, though git can`
    )
  );
  assert.ok(!notRebaseable.output.includes('"number":21'));
  assert.ok(
    notRebaseable.output.includes(`"head":"${fixture.head}","number":23`)
  );
});

test("one GitHub cannot rebase is turned away behind others too, when git can put it on main", () => {
  assert.ok(
    refusedBehind.calls.includes(
      `body=Not landed at ${fixture.normal}: GitHub cannot rebase it onto main`
    )
  );
  assert.ok(refusedBehind.output.includes('"number":19'));
  assert.ok(!refusedBehind.output.includes('"number":21'));
});

test("one that fits only behind another of its train is not turned away for GitHub's word on main", () => {
  assert.ok(!fitsBehind.calls.includes("body=Not landed"));
  assert.ok(fitsBehind.output.includes('"number":24'));
  assert.ok(fitsBehind.output.includes('"number":25'));
});

test("no answer about rebasing, or one GitHub still works out, turns nobody away", () => {
  assert.ok(!noWord.calls.includes("body=Not landed"));
  assert.ok(noWord.output.includes('"number":22'));
  assert.ok(noWord.output.includes('"number":23'));
});

test("a stack GitHub will not dissolve costs no proof", () => {
  assert.ok(
    refused.calls.includes(
      `body=Not landed at ${fixture.normal}: it is in a stack GitHub does not let the lander dissolve (HTTP 422)`
    )
  );
  // One being changed at that moment stays queued.
  assert.match(refused.log, /#15 waits: GitHub did not dissolve its stack 53/u);
  // One GitHub left in its stack is turned down too, not proved.
  assert.match(refused.calls, /GitHub still has it in stack 54/u);
  assert.equal(refused.calls.match(/body=Not landed/gu)?.length, 2);
  assert.equal(refused.output, "");
  assert.equal(refused.tree, "");
});

test("commits that landed with the one below are found before CI when GitHub could not replay them", () => {
  assert.ok(
    leftovers.calls.includes(
      `body=Not landed at ${upper}: it does not go cleanly onto main's`
    ),
    leftovers.log
  );
  assert.equal(leftovers.output, "");
});

test("a matching pull ref needs only the usual candidate read", () => {
  const { normal } = fixture;
  assert.equal(ordinary.calls.match(/pr view 8 /gu)?.length, 1);
  assert.ok(ordinary.output.includes(`"head":"${normal}","number":8`));
});

test("a stale pull ref proves the queued commit and pushes its tree", () => {
  const { head, tree, stale } = fixture;
  assert.ok(
    recovered.output.includes(`"head":"${head}","number":7`),
    recovered.log
  );
  assert.ok(recovered.output.includes(`"tree":"${tree}"`));
  assert.equal(recovered.tree, tree);
  assert.ok(!recovered.output.includes(stale));
});

test("a missing commit is visible and does not block the next entry", () => {
  const { missing } = fixture;
  assert.match(recovered.log, /::warning.*#1 /u);
  assert.ok(recovered.summary.includes(missing));
  assert.match(recovered.log, /#7: .*prefix-1/u);
});

test("movement, cancellation, a failed read, closure and pending CI cannot use a stale ref", () => {
  assert.match(recovered.log, /#2 .*moved/u);
  assert.equal(recovered.calls.match(/issues\/3\/comments\?/gu)?.length, 2);
  for (const number of [2, 4, 5, 6, 7]) {
    assert.equal(
      recovered.calls.match(new RegExp(`pr view ${number} `, "gu"))?.length,
      2
    );
  }
  assert.doesNotMatch(recovered.calls, /body=Not landed/u);
  assert.doesNotMatch(recovered.output, /"number":[1-6]/u);
});

test("a workflow change behind a stale ref still needs a manual merge", () => {
  const { workflow } = fixture;
  assert.ok(
    blocked.calls.includes(
      `body=Not landed at ${workflow}: it changes GitHub workflows`
    )
  );
  assert.equal(blocked.tree, "");
  assert.equal(blocked.output, "");
});

test("a pin is refused by the lander itself, whatever the head's own checks say", () => {
  assert.ok(
    pinned.calls.includes(
      `body=Not landed at ${fixture.pins}: it adds or changes a pin in \`${PINS}\` (\`a.ts\`), which`
    ),
    pinned.log
  );
  assert.equal(pinned.tree, "");
  assert.equal(pinned.output, "");
});

test("a change to the checks' own code is refused by the lander itself, and the one behind it goes on", () => {
  const { checks, normal } = fixture;
  assert.ok(
    checksChanged.calls.includes(
      `body=Not landed at ${checks}: it changes the checks' own code (\`scripts/check-public.ts\`), which the lander does not land: send its number and head for an independent read and merge it by hand`
    ),
    checksChanged.log
  );
  assert.equal(checksChanged.calls.match(/body=Not landed/gu)?.length, 1);
  assert.ok(!checksChanged.output.includes('"number":27'));
  assert.ok(checksChanged.output.includes(`"head":"${normal}","number":28`));
});

test("a rate limit during fallback pauses before cleanup or staging any ready head", () => {
  assert.equal(limited.output, "paused=true\n");
  assert.equal(limited.tree, ordinary.tree);
  assert.match(limited.log, /git_push=0/u);
  assert.doesNotMatch(limited.calls, /body=Not landed/u);
});

test("a push during the remaining API reads prevents staging the earlier head", () => {
  const { normal, head } = fixture;
  assert.ok(
    movedLate.output.includes(`"head":"${normal}","number":12`),
    movedLate.log
  );
  assert.ok(!movedLate.output.includes(head));
  assert.doesNotMatch(movedLate.calls, /body=Not landed/u);
});
