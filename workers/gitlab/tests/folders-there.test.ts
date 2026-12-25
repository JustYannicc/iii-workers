// A path of a commit that is a folder there: GitLab would take the whole folder away, so neither
// function sends such a commit. What GitLab does not say asks the person, and goes on once they did.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import { call } from "iii-effect";
import { beforeEach, describe, test } from "vitest";

import * as contracts from "../src/contracts.ts";
import {
  allowShownWhole,
  commit,
  fromSession,
  gate,
  gitlab,
  ok,
} from "./fixtures.ts";
import {
  NAMED,
  SITE,
  answering,
  asksFolders,
  at,
  holds,
  inFolder,
  isLook,
  refusal,
} from "./own-world.ts";
import type { Answers } from "./own-world.ts";

type Call = typeof contracts.commitFiles.input.Type;
type Change = Call["actions"][number];

beforeEach(() => {
  gate.clear();
});

const of = (...actions: readonly Change[]): Call => ({
  ...at,
  actions,
  branch: "fix/thing",
  message: "Fix the thing",
});

/** What became of the commit: null when it went, how often folders were asked for, and where. */
const outcome = async (
  which: "commitFiles" | "commitFilesAny",
  input: Call,
  answers: Answers
) => {
  const worker = gitlab(answering(answers, commit), {
    gitlabsWithoutInstanceVariables: [SITE],
  });
  if (which === "commitFilesAny") {
    allowShownWhole(contracts.commitFilesAny, input);
  }
  const { commitFiles, commitFilesAny } = contracts;
  const contract = which === "commitFiles" ? commitFiles : commitFilesAny;
  const result = await worker.run(call(contract, input, fromSession));
  const refused =
    result._tag === "Failure" ? refusedWith(result.failure) : null;
  assert.equal(
    worker.sent.filter((sent) => !isLook(sent)).length,
    refused === null ? 1 : 0,
    JSON.stringify(result)
  );
  return {
    asked: worker.sent.flatMap(({ body }) =>
      asksFolders(body) ? [body.variables] : []
    ),
    refused,
    why:
      result._tag === "Failure" &&
      result.failure instanceof contracts.ServiceRefused
        ? result.failure.reason
        : "",
  };
};

const YAML = { [inFolder("")]: holds(["src", "ci"]) };
const change = (action: Change["action"], file_path: string): Change =>
  ({
    chmod: { action, executable: true, file_path },
    create: { action, content: "x", file_path },
    delete: { action, file_path },
    move: { action, file_path, previous_path: "old.txt" },
    update: { action, content: "x", file_path },
  })[action];

describe.each(["commitFiles", "commitFilesAny"] as const)("%s", (which) => {
  test.each(["create", "delete", "move", "chmod"] as const)(
    "refuses to %s what is a folder there",
    async (action) => {
      const input = of(change(action, "ci"));
      const { refused, why } = await outcome(which, input, YAML);
      assert.equal(refused?.status, 400);
      assert.match(
        why,
        /^a folder stands at actions\[0\]\.file_path, .*name its files one by one$/u
      );
    }
  );

  test("reads a path as GitLab does", async () => {
    const there = { [inFolder("a")]: holds(["b c"]) };
    const spelled = ["a/b c", "/a/b c", "a/b c/", "a//b c", "/a//b c//"];
    for (const path of spelled) {
      // oxlint-disable-next-line no-await-in-loop -- one gate, one call at a time.
      const { refused } = await outcome(
        which,
        of(change("delete", path)),
        there
      );
      assert.equal(refused?.status, 400, path);
    }
  });

  test("looks where the commit starts", async () => {
    const input = { ...of(change("delete", "ci")), start_branch: "next" };
    const onNext = { [inFolder("", "next")]: holds(["ci"]) };
    const { asked, refused } = await outcome(which, input, onNext);
    assert.equal(refused?.status, 400);
    assert.deepEqual(asked, [
      {
        after: null,
        path: "",
        project: "gid://gitlab/Project/42",
        ref: "refs/heads/next",
      },
    ]);
    const elsewhere = await outcome(which, input, YAML);
    assert.equal(elsewhere.refused, null);
  });

  test("needs no look at an update, nor at where a file is moved from", async () => {
    const updated = await outcome(which, of(change("update", "ci")), YAML);
    assert.deepEqual([updated.refused, updated.asked], [null, []]);
    const input = of({ action: "move", file_path: "a", previous_path: "ci" });
    const moved = await outcome(which, input, YAML);
    assert.equal(moved.refused, null);
  });

  test("finds a folder on any page, and names no more than five", async () => {
    const paged = {
      [inFolder("")]: holds(["src"], "one"),
      [inFolder("", "fix/thing", "one")]: holds(["b"], "two"),
      [inFolder("", "fix/thing", "two")]: holds(["ci"]),
    };
    const found = await outcome(which, of(change("delete", "ci")), paged);
    assert.deepEqual([found.refused?.status, found.asked.length], [400, 3]);
    const names = Array.from({ length: 7 }, (_, place) => `f${place}`);
    const { why } = await outcome(
      which,
      of(...names.map((name) => change("delete", name))),
      { [inFolder("")]: holds(names) }
    );
    assert.match(
      why,
      /at (?:actions\[\d\]\.file_path, ){4}actions\[4\]\.file_path and others,/u
    );
  });

  test("asks once for a folder of 1,000 files", async () => {
    const files = Array.from({ length: 1000 }, (_, place) =>
      change("create", `src/new/${place}.ts`)
    );
    const { asked, refused } = await outcome(which, of(...files), YAML);
    assert.deepEqual([refused, asked.length], [null, 1]);
  });

  test("goes on where the branch, the folder or all of the repository is not there", async () => {
    const input = of(change("create", "docs/new/a.md"));
    const nothing = ok({
      data: { projects: { nodes: [{ repository: { tree: null } }] } },
    });
    for (const answer of [holds([]), nothing]) {
      const there = { [inFolder("docs/new")]: answer };
      // oxlint-disable-next-line no-await-in-loop -- one gate, one call at a time.
      const { refused } = await outcome(which, input, there);
      assert.equal(refused, null);
    }
  });
});

const failed = ok({
  data: { projects: { nodes: [{ repository: { tree: null } }] } },
  errors: [{ message: "no" }],
});
const unread = ok({ data: { projects: { nodes: [{ repository: null }] } } });
const many = Array.from({ length: 51 }, (_, place) =>
  change("create", `f${place}/a.ts`)
);
describe.each<[string, Call, Answers]>([
  [
    "refuses to say",
    of(change("delete", "a")),
    { [inFolder("")]: refusal(403) },
  ],
  ["answers an error", of(change("delete", "a")), { [inFolder("")]: failed }],
  [
    "shows no repository",
    of(change("delete", "a")),
    { [inFolder("")]: unread },
  ],
  [
    "gives no way to the next page",
    of(change("delete", "a")),
    { [inFolder("")]: holds(["src"], null) },
  ],
  ["would be asked for more than 50 folders", of(...many), {}],
  [
    "reads a folder of only blanks as the top",
    of(change("delete", " \u3000/ci"), change("delete", "a")),
    {},
  ],
  [
    "never comes to the last page",
    of(change("delete", "a")),
    {
      [inFolder("")]: holds(["src"], "on"),
      [inFolder("", "fix/thing", "on")]: holds(["src"], "on"),
    },
  ],
])("where GitLab %s", (_, input, answers) => {
  test("the one that runs without asking names the other", async () => {
    const { asked, refused, why } = await outcome(
      "commitFiles",
      input,
      answers
    );
    assert.equal(refused?.status, 403);
    assert.match(
      why,
      /may be a whole folder there.*use gitlab::repo::commit-any /u
    );
    assert.ok(asked.length <= 50);
  });

  test("the other goes on, since the person said yes", async () => {
    const { asked, refused } = await outcome("commitFilesAny", input, answers);
    assert.equal(refused, null);
    assert.ok(asked.length > 0 && asked.length <= 50);
  });
});

test("a folder that is found counts, though not all are looked at", async () => {
  const input = of(...many, change("delete", "f0/ci"));
  const there = { [inFolder("f0")]: holds(["ci"]) };
  const { refused, why } = await outcome("commitFilesAny", input, there);
  assert.equal(refused?.status, 400);
  assert.match(why, /actions\[51\]\.file_path/u);
});

test("the one that asks goes on when it cannot read which project it is", async () => {
  const { asked, refused } = await outcome(
    "commitFilesAny",
    of(change("delete", "ci")),
    { ...YAML, [NAMED]: refusal(403) }
  );
  assert.deepEqual([refused, asked], [null, []]);
});
