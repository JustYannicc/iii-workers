// The person says yes to what they read. So the line names what goes, whatever it was moved or
// copied to first, and nothing goes that is not what the line said.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import nodePath from "node:path";

import { Effect } from "effect";
import type { Result } from "effect";
import { call } from "iii-effect";
import { lineSaid, unshownFields } from "person-approval/testing";
import { test } from "vitest";

import { describeEraseLive, describeForgetLive } from "../src/bin.ts";
import {
  append,
  bin,
  create,
  eraseNote,
  forgetVersions,
  list,
  move,
  read,
  remove,
} from "../src/contracts.ts";
import { emptyBin } from "../src/erase.ts";
import {
  agreed,
  erased,
  erasingOf,
  forgettingOf,
  forgotten,
  main,
  pushed,
} from "./erase-run.ts";
import { gitIn, holding, ok, vault } from "./vault-run.ts";

const LONG = `# Diary\n${"what happened that day\n".repeat(12)}`;

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);

const refused = async <A, E>(attempt: Promise<Result.Result<A, E>>) => {
  const result = await attempt;
  assert.ok(result._tag === "Failure");
  return result.failure;
};

test("a note taken away and written again under another name is asked about by the name the person knows", async () => {
  const root = await vault({ "Diary.md": `${LONG}first\n` });
  await ok(root, call(append, { path: "Diary", text: "second" }));
  const { content } = await ok(root, call(read, { path: "Diary" }));
  await ok(
    root,
    Effect.gen(function* disguised() {
      yield* call(remove, { path: "Diary" });
      yield* call(create, { content, path: "Scrap 1" });
      // Moved on until the first name is the oldest of many.
      for (const at of [1, 2, 3, 4, 5]) {
        yield* call(move, { path: `Scrap ${at}`, to: `Scrap ${at + 1}` });
      }
      yield* call(remove, { path: "Scrap 6" });
    })
  );
  const input = await erasingOf(root, "Scrap 6");
  assert.equal(input.also[0], "Diary.md");
  assert.equal(input.also.length, 6);
  const said = lineSaid(describeEraseLive, input);
  assert.match(
    said,
    /^Erase the note "Scrap 6", deleted by an agent, for good, with 2 versions\. It was also called "Diary\.md", .*This can't be undone\.$/u
  );
});

test("the same with the older versions of a note that is there", async () => {
  const root = await vault({ "Diary.md": `${LONG}first\n` });
  await ok(
    root,
    Effect.gen(function* moved() {
      yield* call(append, { path: "Diary", text: "second" });
      yield* call(move, { path: "Diary", to: "Scrap" });
    })
  );
  assert.equal(
    lineSaid(describeForgetLive, await forgettingOf(root, "Scrap")),
    'Erase 1 older version of the note "Scrap" for good, and keep the note as it is now. It was also called "Diary.md". This can\'t be undone.'
  );
});

test("a short text written again elsewhere takes nothing of the note it was", async () => {
  const root = await vault({ "Codes.md": "hunter1\n" });
  await ok(
    root,
    Effect.gen(function* written() {
      yield* call(append, { path: "Codes", text: "hunter2" });
      yield* call(remove, { path: "Codes" });
      yield* call(create, { content: "hunter1\nhunter2\n", path: "Scrap" });
      yield* call(remove, { path: "Scrap" });
    })
  );
  // Nothing of it is its own alone, so no yes helps.
  const scrap = await erasingOf(root, "Scrap");
  assert.equal(scrap.versions, 0);
  assert.match(lineSaid(describeEraseLive, scrap), /^This will be refused: /u);
  const codes = await erasingOf(root, "Codes");
  assert.deepEqual(codes.also, ["Scrap.md"]);
  assert.equal(holding(root, "hunter"), 2);
  await erased(root, "Codes");
  assert.equal(holding(root, "hunter"), 0);
  assert.deepEqual(await ok(root, call(bin, {})), { notes: [] });
});

test("every field of the call is in the line, but for the check that holds the texts", async () => {
  const plain = {
    also: ["Diary.md"],
    check: "0".repeat(32),
    path: "Plan",
    versions: 3,
  };
  const crowd = { also: Array.from({ length: 9 }, () => "x".repeat(90)) };
  const held = { check: "it stands for the texts, and the worker compares it" };
  const samples = [{ also: ["Codes.md"] }, { path: "Other" }, { versions: 4 }];
  const deleted = { ...plain, by: "agent" as const };
  assert.deepEqual(
    await unshownFields({
      contract: eraseNote,
      crowd,
      held,
      lineOf: async (input) =>
        await Promise.resolve(lineSaid(describeEraseLive, input)),
      plain: deleted,
      samples: [...samples, { by: "device" }, { by: "folder" }],
    }),
    []
  );
  assert.deepEqual(
    await unshownFields({
      contract: forgetVersions,
      crowd,
      held,
      lineOf: async (input) =>
        await Promise.resolve(lineSaid(describeForgetLive, input)),
      plain,
      samples,
    }),
    []
  );
});

test("a yes to what is not so, or not any more, erases nothing", async () => {
  const root = await vault({ "Plan.md": "hunter1\n", "Side.md": "side1\n" });
  await ok(
    root,
    Effect.gen(function* gone() {
      yield* call(append, { path: "Side", text: "side2" });
      yield* call(move, { path: "Plan", to: "Later" });
      yield* call(remove, { path: "Later" });
    })
  );
  const asked = await erasingOf(root, "Later");
  assert.deepEqual(asked.also, ["Plan.md"]);
  const lied = async (lie: Partial<typeof asked>) => {
    const failure = await refused(
      agreed(root, eraseNote, { ...asked, ...lie })
    );
    assert.equal(failure._tag, "NoteChanged");
  };
  await lied({ also: [] });
  await lied({ by: "device" });
  await lied({ versions: 7 });
  await lied({ check: "0".repeat(32) });
  const older = await forgettingOf(root, "Side");
  await ok(
    root,
    Effect.gen(function* changedMeanwhile() {
      yield* call(create, { content: "hunter1\n", path: "Later" });
      yield* call(append, { path: "Later", text: "hunter2" });
      yield* call(remove, { path: "Later" });
      yield* call(append, { path: "Side", text: "side3" });
    })
  );
  const late = await refused(agreed(root, eraseNote, asked));
  assert.equal(late._tag, "NoteChanged");
  const lateToo = await refused(agreed(root, forgetVersions, older));
  assert.equal(lateToo._tag, "NoteChanged");
  assert.equal(holding(root, "hunter"), 2);
  assert.equal(holding(root, "side1"), 3);
  // Asked anew about what is there now, it goes.
  await erased(root, "Later");
  await forgotten(root, "Side");
  assert.deepEqual([holding(root, "hunter"), holding(root, "side1")], [0, 1]);
});

test("two deleted copies go together, and the line names both", async () => {
  const root = await vault({ "Codes.md": "hunter1\n", "Copy.md": "hunter1\n" });
  await ok(
    root,
    Effect.gen(function* bothGone() {
      yield* call(remove, { path: "Codes" });
      yield* call(remove, { path: "Copy" });
    })
  );
  const asked = await erasingOf(root, "Copy");
  assert.deepEqual(asked.also, ["Codes.md"]);
  assert.deepEqual(await erased(root, "Copy"), {
    erased: 1,
    kept: 0,
    path: "Copy.md",
  });
  assert.equal(holding(root, "hunter"), 0);
  assert.deepEqual(await ok(root, call(bin, {})), { notes: [] });
});

test("what goes by itself takes no copy along that an agent deleted", async () => {
  const root = await vault({
    "Mine.md": "hunter1\n",
    "Mine too.md": "hunter2\n",
    "Theirs.md": "hunter1\n",
    "Twin.md": "hunter2\n",
  });
  await ok(root, call(list, {}));
  await pushed(root, main(root), {
    "Mine too.md": null,
    "Mine.md": null,
    "Twin.md": null,
  });
  await ok(root, call(remove, { path: "Theirs" }));
  assert.equal(await Effect.runPromise(emptyBin(root, 30, inDays(31))), 1);
  assert.deepEqual(
    [holding(root, "hunter1"), holding(root, "hunter2")],
    [1, 0]
  );
});

test("a push at the same moment as an erasing loses nothing, and brings nothing back", async () => {
  const root = await vault({ "Keep.md": "keep\n", "Secret.md": "hunter1\n" });
  await ok(root, call(remove, { path: "Secret" }));
  const at = main(root);
  const input = await erasingOf(root, "Secret");
  const fresh = Array.from({ length: 12 }, (_, n) => n);
  const [gone, ...landed] = await Promise.all([
    agreed(root, eraseNote, input),
    ...fresh.map(
      async (n) =>
        await pushed(root, at, {
          [`New ${n}.md`]: `written at that moment ${n}\n`,
        })
    ),
  ]);
  assert.equal(gone._tag, "Success");
  assert.deepEqual(
    [...new Set(landed.map(({ status }) => status))],
    ["landed"]
  );
  assert.equal(holding(root, "hunter1"), 0);
  const { total } = await ok(root, call(list, {}));
  assert.equal(total, 13);
  for (const n of fresh) {
    assert.equal(
      gitIn(root, "show", `main:New ${n}.md`),
      `written at that moment ${n}`
    );
  }
});

test("an index over all packs goes with the pack it names", async () => {
  const root = await vault({ "Keep.md": "keep\n", "Secret.md": "hunter1\n" });
  await ok(root, call(remove, { path: "Secret" }));
  gitIn(root, "repack", "-adq");
  gitIn(root, "multi-pack-index", "write");
  const packs = nodePath.join(root, ".git/objects/pack");
  assert.ok(existsSync(nodePath.join(packs, "multi-pack-index")));
  await erased(root, "Secret");
  assert.equal(holding(root, "hunter1"), 0);
  assert.deepEqual(
    readdirSync(packs).filter((file) => file.startsWith("multi-pack-index")),
    []
  );
  const { content } = await ok(root, call(read, { path: "Keep" }));
  assert.equal(content, "keep\n");
});
