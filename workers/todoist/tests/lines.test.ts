// The lines a person reads when approving, against what the gate shows of one: 256 characters. A
// long text is shortened where it can be seen, and never pushes out what the call does, whom it
// reaches or whose account it is. Who gets a task is shown whole, or the call is refused.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import {
  archiveSharedProject,
  assignTask,
  describeArchiveSharedProject,
  describeArchiveWholeProject,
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
/** The longest name connect takes. */
const account = "a".repeat(32);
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
  assert.match(line, /\. As account "a{32}"(?: \(\w+\))?$/u);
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
    assert.ok(line.includes(`to "${name}", "${email}"`), line);
    // Whoever has it loses it, which the line says in few words too.
    assert.match(
      line,
      /from whoever has it|instead\. Told: them, maybe whoever/u
    );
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
  assert.ok(
    line.includes(
      `to "${name}", "${email}" instead. Told: them, maybe whoever had or made it. As`
    ),
    line
  );
});

test("someone whose name and email the line has no room for is refused, and the line says so", async () => {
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
  assert.ok(said._tag === "Success", JSON.stringify(said));
  assert.equal(
    said.success.summary,
    "Too long a name and email to show: this will be refused"
  );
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

const LOSERS = [
  ["public", "It goes away for ANYONE with its link, and its people are told"],
  ["restricted", "It goes away for the people in it, and they are told"],
  [
    "team",
    "It goes away for everyone in its workspace, and its people are told",
  ],
  [
    "unknown",
    "It goes away for all who see it, whoever they are; its people are told",
  ],
] as const;

for (const [visibility_now, says] of LOSERS) {
  test(`archiving a workspace's project says who loses it, and its longest name whole: ${visibility_now}`, async () => {
    // 108 characters with its quotes.
    const name_now = "L".repeat(106);
    const input = { account, id, name_now, visibility_now };
    const line = await lineOf(describeArchiveSharedProject, input);
    isShown(line);
    assert.ok(
      line.startsWith(`Archive the Todoist project "${name_now}". ${says}. As`),
      line
    );
  });
}

test("a workspace's project whose name the line has no room for is refused before anyone is asked", async () => {
  const { run, sent } = standIn(NOTHING);
  const input = {
    id,
    name_now: "L".repeat(107),
    visibility_now: "team",
  } as const;
  const asked = await run(call(archiveSharedProject, input, fromSession));
  const said = await run(
    call(describeArchiveSharedProject, { arguments: input })
  );
  assert.equal(asked._tag, "Failure");
  assert.equal(said._tag, "Failure");
  assert.deepEqual(sent, []);
});

/** The line changes with each field of the call, those of `others` being every one it has. */
const showsEach = async <I extends object>(
  describe: Parameters<typeof lineOf<I>>[0],
  input: I,
  others: Required<I>
) => {
  const line = await lineOf(describe, input);
  await Promise.all(
    Object.entries(others).map(async ([field, value]) => {
      const other = await lineOf(describe, { ...input, [field]: value });
      assert.notEqual(other, line, `${field} is not in the line`);
    })
  );
};

test("archiving a project shows the person every field of the call", async () => {
  const named = { account: "work", id, name_now: "Launch" };
  const others = { account: "home", id: "6XGgm6PHrGgMpCFX", name_now: "Trip" };
  await showsEach(
    describeArchiveSharedProject,
    { ...named, visibility_now: "team" },
    { ...others, visibility_now: "public" }
  );
  await showsEach(
    describeArchiveWholeProject,
    { ...named, sub_projects: ["Posters"] },
    { ...others, sub_projects: ["Posters", "Print shop"] }
  );
});

test("a text is never cut inside the host of a link in it", async () => {
  const link = "https://google.com.example.net/session/new";
  // Wherever the cut falls, the host is whole or not there.
  const lines = await Promise.all(
    Array.from(
      { length: 60 },
      async (_, at) =>
        await lineOf(describeUpdateComment, {
          content: `${"x".repeat(at)} ${link} ${"Road trip ".repeat(20)}`,
          id,
          starts_with: "Fine",
        })
    )
  );
  for (const said of lines) {
    assert.ok(
      !said.includes("https://") ||
        said.includes("https://google.com.example.net"),
      said
    );
  }
  assert.ok(lines.some((said) => said.includes("https://")));
  assert.ok(lines.some((said) => !said.includes("https://")));
});
