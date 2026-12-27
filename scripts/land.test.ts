import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { onTestFinished, test } from "vitest";

import { repo } from "./gate-fixtures.ts";
import type { Check } from "./land-decision.ts";
import {
  byHandState,
  checkState,
  pinsAddedOrChanged,
  pinsAtResult,
} from "./land-decision.ts";
import type { LandIo } from "./land.ts";
import { checksCodeOf, main } from "./land.ts";
import type { SeenComment } from "./lander-queue.ts";
import { LABEL, queueEntry } from "./lander-queue.ts";

test("the by-hand merge rule accounts for its intentionally failing gate", () => {
  const landing = readFileSync(
    path.resolve(import.meta.dirname, "../docs/landing.md"),
    "utf-8"
  );
  assert.match(
    landing,
    /every check green except by-hand, whose only findings are the by-hand messages, which the independent read covers/u
  );
});

const green: readonly Check[] = [
  { conclusion: "SUCCESS", name: "check", status: "COMPLETED" },
  { conclusion: "SKIPPED", name: "readme", status: "COMPLETED" },
  { conclusion: "SUCCESS", name: "CI / by-hand", status: "COMPLETED" },
  { context: "Vercel", state: "SUCCESS" },
];

const text = (conclusion: string, completedAt: string): Check => ({
  completedAt,
  conclusion,
  name: "text",
  status: "COMPLETED",
});

test("passed, skipped by design and successful statuses all count as passed", () => {
  assert.deepEqual(checkState(green), {
    checks: green,
    failed: [],
    pending: [],
  });
});

test("the by-hand gate must be present and succeed", () => {
  assert.equal(byHandState(green), "passed");
  assert.equal(
    byHandState([
      { conclusion: "FAILURE", name: "by-hand", status: "COMPLETED" },
    ]),
    "failed"
  );
  assert.equal(byHandState([]), "missing");
  assert.equal(
    byHandState([{ name: "by-hand", status: "IN_PROGRESS" }]),
    "pending"
  );
});

test("a check still running or queued is pending, by name", () => {
  const state = checkState([
    ...green,
    { name: "static", status: "IN_PROGRESS" },
    { context: "deploy", state: "PENDING" },
  ]);
  assert.deepEqual(state.pending, ["static", "deploy"]);
  assert.deepEqual(state.failed, []);
});

test("a check that failed, was cancelled or errored did not pass, by name", () => {
  const state = checkState([
    ...green,
    {
      completedAt: "2026-12-13T10:00:00Z",
      conclusion: "FAILURE",
      name: "static",
      status: "COMPLETED",
    },
    {
      completedAt: "2026-12-13T10:00:00Z",
      conclusion: "CANCELLED",
      name: "pack",
      status: "COMPLETED",
    },
    { context: "deploy", state: "ERROR" },
  ]);
  assert.deepEqual(state.failed, ["static", "pack", "deploy"]);
});

test("a check that failed and then passed on the same head counts its newest run", () => {
  assert.deepEqual(
    checkState([
      ...green,
      text("SUCCESS", "2026-12-13T10:00:00Z"),
      text("FAILURE", "2026-12-13T10:05:00Z"),
      text("SUCCESS", "2026-12-13T10:09:00Z"),
    ]).failed,
    []
  );
  assert.deepEqual(
    checkState([
      ...green,
      text("SUCCESS", "2026-12-13T10:00:00Z"),
      text("FAILURE", "2026-12-13T10:05:00Z"),
    ]).failed,
    ["text"]
  );
});

test("a check re-running after it finished counts as still running", () => {
  const state = checkState([
    ...green,
    {
      completedAt: "2026-12-13T10:00:00Z",
      conclusion: "FAILURE",
      name: "static",
      status: "COMPLETED",
    },
    {
      name: "static",
      startedAt: "2026-12-13T10:01:00Z",
      status: "IN_PROGRESS",
    },
  ]);
  assert.deepEqual(state.pending, ["static"]);
  assert.deepEqual(state.failed, []);
});

test("a job left unexpanded by a cancelled run says nothing about the head", () => {
  const unexpanded: Check = {
    completedAt: "2026-12-13T10:00:00Z",
    conclusion: "CANCELLED",
    name: `test (\${{ matrix.shard }})`,
    status: "COMPLETED",
  };
  assert.deepEqual(checkState([...green, unexpanded]).failed, []);
  assert.equal(checkState([unexpanded]).checks.length, 0);
});

const NO_CHECKS_CODE = { files: [], unread: undefined };

/** A changed file as GitHub's list has it. */
const listed = (filename: string, previous: string | null = null) => ({
  filename,
  previous,
});

/**
 * GitHub as `pnpm land` sees one pull request: its head, labels and comments, each comment by the
 * writer whose command posted it. Every call is recorded, in order.
 */
const pullOnGitHub = (
  head: string,
  checks: readonly Check[] = green,
  files: readonly object[] = [listed("docs/one.md")],
  changed = files.length
) => {
  const labels = new Set<string>();
  const comments: SeenComment[] = [];
  const calls: string[] = [];
  const errors: string[] = [];
  const answer = (by: string, args: readonly string[]): string => {
    const said = args.join(" ");
    if (said.includes("--json headRefOid --jq")) {
      return head;
    }
    if (said.includes("--json baseRefName")) {
      return JSON.stringify({
        changedFiles: changed,
        headRefName: "topic",
        headRefOid: head,
        isDraft: false,
        state: "OPEN",
        statusCheckRollup: checks,
      });
    }
    if (said.startsWith("pr comment")) {
      const at = `2026-12-15T10:${String(comments.length).padStart(2, "0")}:00Z`;
      comments.push({
        at,
        body: args.at(-1) ?? "",
        by,
        id: 100 + comments.length,
        updatedAt: at,
      });
      return "";
    }
    if (said.startsWith("pr edit")) {
      const [change, label = ""] = args.slice(3);
      if (change === "--add-label") {
        labels.add(label);
      } else {
        labels.delete(label);
      }
      return "";
    }
    if (said.startsWith("pr diff")) {
      throw new Error("the diff exceeded the maximum number of lines (20000)");
    }
    if (said.includes("pulls/7/files")) {
      return files.map((file) => JSON.stringify(file)).join("\n");
    }
    if (said.startsWith("pr list")) {
      return JSON.stringify(labels.has(LABEL) ? [{ number: 7 }] : []);
    }
    if (said.startsWith("label create")) {
      throw new Error("label already exists");
    }
    return "";
  };
  /** A writer's terminal: `held` keeps its calls back from GitHub until `release`. */
  const writer = (by: string) => {
    const held: (() => void)[] = [];
    let holding = false;
    const io: LandIo = {
      checksCode: () => NO_CHECKS_CODE,
      error: (line) => {
        errors.push(line);
      },
      log: () => {},
      run: (command, args) => {
        if (command === "git") {
          throw new Error("not a checkout of the pull request's branch");
        }
        calls.push(`${by}: ${args.join(" ")}`);
        if (holding) {
          held.push(() => {
            answer(by, args);
          });
          return "";
        }
        return answer(by, args);
      },
    };
    return {
      hold: () => {
        holding = true;
      },
      io,
      release: () => {
        holding = false;
        for (const each of held.splice(0)) {
          each();
        }
      },
    };
  };
  return { calls, comments, errors, labels, writer };
};

const roleOf = (login: string): string =>
  login.startsWith("writer") ? "write" : "read";

test("pnpm land refuses a red by-hand check with hand-merge guidance", () => {
  const head = "b".repeat(40);
  const github = pullOnGitHub(head, [
    { conclusion: "SUCCESS", name: "static", status: "COMPLETED" },
    { conclusion: "SUCCESS", name: "all-green", status: "COMPLETED" },
    { conclusion: "FAILURE", name: "by-hand", status: "COMPLETED" },
  ]);
  const { io } = github.writer("writer");
  assert.equal(main(["7"], io), 1);
  assert.match(
    github.errors.join("\n"),
    /by-hand check is failed.*independent read and merge it by hand/u
  );
  assert.equal(github.labels.size, 0);
  assert.equal(github.comments.length, 0);
});

test("pnpm land queues a head older than the by-hand job, which the train's own run checks", () => {
  const head = "b".repeat(40);
  const github = pullOnGitHub(head, [
    { conclusion: "SUCCESS", name: "static", status: "COMPLETED" },
    { conclusion: "SUCCESS", name: "all-green", status: "COMPLETED" },
  ]);
  const { io } = github.writer("writer");
  assert.equal(main(["7"], io), 0);
  assert.equal(github.errors.join("\n").includes("by-hand"), false);
  assert.equal(github.comments.length, 1);
});

/** What `pnpm land` says of a pull request on `lower`, given the ones GitHub lists for that branch. */
const refusal = (below: readonly object[]): string => {
  const github = pullOnGitHub("b".repeat(40));
  const { io } = github.writer("writer");
  const code = main(["7"], {
    ...io,
    run: (command, args) => {
      if (args.includes("--head")) {
        assert.equal(args[args.indexOf("--head") + 1], "lower");
        return JSON.stringify(below);
      }
      const said = io.run(command, args);
      return args.join(" ").includes("--json baseRefName")
        ? said.replace("{", '{"baseRefName":"lower",')
        : said;
    },
  });
  assert.equal(code, 1);
  assert.equal(github.comments.length, 0);
  assert.equal(github.labels.size, 0);
  return github.errors.join("\n");
};

test("pnpm land names the pull request that has to land before one opened on its branch", () => {
  const lower = { isCrossRepository: false, number: 6 };
  assert.match(
    refusal([{ ...lower, state: "OPEN" }]),
    /#6, which has to land first: pnpm land 6\..*then run pnpm land 7 again/u
  );
  assert.match(
    refusal([{ ...lower, state: "MERGED" }]),
    /#6, which has landed: .*--base main/u
  );
  // A fork's branch of the same name is not the one it is opened on.
  assert.match(
    refusal([{ isCrossRepository: true, number: 6, state: "OPEN" }]),
    /which no open pull request is on/u
  );
});

// Reproduction: `pnpm land --cancel` took the label off after posting its verdict. Writer A
// cancels, writer B queues the same head again, and A's removal, delayed, lands last: every later
// pick passed over a current approval, and no verdict said why. Whatever A's terminal still has in
// flight lands after B now, and none of it touches the label.
test("a cancel whose calls land after someone queued again leaves the label and the approval", () => {
  const head = "b".repeat(40);
  const github = pullOnGitHub(head);
  const a = github.writer("writer-a");
  const b = github.writer("writer-b");
  assert.equal(main(["7"], a.io), 0);
  assert.equal(github.labels.has(LABEL), true);
  // A's cancel posts its verdict; everything after that is held back until B is done.
  const post = a.io.run;
  const holdAfterVerdict: LandIo = {
    ...a.io,
    run: (command, args) => {
      const said = post(command, args);
      if (args[1] === "comment") {
        a.hold();
      }
      return said;
    },
  };
  assert.equal(main(["7", "--cancel"], holdAfterVerdict), 0);
  assert.equal(queueEntry(github.comments, [], roleOf).kind, "none");
  assert.equal(main(["7"], b.io), 0);
  a.release();
  assert.equal(github.labels.has(LABEL), true);
  assert.deepEqual(queueEntry(github.comments, [], roleOf), {
    at: github.comments.at(-1)?.at,
    by: "writer-b",
    head,
    kind: "approved",
  });
  assert.deepEqual(
    github.calls.filter((call) => call.includes("--remove-label")),
    []
  );
});

const PIN = { sha256: "a".repeat(64), skips: ["email address"] };
const PINS_FILE = "scripts/pinned-files.json";

test("a pin the head adds or changes is named; one only kept or removed is not", () => {
  const mainPins = JSON.stringify({ "kept.ts": PIN, "gone.ts": PIN });
  assert.deepEqual(
    pinsAddedOrChanged(
      mainPins,
      JSON.stringify({
        "added.ts": PIN,
        "changed.ts": PIN,
        "kept.ts": { ...PIN },
      })
    ).toSorted(),
    ["added.ts", "changed.ts"]
  );
  assert.deepEqual(
    pinsAddedOrChanged(mainPins, JSON.stringify({ "kept.ts": PIN })),
    []
  );
  assert.throws(() => pinsAddedOrChanged(mainPins, undefined), /is gone/u);
  assert.deepEqual(pinsAddedOrChanged("{}", undefined), []);
});

test("only a confirmed 404 means a ref has no pin file", () => {
  assert.equal(
    pinsAtResult("main", {
      error: undefined,
      status: 0,
      stderr: "",
      stdout: '{"one.ts":{}}\n',
    }),
    '{"one.ts":{}}'
  );
  assert.equal(
    pinsAtResult("main", {
      error: undefined,
      status: 1,
      stderr: "gh: Not Found (HTTP 404)",
      stdout: "",
    }),
    undefined
  );
  assert.throws(
    () =>
      pinsAtResult("main", {
        error: undefined,
        status: 1,
        stderr: "gh: API rate limit exceeded (HTTP 403)",
        stdout: "",
      }),
    /could not read scripts\/pinned-files\.json at main/u
  );
});

const pinPull = {
  changedFiles: 1,
  baseRefName: "main",
  headRefName: "topic",
  headRefOid: "b".repeat(40),
  isDraft: false,
  state: "OPEN",
  statusCheckRollup: green,
};
const pinRun = (baseError: Error) => {
  const errors: string[] = [];
  const calls: string[] = [];
  const io: LandIo = {
    checksCode: () => NO_CHECKS_CODE,
    error: (message) => {
      errors.push(message);
    },
    log: () => {},
    run: (_command, args) => {
      calls.push(args.join(" "));
      if (args[0] === "rev-parse") {
        throw new Error("not a branch checkout");
      }
      if (args[0] === "pr" && args[1] === "view") {
        return JSON.stringify(pinPull);
      }
      if (args.join(" ").includes("pulls/7/files")) {
        return JSON.stringify(listed(PINS_FILE));
      }
      if (args[0] === "api" && args.at(-1)?.includes("ref=main") === true) {
        throw baseError;
      }
      if (args[0] === "api") {
        return JSON.stringify({ "vendor/new.tsx": PIN });
      }
      throw new Error(`unexpected command ${args.join(" ")}`);
    },
  };
  return { calls, errors, io };
};

test("a changed pin is refused; a non-404 pin-file API error fails closed", () => {
  const absent = Object.assign(new Error("not found"), {
    status: 1,
    stderr: Buffer.from("gh: Not Found (HTTP 404)"),
    stdout: Buffer.alloc(0),
  });
  const { calls, errors, io } = pinRun(absent);
  assert.equal(main(["7"], io), 1);
  assert.ok(errors.join("\n").includes("vendor/new.tsx"), errors.join("\n"));
  assert.equal(
    calls.some((call) => call.startsWith("pr comment")),
    false
  );
  assert.equal(
    calls.some((call) => call.startsWith("pr edit")),
    false
  );

  const denied = Object.assign(new Error("forbidden"), {
    status: 1,
    stderr: Buffer.from("gh: API rate limit exceeded (HTTP 403)"),
    stdout: Buffer.alloc(0),
  });
  const failure = pinRun(denied);
  assert.equal(main(["7"], failure.io), 1);
  assert.match(
    failure.errors.join("\n"),
    /could not read scripts\/pinned-files\.json at main/u
  );
});

test("pnpm land queues a pull request whose diff GitHub does not give out", () => {
  const github = pullOnGitHub("b".repeat(40));
  assert.equal(main(["7"], github.writer("writer").io), 0);
  assert.equal(github.comments.length, 1);
});

test("a workflow moved away counts as changed", () => {
  const workflow = ".github/workflows/ci.yml";
  const github = pullOnGitHub("b".repeat(40), green, [
    listed("docs/ci.yml", workflow),
  ]);
  assert.equal(main(["7"], github.writer("writer").io), 1);
  assert.ok(github.errors.join("\n").includes(`workflows (${workflow})`));
});

/** What `pnpm land` says when GitHub lists `seen` of the `changed` files. */
const refusalOf = (seen: readonly object[], changed: number): string => {
  const github = pullOnGitHub("b".repeat(40), green, seen, changed);
  assert.equal(main(["7"], github.writer("writer").io), 1);
  assert.equal(github.comments.length, 0);
  return github.errors.join("\n");
};

test("pnpm land refuses when GitHub's list of files ends before the last one", () => {
  const files = Array.from({ length: 3000 }, (_, index) =>
    listed(`docs/${index}.md`)
  );
  assert.match(refusalOf(files, 3000), /only the first 3000 files.*split it/u);
  assert.match(refusalOf(files, 4200), /only the first 3000 files.*split it/u);
  // A push between the two reads: nothing to split, only to ask again.
  assert.match(refusalOf(files.slice(0, 2), 3), /run pnpm land 7 again/u);
});

test("pnpm land refuses a change to the checks' own code, and says how it is merged", () => {
  const head = "b".repeat(40);
  const github = pullOnGitHub(head);
  const asked: string[][] = [];
  const io: LandIo = {
    ...github.writer("writer").io,
    checksCode: (...args) => {
      asked.push(args);
      return { files: ["scripts/pins.ts"], unread: undefined };
    },
  };
  assert.equal(main(["7"], io), 1);
  assert.deepEqual(asked, [["7", "main", head]]);
  assert.match(
    github.errors.join("\n"),
    /it changes the checks' own code \(`scripts\/pins\.ts`\), which the lander does not land: send its number and head bbbbbbbb for an independent read; .*gh pr merge 7 --squash --match-head-commit/u
  );
  assert.equal(github.comments.length, 0);
});

test("pnpm land queues nothing while git cannot say what a pull request does to the checks", () => {
  const github = pullOnGitHub("b".repeat(40));
  const io: LandIo = {
    ...github.writer("writer").io,
    checksCode: () => {
      throw new Error("git fetch: no answer");
    },
  };
  assert.equal(main(["7"], io), 1);
  assert.match(
    github.errors.join("\n"),
    /whether it changes the checks' own code is not known yet: git fetch: no answer/u
  );
  assert.equal(github.comments.length, 0);
});

/** What it says when git in `root` cannot answer. */
const says = (root: string, base: string, at: string, message: RegExp) => {
  assert.throws(() => checksCodeOf(root, "7", base, at), { message });
};

test("pnpm land reads the base branch and the head as origin has them, and moves no branch here", () => {
  const origin = repo("origin");
  const here = repo("here");
  onTestFinished(() => {
    origin.remove();
    here.remove();
  });
  const start = origin.commit({ "scripts/check-public.ts": "export {};\n" });
  const head = origin.commit({ "scripts/lint-counts.ts": "export {};\n" });
  // Its pull ref is still where it was before the push.
  origin.git("update-ref", "refs/pull/7/head", start);
  origin.git("reset", "--quiet", "--hard", start);
  // What main changes on its own is not the pull request's doing.
  origin.commit({ "scripts/check-public.ts": "export const a = 1;\n" });
  here.git("remote", "add", "origin", origin.root);
  assert.deepEqual(checksCodeOf(here.root, "7", "main", head), {
    files: ["scripts/lint-counts.ts"],
    unread: undefined,
  });
  assert.equal(here.git("for-each-ref"), "");
  says(
    here.root,
    "main",
    "b".repeat(40),
    /its head bbbbbbbb: right after a push.*in a moment; otherwise/u
  );
  says(
    here.root,
    "gone",
    head,
    /has no refs\/heads\/gone: run it in a checkout whose origin/u
  );
  const shallow = `${here.root}-shallow`;
  here.git("clone", "-q", "--depth=1", `file://${origin.root}`, shallow);
  says(
    shallow,
    "main",
    head,
    /git fetch --unshallow origin, then pnpm land 7/u
  );
  here.git("remote", "set-url", "origin", `${origin.root}-gone`);
  says(here.root, "main", head, /origin does not answer: see that git fetch/u);
});
