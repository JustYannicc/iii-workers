// The lines a person reads when approving, against what the gate shows of one: 256 characters. A
// long text is shortened where it can be seen, and never pushes out what the call does, whom it
// reaches or whose account it is. Who gets a task is shown whole, or the call is refused.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import {
  assignTask,
  describeAssignTask,
  describeDeleteComment,
  describeDeleteFilter,
  describeDeleteReminder,
  describeUnarchiveSharedProject,
  describeUpdateComment,
} from "../src/contracts.ts";
import { changes } from "./changes.ts";
import { fromSession, NOTHING, standIn } from "./fixtures.ts";

/** Where the gate cuts a line. */
const SHOWN = 256;
const account = "a".repeat(24);
const id = "6XGgmFVcrG5RRjVr";

const TEXTS = [
  ["long words", "Road trip ".repeat(20)],
  ["control characters", "\u0001".repeat(200)],
  ["one letter under many accents", `a${"\u0301".repeat(199)}`],
  ["quotes", '". As account "other" '.repeat(9)],
  ["characters that turn the line round", "\u202E".repeat(200)],
] as const;

const isShown = (line: string) => {
  assert.ok(line.length <= SHOWN, `${line.length}: ${line}`);
  // Only the id, which says nothing to a person, may be left out.
  assert.match(line, /\. As account "a{24}"(?: \(\w+\))?$/u);
  assert.doesNotMatch(line, /[\p{Cc}\u202E]/u);
};

/** A call's line. */
const lineOf = async <I>(
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  input: I
) => {
  const result = await standIn(NOTHING).run(
    call(describe, { arguments: input })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success.summary;
};

for (const [kind, long] of TEXTS) {
  for (const one of changes) {
    test(`${one.id} fits what the gate shows, whatever the texts: ${kind}`, async () => {
      isShown(await one.longest(long));
    });
  }

  test(`the fullest lines fit too: ${kind}`, async () => {
    const comment = {
      account,
      file_name: long,
      id,
      more_characters: 14_800,
      starts_with: long,
    };
    isShown(await lineOf(describeDeleteComment, comment));
    isShown(await lineOf(describeUpdateComment, { ...comment, content: long }));
    isShown(
      await lineOf(describeDeleteFilter, { account, id, name_now: long })
    );
    isShown(
      await lineOf(describeDeleteReminder, {
        account,
        id,
        task_now: long,
        when_now: long,
      })
    );
    isShown(
      await lineOf(describeAssignTask, {
        account,
        assignee: null,
        id,
        task_now: long,
      })
    );
  });

  test(`whom a task goes to is never shortened: ${kind}`, async () => {
    const name = "Maximiliane Theodora von Hohenstein-Lichtenberg";
    const email = "maximiliane.theodora.von.hohenstein@example.com";
    const line = await lineOf(describeAssignTask, {
      account,
      assignee: { email, id: "7654321", name },
      id,
      task_now: long,
    });
    isShown(line);
    assert.ok(line.includes(`to "${name}", "${email}". Todoist tells`), line);
  });
}

test("the longest name and email that are taken are shown whole", async () => {
  // 120 characters with their quotes.
  const email = `${"e".repeat(46)}@example.com`;
  const name = "J".repeat(58);
  const line = await lineOf(describeAssignTask, {
    account,
    assignee: { email, id: "7654321", name },
    id,
    task_now: "Road trip ".repeat(20),
  });
  isShown(line);
  assert.ok(line.includes(`to "${name}", "${email}"`), line);
});

test("someone whose name and email the line has no room for is refused before anyone is asked", async () => {
  const { run, sent } = standIn(NOTHING);
  const input = {
    assignee: {
      email: `${"e".repeat(60)}@example.com`,
      id: "7654321",
      name: "J".repeat(60),
    },
    id,
    task_now: "Buy Milk",
  };
  const asked = await run(call(assignTask, input, fromSession));
  const said = await run(call(describeAssignTask, { arguments: input }));
  assert.equal(asked._tag, "Failure");
  assert.equal(said._tag, "Failure");
  assert.deepEqual(sent, []);
});

for (const [visibility_now, says] of [
  ["public", "ANYONE with its link can see it again"],
  ["restricted", "The people in it can see it again"],
  ["team", "Everyone in its workspace can see it again"],
  ["unknown", "Others can see it again; Todoist does not say who"],
] as const) {
  test(`bringing a project back says who sees it then: ${visibility_now}`, async () => {
    const line = await lineOf(describeUnarchiveSharedProject, {
      id,
      name_now: "Launch",
      visibility_now,
    });
    assert.equal(
      line,
      `Bring the archived Todoist project "Launch" back. ${says}. As default account (${id})`
    );
  });
}
