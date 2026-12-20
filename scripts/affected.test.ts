import assert from "node:assert/strict";

import { test } from "vitest";

import { planFor, shardsOf, touchesEverything } from "./affected.ts";

test("a change inside workers/*/ or packages/*/ alone does not select everything", () => {
  assert.equal(
    touchesEverything([
      "workers/anki/src/index.ts",
      "packages/iii-effect/README.md",
    ]),
    false
  );
});

test("a change anywhere else selects everything", () => {
  for (const file of [
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "tsconfig.base.json",
    "oxlint.config.ts",
    "scripts/affected.ts",
    ".github/workflows/ci.yml",
    "AGENTS.md",
    "docs/iii-way.md",
    "workers/README.md",
  ]) {
    assert.equal(
      touchesEverything(["workers/anki/src/index.ts", file]),
      true,
      file
    );
  }
});

test("no package selected is one shard that runs the scripts' tests only", () => {
  assert.deepEqual(shardsOf([]), [
    { packages: "", python: false, scripts: true, shard: "1 of 1" },
  ]);
});

test("packages are dealt into at most six shards by their seconds, Python only where anki is", () => {
  const names = Array.from(
    { length: 75 },
    (_, index) => `p${String(index).padStart(2, "0")}`
  );
  const shards = shardsOf(["anki", ...names], { anki: 60 });
  assert.equal(shards.length, 6);
  assert.deepEqual(
    shards.map((shard) => shard.shard),
    ["1 of 6", "2 of 6", "3 of 6", "4 of 6", "5 of 6", "6 of 6"]
  );
  const dealt = shards.flatMap((shard) => shard.packages.split(" "));
  assert.deepEqual(dealt.toSorted(), ["anki", ...names].toSorted());
  // The longest goes first, onto a shard without scripts/, and has it to itself.
  assert.deepEqual(
    shards.map((shard) => shard.python),
    [false, true, false, false, false, false]
  );
  assert.equal(shards[1]?.packages, "anki");
  assert.deepEqual(
    shards.map((shard) => shard.scripts),
    [true, false, false, false, false, false]
  );
  assert.deepEqual(shardsOf(["b", "a", "c"]), shardsOf(["c", "a", "b"]));
});

test("only workers are packed, by folder", () => {
  const plan = planFor(false, [
    { dir: "packages/iii-effect", name: "iii-effect" },
    { dir: "workers/greeter", name: "greeter" },
    { dir: "workers/anki", name: "anki" },
  ]);
  assert.equal(plan.workers, "anki greeter");
  assert.equal(plan.shards.length, 1);
  assert.equal(plan.shards[0]?.packages, "anki greeter iii-effect");
  assert.equal(plan.shards[0]?.python, true);
});

test("each page in the browser test selects iii-effect-ui once without packing other workers", () => {
  for (const name of ["capture", "sample-service"]) {
    const worker = { dir: `workers/${name}`, name };
    const ui = { dir: "packages/iii-effect-ui", name: "iii-effect-ui" };
    for (const selected of [[worker], [worker, ui]]) {
      const plan = planFor(false, selected);
      assert.equal(plan.workers, name);
      assert.equal(
        plan.shards[0]?.packages,
        [name, ui.name].toSorted().join(" ")
      );
    }
  }
});
