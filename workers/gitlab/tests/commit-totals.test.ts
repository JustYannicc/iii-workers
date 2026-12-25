// A commit of more files than a line has room for: the person reads how many of each there are, where
// they go and what may follow, and it runs only once they were shown the whole call.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { call } from "iii-effect";
import { NeedsPersonApproval } from "person-approval";
import { beforeEach, test } from "vitest";

import { commitFilesAny, describeCommitFilesAny } from "../src/contracts.ts";
import { lineOf } from "./change.ts";
import {
  allowShownWhole,
  commit,
  fromSession,
  gate,
  gitlab,
  ok,
  SESSION,
  signingGate,
} from "./fixtures.ts";

type Call = typeof commitFilesAny.input.Type;
type File = Call["actions"][number];

const CONTENT = "words of the file";
const files = (many: number, file: Omit<File, "file_path">) =>
  Array.from({ length: many }, (_, at): File => ({
    ...file,
    file_path: `src/some/long/folder/${file.action}-${at}.ts`,
  }));
const of = (...actions: Call["actions"]): Call => ({
  actions,
  branch: "main",
  message: "Tidy up",
  project: "team/engine",
});
const forty = of(...files(40, { action: "update", content: CONTENT }));
const small = of({ action: "delete", file_path: "a.ts" });

const read = async (input: Call) => await lineOf(describeCommitFilesAny, input);

beforeEach(() => {
  gate.clear();
});

/** What becomes of an agent's call: that it ran, or why not, and how many files GitLab got. */
const outcomeOf = async (input: Call) => {
  const { run, sent } = gitlab(ok(commit));
  const result = await run(call(commitFilesAny, input, fromSession));
  const first = sent.find(({ method }) => method === "POST");
  const got = Schema.is(
    Schema.Struct({ actions: Schema.Array(Schema.Unknown) })
  )(first?.body)
    ? first.body.actions.length
    : 0;
  if (result._tag === "Success") {
    return { got, why: "ran" };
  }
  return {
    got,
    why: Schema.is(NeedsPersonApproval)(result.failure)
      ? result.failure.reason
      : String(result.failure),
  };
};

test("a commit of 40 files says how many, and goes through once it was shown whole", async () => {
  assert.equal(
    await read(forty),
    '40 files changed. Commit "Tidy up" to "main" of team/engine. May merge, cancel set merges, undo approvals, deploy, use paid CI, stop old CI, tell its MRs. More: open the whole call. As default account'
  );
  signingGate();
  gate.allow(commitFilesAny, forty, SESSION);
  assert.deepEqual(await outcomeOf(forty), {
    got: 0,
    why: "not_shown_in_full",
  });
  gate.allowShownWhole(commitFilesAny, forty, SESSION);
  assert.deepEqual(await outcomeOf(forty), { got: 40, why: "ran" });
});

test("a commit of 1,000 files says what is lost first, whatever the order it is given in", async () => {
  const kinds = [
    ...files(300, { action: "create", content: CONTENT }),
    ...files(400, { action: "update", content: CONTENT }),
    ...files(100, { action: "chmod", executable: true }),
    ...files(80, { action: "move", previous_path: "old.ts" }),
    ...files(20, {
      action: "move",
      content: CONTENT,
      previous_path: "old.ts",
    }),
    ...files(100, { action: "delete" }),
  ];
  const thousand = { ...of(...kinds), message: "Tidy" };
  const line = await read(thousand);
  assert.equal(
    line,
    '100 files deleted, 80 moved, 20 moved and rewritten, 500 changed, 300 new. Commit "Tidy" to "main" of team/engine. May merge, cancel set merges, undo approvals, deploy, use paid CI, stop old CI, tell its MRs. More: open the whole call. As default account'
  );
  assert.equal(await read({ ...thousand, actions: kinds.toReversed() }), line);
  allowShownWhole(commitFilesAny, thousand);
  assert.deepEqual(await outcomeOf(thousand), { got: 1000, why: "ran" });
});

test("a commit that fits is said whole, and has to be shown whole too", async () => {
  assert.match(
    await read(small),
    /^Commit "Tidy up" to "main" of .*: delete "a\.ts"\. /u
  );
  signingGate();
  gate.allow(commitFilesAny, small, SESSION);
  assert.deepEqual(await outcomeOf(small), {
    got: 0,
    why: "not_shown_in_full",
  });
  gate.allowShownWhole(commitFilesAny, small, SESSION);
  assert.deepEqual(await outcomeOf(small), { got: 1, why: "ran" });
});

test("without the gate's key no commit runs, a small one neither", async () => {
  for (const input of [small, forty]) {
    gate.allowShownWhole(commitFilesAny, input, SESSION);
    // oxlint-disable-next-line no-await-in-loop -- one gate, one call at a time.
    const outcome = await outcomeOf(input);
    assert.deepEqual(outcome, { got: 0, why: "not_shown_in_full" });
  }
});

test("a file the line does not name cannot change after the approval", async () => {
  const [first, ...others] = forty.actions;
  assert.ok(first !== undefined);
  const other = {
    ...forty,
    actions: [{ ...first, content: "something else" }, ...others],
  };
  assert.equal(await read(other), await read(forty));
  allowShownWhole(commitFilesAny, forty);
  assert.deepEqual(await outcomeOf(other), {
    got: 0,
    why: "arguments_changed",
  });
});

test("where files have room they are named, what is deleted first, and never what goes into them", async () => {
  const line = await read({
    ...of(
      ...Array.from({ length: 200 }, (_, at): File => ({
        action: "update",
        content: CONTENT,
        file_path: `${at}`,
      })),
      { action: "delete", file_path: "z" }
    ),
    message: "Tidy",
    start_branch: "next",
  });
  assert.match(
    line,
    /^1 file deleted, 200 changed\. .* open the whole call\. Some of it: file deleted "z"; changed "0"/u
  );
  assert.doesNotMatch(line, /words/u);
});

test("whom it tells, what it closes and that its branch is new stand however many files there are", async () => {
  const line = await read({
    ...forty,
    message: "Closes #4, thanks @ada",
    start_branch: "develop",
  });
  assert.match(line, /^40 files changed\. Commit "/u);
  assert.match(
    line,
    /to "main" \(new, from "develop"\) of GitLab team\/engine\. /u
  );
  assert.match(
    line,
    /may close #4\. Tells @ada\. A set merge into it may go\. May deploy, use paid CI\. /u
  );
});

test("a commit whose place has no room beside the numbers is refused, and nothing is sent", async () => {
  const input = { ...forty, branch: "b".repeat(200) };
  assert.equal(
    await read(input),
    "This will be refused: make fewer kinds of change in one commit, name fewer people and issues in its message, or give the branch a shorter name"
  );
  signingGate();
  gate.decide("person_allows", SESSION, commitFilesAny.id, input);
  const { run, sent } = gitlab(ok(commit));
  const result = await run(call(commitFilesAny, input, fromSession));
  assert.equal(result._tag, "Failure");
  assert.equal(sent.length, 0);
});

test("a field a file does not take is refused by its place, as the gate and an agent send it", () => {
  const sent = {
    ...small,
    actions: [{ action: "delete", file_path: "a", last_commit_id: "x" }],
  };
  const why = /it takes no field "?actions\[0\]\.last_commit_id/u;
  const described = Schema.decodeUnknownSync(describeCommitFilesAny.json.input)(
    {
      arguments: sent,
    }
  );
  assert.match(describeCommitFilesAny.line(described.arguments), why);
  assert.throws(
    () => Schema.decodeUnknownSync(commitFilesAny.json.input)(sent),
    why
  );
});

/** A commit of every kind of change there is, so its numbers take the most room. */
const every = [
  ...files(20, { action: "delete" }),
  ...files(20, { action: "move", previous_path: "old.ts" }),
  ...files(20, { action: "move", content: CONTENT, previous_path: "old.ts" }),
  ...files(20, { action: "update", content: CONTENT }),
  ...files(20, { action: "create", content: CONTENT }),
];
test.each([
  ["one kind of change", files(40, { action: "update", content: CONTENT })],
  ["every kind of change", every],
  ["one file", small.actions],
])(
  "however long the names, a line that lets a commit run says all that its push may do: %s",
  async (_, actions) => {
    const lines = await Promise.all(
      Array.from({ length: 45 }, async (_none, at) => {
        const branch = `fix/${"b".repeat(1 + at * 4)}`;
        return await read({ ...of(...actions), branch });
      })
    );
    const running = lines.filter((each) => !each.startsWith("This will be"));
    assert.ok(running.length > 0 && running.length < lines.length);
    for (const each of running) {
      assert.match(
        each,
        /MAY MERGE\/CANCEL, UNAPPROVE, DEPLOY, PAID CI, STOP CI, TELL MRS|May merge, cancel set merges, undo approvals, deploy, use paid CI, stop old CI, tell its MRs|A set merge into it may go or stop, one from it stops, approvals may go\. May deploy, use paid CI, stop older pipelines\. Tells who is in its MRs/u
      );
    }
  }
);

test("a file counts once in each kind, however often a commit gives it", async () => {
  const names = files(15, { action: "update", content: CONTENT });
  const twice = [
    ...names,
    ...names.map(({ file_path }) => ({
      action: "chmod" as const,
      executable: true,
      file_path,
    })),
  ];
  assert.match(await read(of(...twice)), /^15 files changed\. /u);
});

test("an address in a closing message cannot read as words of the line", async () => {
  const blank = "\u2800";
  const line = await read({
    ...small,
    message: `Closes https://a${blank}.Nothing${blank}else${blank}is${blank}deleted./issues/4`,
  });
  assert.match(line, /may close "https:\/\/a\\u2800\.Nothing\\u2800else/iu);
});

test("moves between files of the same names are each counted", async () => {
  const names = ["x", "x to x", "x to x to x", "x to x to x to x"];
  const moves = names.flatMap((previous_path) =>
    names.map((file_path) => ({
      action: "move" as const,
      file_path,
      previous_path,
    }))
  );
  assert.match(
    await read(of(...moves, ...forty.actions)),
    /^16 files moved, /u
  );
});

const holding = (each: number) => ({
  ...forty,
  actions: forty.actions.map((one) => ({
    ...one,
    content: "x".repeat(each),
  })),
});

test("a commit nobody can be shown whole is refused, changes nothing, and says what to do", async () => {
  assert.match(await read(holding(2200)), /^40 files changed\. /u);
  assert.equal(Schema.is(commitFilesAny.input)(holding(2200)), true);
  assert.equal(
    await read(holding(2400)),
    "This will be refused: it holds more than the 95,000 characters a person can be shown of it, names of fields counted: split the commit, or push it with git"
  );
  assert.equal(Schema.is(commitFilesAny.input)(holding(2400)), false);
  // Many small files: the names of their fields count.
  const tiny = of(
    ...Array.from({ length: 2600 }, (_, at): File => ({
      action: "create",
      content: "",
      file_path: `${at}`.padStart(11, "0"),
    }))
  );
  assert.match(await read(tiny), /^This will be refused: it holds more/u);
});
