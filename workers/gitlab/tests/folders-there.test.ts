// A path of a commit that is a folder there: GitLab would take the whole folder away, so neither
// function sends such a commit. What GitLab does not say asks the person, and goes on once they did.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import { Schema } from "effect";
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
  answering,
  asksFolders,
  at,
  holds,
  inFolder,
  isLook,
  refusal,
} from "./own-world.ts";
import type { Answers, MODES } from "./own-world.ts";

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
  const worker = gitlab(answering(answers, commit));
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
        above: [],
        after: null,
        branch: "next",
        path: "",
        project: "gid://gitlab/Project/42",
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
      data: {
        projects: {
          nodes: [{ repository: { blobs: { nodes: [] }, tree: null } }],
        },
      },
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
  data: {
    projects: { nodes: [{ repository: { blobs: { nodes: [] }, tree: null } }] },
  },
  errors: [{ message: "no" }],
});
const unread = ok({ data: { projects: { nodes: [{ repository: null }] } } });
const many = Array.from({ length: 51 }, (_, place) =>
  change("create", `f${place}/a.ts`)
);
/** `a/b` is there as this. */
const having = (what: keyof typeof MODES) => ({
  [inFolder("a/b/c")]: holds([], undefined, [
    ["a", "folder"],
    ["a/b", what],
  ]),
});

describe.each(["commitFiles", "commitFilesAny"] as const)(
  "a path below a file: %s",
  (which) => {
    const there = having("file");
    const below = change("create", "/a//b/c/d.txt");

    test("is refused, for a move there too", async () => {
      const { asked, refused, why } = await outcome(which, of(below), there);
      assert.equal(refused?.status, 400);
      assert.match(
        why,
        /^a file stands where a folder is needed for actions\[0\]\.file_path, .*delete or move that file first/u
      );
      assert.deepEqual(asked[0]?.above, ["a", "a/b", "a/b/c"]);
      const moved = of(change("move", "a/b/c/d.txt"));
      const again = await outcome(which, moved, there);
      assert.equal(again.refused?.status, 400);
    });

    test("is refused below a submodule, and runs below a folder", async () => {
      const inside = await outcome(which, of(below), having("submodule"));
      assert.equal(inside.refused?.status, 400);
      const folder = await outcome(which, of(below), having("folder"));
      assert.equal(folder.refused, null);
    });

    test("a new file in a folder that is there runs", async () => {
      const src = {
        [inFolder("src")]: holds([], undefined, [["src", "folder"]]),
      };
      const { asked, refused } = await outcome(
        which,
        of(change("create", "src/new.ts")),
        src
      );
      assert.deepEqual([refused, asked[0]?.above], [null, ["src"]]);
    });

    test.each<[string, Change]>([
      ["deleted", change("delete", "/a/b/")],
      ["moved", { action: "move", file_path: "x", previous_path: "a/b" }],
      [
        "moved below itself",
        { action: "move", file_path: "a/b/c/x", previous_path: "a/b" },
      ],
    ])(
      "runs once the commit has %s that file, and not before",
      async (_, away) => {
        const after = await outcome(which, of(away, below), there);
        assert.equal(after.refused, null);
        const before = await outcome(which, of(below, away), there);
        assert.equal(before.refused?.status, 400);
      }
    );
  }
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
  [
    "does not say what a path above is",
    of(change("create", "a/b.ts")),
    { [inFolder("a")]: holds([], undefined, [["a", "unsaid"]]) },
  ],
  [
    "may leave out some of more than 100 folders above",
    of(change("create", `${"d/".repeat(100)}a.ts`)),
    {},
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

test.each<[string, readonly Change[]]>([
  [
    "made again",
    [change("delete", "a"), change("create", "a"), change("create", "a/x")],
  ],
  ["new", [change("create", "/n/"), change("create", "n/x")]],
  ["new, and comes last", [change("create", "n/m/x"), change("create", "n")]],
  ["updated", [change("update", "a"), change("create", "a/x")]],
  ["made executable", [change("chmod", "a"), change("create", "a/x")]],
  ["moved to", [change("move", "a"), change("create", "a/x")]],
])("neither function takes a path below one that is %s", (_, actions) => {
  const { commitFiles, commitFilesAny, describeCommitFilesAny } = contracts;
  const input = of(...actions);
  assert.ok(!Schema.is(commitFiles.input)(input));
  assert.ok(!Schema.is(commitFilesAny.input)(input));
  assert.match(
    describeCommitFilesAny.line(input),
    /^This will be refused: one of its paths lies below another/u
  );
});

test("a file may give its name to a folder, and lie beside a like name", () => {
  const { commitFiles } = contracts;
  const inputs = [
    of(change("delete", "a"), change("create", "a/x")),
    of(
      change("create", "a"),
      change("create", "ab/x"),
      change("create", "b/a")
    ),
  ];
  for (const input of inputs) {
    assert.ok(Schema.is(commitFiles.input)(input));
  }
});
