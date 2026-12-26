import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";

import { afterAll, beforeAll, test } from "vitest";

import type { Suspect } from "./lander-decision.ts";
import {
  parseSplitNote,
  SPLIT_TRAIN,
  UNPROVED_MAIN_TITLE,
} from "./lander-decision.ts";

const sha = (digit: string): string => digit.repeat(40);
const BASE = sha("0");
const NUMBERS = [1, 2, 3];
const RUN_URL = "https://github.com/owner/repo/actions/runs/77";

// GitHub as finish sees it: main moves with each merge, and only a merge pinned to the pull
// request's head goes through. `PUSHED` has a new head, `REFUSED` cannot be merged.
const gh = String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const call = args.join(" ");
const before = fs.readFileSync("calls", "utf8").split("\n");
fs.appendFileSync("calls", call + "\n");
const sha = (digit) => String(digit).repeat(40);
const merged = before.filter((line) => line.startsWith("MERGED "));
// MOVED: somebody else's commit lands on main after that many of the train's merges.
const main = process.env.MOVED === String(merged.length) ? sha(9)
  : merged.length === 0 ? sha(0) : merged.at(-1).slice(7);
const send = (value) => console.log(typeof value === "string" ? value : JSON.stringify(value));
const refuse = (status) => {
  console.error("gh: Refused (HTTP " + status + ")");
  process.exitCode = 1;
};
const limit = () => {
  console.error("gh: API rate limit exceeded (HTTP 403)");
  process.exitCode = 1;
};
const n = Number((call.match(/(?:pulls|issues)\/(\d)/) || [])[1]);
// LAST_CALL: the first merge goes through with the budget's last call, and its answer is lost.
if (process.env.LAST_CALL && call.includes("pulls/1/merge ")) {
  fs.appendFileSync("calls", "MERGED " + sha(4) + "\nLIMITED\n");
  limit();
  return;
}
// OUTAGE: from the first merge on, GitHub answers nothing.
if (process.env.OUTAGE && (call.includes("pulls/1/merge ") || before.includes("OUTAGE"))) {
  fs.appendFileSync("calls", "OUTAGE\n");
  refuse(502);
  return;
}
// LAST_DISPATCH: GitHub takes the CI run with the budget's last call.
if (process.env.LAST_DISPATCH && call.includes("ci.yml/dispatches")) {
  console.log("HTTP/2.0 200 OK\nX-RateLimit-Remaining: 0\n");
  fs.appendFileSync("calls", "LIMITED\n");
  return;
}
// The hourly budget runs out at the first call LIMITED names once something merged.
const spent = before.includes("LIMITED");
if (process.env.LIMITED && merged.length > 0 && !spent && call.includes(process.env.LIMITED)) {
  fs.appendFileSync("calls", "LIMITED\n");
  limit();
} else if (spent && !(call.includes("ci.yml/dispatches") && process.env.DISPATCH === "taken")) {
  limit();
} else if (call.includes("/jobs?") && process.env.PREFIXES) {
  // CI ran on each prefix: PREFIXES holds their conclusions, in order.
  process.env.PREFIXES.split(" ").forEach((conclusion, index) => {
    const prefix = "prefix-" + (index + 1) + " / ";
    send({ name: prefix + "by-hand", status: "completed", conclusion: "success" });
    send({ name: prefix + "all-green", status: "completed", conclusion });
  });
} else if (call.includes("/jobs?")) {
  for (const name of ["by-hand", "all-green"]) {
    send({ name: "prefix-3 / " + name, status: "completed",
      conclusion: name === "all-green" ? process.env.PROVED : "success" });
  }
} else if (call.includes("/merge ")) {
  if (String(n) === process.env.REFUSED) refuse(405);
  else if (!call.includes("sha=" + sha(n))) refuse(409);
  else {
    fs.appendFileSync("calls", "MERGED " + sha(n + 3) + "\n");
    send(sha(n + 3));
  }
} else if (call.includes("git/ref/heads/main")) {
  send(main);
} else if (call.includes("git/commits/")) {
  const digit = Number(call.match(/commits\/(\d)/)[1]);
  send(sha(String(digit - 3) === process.env.MISMATCH ? 0 : digit + 3));
} else if (call.includes("/permission")) {
  send("write");
} else if (call.includes("/comments?")) {
  send({ id: n, by: "writer", at: process.env.NOW, updatedAt: process.env.NOW,
    body: "Queued to land at " + sha(n) + "." });
} else if (/pulls\/\d --jq/.test(call)) {
  send({ baseRefName: "main", headRefName: "b" + n, headRepository: "owner/repo", stack: null,
    headRefOid: String(n) === process.env.PUSHED ? sha(9) : sha(n), state: "open" });
} else if (args[0] === "pr" && call.includes("mergeCommit")) {
  send({ state: "OPEN", mergeCommit: "" });
} else if (args[0] === "pr") {
  send({ baseRefName: "main", headRefOid: sha(args[2]), isDraft: false, state: "OPEN" });
}
`;

interface Finished {
  readonly calls: readonly string[];
  readonly merged: readonly number[];
  readonly output: string;
}

const root = mkdtempSync(path.join(tmpdir(), "lander-batch-"));
afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});

const suspect = (number: number): Suspect => ({
  head: sha(String(number)),
  number,
});
const trainOf = (rest: {
  readonly split: boolean;
  readonly suspects?: readonly Suspect[];
}): string =>
  JSON.stringify({
    base: BASE,
    pulls: NUMBERS.map((number) => ({
      ...suspect(number),
      rebased: sha(String(number + 3)),
      tree: sha(String(number + 6)),
    })),
    ...rest,
  });
/** A split train of the first three of a red batch of five, with these conclusions. */
const splitOf = (PREFIXES: string) => ({
  LAND_TRAIN: trainOf({
    split: true,
    suspects: [1, 2, 3, 4, 5].map((number) => suspect(number)),
  }),
  PREFIXES,
  PROVED: PREFIXES.includes("failure") ? "failure" : "success",
});

const finish = async (
  options: Readonly<Record<string, string>>
): Promise<Finished> => {
  const directory = mkdtempSync(path.join(root, "run-"));
  writeFileSync(path.join(directory, "gh"), gh, { mode: 0o755 });
  writeFileSync(path.join(directory, "calls"), "");
  const run = spawn(
    process.execPath,
    [path.resolve("scripts/lander.ts"), "finish"],
    {
      cwd: directory,
      env: {
        GITHUB_REPOSITORY: "owner/repo",
        GITHUB_RUN_ID: "77",
        LAND_FINISH_STARTED: String(Math.floor(Date.now() / 1000)),
        LAND_PROVED: options.PROVED ?? "success",
        LAND_RUN_URL: RUN_URL,
        LAND_TRAIN: trainOf({ split: false }),
        NOW: new Date().toISOString(),
        PATH: [
          directory,
          path.dirname(process.execPath),
          process.env.PATH,
        ].join(path.delimiter),
        PROVED: "success",
        ...options,
      },
    }
  );
  const [stdout, stderr] = await Promise.all([
    text(run.stdout),
    text(run.stderr),
    run.exitCode === null ? once(run, "close") : [],
  ]);
  const calls = readFileSync(path.join(directory, "calls"), "utf-8").split(
    "\n"
  );
  return {
    calls,
    merged: calls.flatMap((call) =>
      call.startsWith("MERGED ") ? [Number(call.slice(7, 8)) - 3] : []
    ),
    output: `${stdout}${stderr}`,
  };
};

let green: Finished;
let splitGreen: Finished;
let splitRed: Finished;
let splitLimited: Finished;
let movedRed: Finished;
let movedGreen: Finished;
let movedLater: Finished;
let red: Finished;
let pushed: Finished;
let refused: Finished;
let limited: Finished[];
let unstarted: Finished;
let unanswered: Finished;
let mismatched: Finished;
let outage: Finished;
let lastDispatch: Finished;
// Side by side, each in a folder of its own: one after the other they outlast a slow machine's hook.
beforeAll(async () => {
  [green, red, pushed, refused, unstarted, unanswered] = await Promise.all([
    finish({}),
    finish({ PROVED: "failure" }),
    finish({ PUSHED: "3" }),
    finish({ REFUSED: "2" }),
    finish({ LIMITED: "git/commits/4" }),
    finish({ LAST_CALL: "yes" }),
  ]);
});
// A limit at the read of the next one, at the tree of the first, and at the first one's comment;
// then the last one of the batch on main with another tree, the budget ending at the dispatch.
beforeAll(async () => {
  [mismatched, outage, lastDispatch, ...limited] = await Promise.all([
    finish({ LIMITED: "ci.yml/dispatches", MISMATCH: "3" }),
    finish({ OUTAGE: "yes" }),
    finish({ LAST_DISPATCH: "yes", REFUSED: "2" }),
    ...["pulls/2 --jq", "git/commits/4", "issues/1/comments -f"].map(
      async (LIMITED) => await finish({ DISPATCH: "taken", LIMITED })
    ),
  ]);
});

beforeAll(async () => {
  [splitGreen, splitRed, splitLimited] = await Promise.all([
    finish(splitOf("success success success")),
    finish(splitOf("success failure failure")),
    finish({ ...splitOf("success failure failure"), LIMITED: "git/commits/4" }),
  ]);
});

beforeAll(async () => {
  [movedRed, movedGreen, movedLater] = await Promise.all([
    finish({ ...splitOf("success failure failure"), MOVED: "0" }),
    finish({ ...splitOf("success success success"), MOVED: "0" }),
    finish({ ...splitOf("success success success"), MOVED: "1" }),
  ]);
});

/** The suspects a finish leaves to the next train, as the next pick reads them. */
const suspectsLeft = (run: Finished): readonly number[] | undefined => {
  const start = `::error title=${SPLIT_TRAIN}::`;
  const note = run.output.split("\n").find((line) => line.startsWith(start));
  return parseSplitNote(note?.slice(start.length) ?? "")?.map(
    (each) => each.number
  );
};
const verdicts = (run: Finished): readonly string[] =>
  run.calls.filter((call) => call.includes("body=Not landed at"));

test("a green batch lands whole, in order, each saying what it was proved with", () => {
  assert.deepEqual(green.merged, NUMBERS, green.output);
  const landed = green.calls.filter((call) => call.includes("body=Landed as"));
  assert.equal(landed.length, 3);
  assert.match(landed[1] ?? "", /CI passed on it in one run with #1, #3,/u);
  assert.ok(!green.calls.some((call) => call.includes("ci.yml/dispatches")));
});

test("a red batch lands nothing, blames nobody, and has the next run split it", () => {
  assert.deepEqual(red.merged, [], red.output);
  assert.deepEqual(verdicts(red), []);
  assert.ok(
    red.output.includes(
      `::error title=${SPLIT_TRAIN}::CI was red on #1, #2, #3`
    )
  );
});

test("a red batch names its pull requests to the next train, and a green one none", () => {
  assert.deepEqual(suspectsLeft(red), NUMBERS, red.output);
  assert.ok(!green.output.includes(SPLIT_TRAIN));
});

test("a split train hands on the suspects it did not settle", () => {
  assert.deepEqual(splitGreen.merged, NUMBERS, splitGreen.output);
  assert.deepEqual(suspectsLeft(splitGreen), [4, 5]);
  // 1 lands and 2 gets its verdict; 3, untested without 2, stays one, as do those not in the train.
  assert.deepEqual(splitRed.merged, [1], splitRed.output);
  assert.equal(verdicts(splitRed).length, 1);
  assert.deepEqual(suspectsLeft(splitRed), [3, 4, 5]);
  // A rate limit before the verdict on 2: it has none, so it stays one.
  assert.deepEqual(verdicts(splitLimited), []);
  assert.deepEqual(suspectsLeft(splitLimited), [2, 3, 4, 5]);
});

test("a suspect that passed but did not land, since main moved, stays one", () => {
  for (const run of [movedRed, movedGreen]) {
    assert.deepEqual(run.merged, [], run.output);
    assert.deepEqual(verdicts(run), []);
    assert.deepEqual(suspectsLeft(run), [1, 2, 3, 4, 5]);
  }
  assert.deepEqual(movedLater.merged, [1], movedLater.output);
  assert.deepEqual(suspectsLeft(movedLater), [2, 3, 4, 5]);
});

test("one pushed to while the batch was proved keeps the others back too", () => {
  assert.deepEqual(pushed.merged, [], pushed.output);
  assert.match(pushed.output, /None of the batch lands: #3 no longer may/u);
  assert.deepEqual(verdicts(pushed), []);
});

test("a batch that stops halfway has CI run on main as it is then", () => {
  assert.deepEqual(refused.merged, [1], refused.output);
  assert.equal(verdicts(refused).length, 1);
  assert.ok(refused.calls.some((call) => call.includes("ci.yml/dispatches")));
  assert.match(refused.output, /Only 1 of the 3 proved together landed/u);
});

test("a rate limit halfway through a batch still has CI run on main", () => {
  for (const run of limited) {
    assert.deepEqual(run.merged, [1], run.output);
    assert.ok(run.calls.some((call) => call.includes("ci.yml/dispatches")));
    assert.match(run.output, /Only 1 of the 3 proved together landed/u);
  }
});

test("when GitHub does not take that either, the run says so", () => {
  assert.deepEqual(unstarted.merged, [1], unstarted.output);
  assert.ok(
    unstarted.output.includes(`::error title=${UNPROVED_MAIN_TITLE}::`)
  );
  assert.match(unstarted.output, /unsaid=true/u);
  // Nor is a merge silent whose answer never came back.
  assert.deepEqual(unanswered.merged, [1], unanswered.output);
  assert.ok(
    unanswered.output.includes(`::error title=${UNPROVED_MAIN_TITLE}::`)
  );
  assert.match(unanswered.output, /unsaid=true/u);
});

const unproved = (run: Finished): number =>
  run.output.split(`::error title=${UNPROVED_MAIN_TITLE}::`).length - 1;

test("main holding another tree than the proved one is never silent", () => {
  assert.deepEqual(mismatched.merged, NUMBERS, mismatched.output);
  assert.equal(unproved(mismatched), 1);
  assert.match(mismatched.output, /::error title=Lander landed unmatched::#3/u);
  assert.match(mismatched.output, /unsaid=true/u);
});

test("an outage at the merge says once that main has to be checked", () => {
  assert.equal(unproved(outage), 1, outage.output);
  assert.match(outage.output, /did not say whether #1 merged/u);
});

test("a CI run GitHub took with the last call raises no false alarm", () => {
  assert.deepEqual(lastDispatch.merged, [1], lastDispatch.output);
  assert.equal(unproved(lastDispatch), 0, lastDispatch.output);
  assert.doesNotMatch(lastDispatch.output, /start it by hand/u);
  assert.equal(unproved(unstarted), 1);
  assert.equal(unproved(unanswered), 1);
});
