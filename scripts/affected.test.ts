import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { test } from "vitest";

import { onlyLinks } from "./affected-lock.ts";
import {
  planFor,
  readByNoPackage,
  shardsOf,
  touchesEverything,
} from "./affected.ts";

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

test("what only scripts/ reads selects no package; what a package can read does", () => {
  for (const file of [
    "AGENTS.md",
    "docs/iii-way.md",
    "lint-counts.json",
    "scripts/on-behalf/gitlab.json",
    "scripts/settings-pending.json",
    "scripts/lander.test.ts",
  ]) {
    assert.equal(readByNoPackage(file), true, file);
  }
  for (const file of [
    "package.json",
    "pnpm-lock.yaml",
    "tsconfig.base.json",
    "vitest.config.ts",
    "scripts/pack-worker.ts",
    "scripts/iii-release.json",
    "scripts/test-weights.json",
    ".github/workflows/ci.yml",
    "workers/README.md",
  ]) {
    assert.equal(readByNoPackage(file), false, file);
  }
});

const lock = (gmail: string, packages = "effect@4.2.1: {}") =>
  `---
lockfileVersion: '9.0'
importers:
  .: { configDependencies: {} }
---
lockfileVersion: '9.0'
importers:
  .: { devDependencies: { vitest: 5.1.2 } }
  workers/gmail: { dependencies: { ${gmail} } }
packages:
  ${packages}
`;

test("a lockfile that only links a changed package reaches nothing else", () => {
  const before = lock("effect: 4.2.1");
  const linked = lock("effect: 4.2.1, connect: 'link:../connect'");
  const gmail = new Set(["workers/gmail"]);
  assert.equal(onlyLinks(before, linked, gmail), true);
  // A new package: some tests list every worker there is.
  const added = before.replace(
    "packages:",
    "  workers/slack: { dependencies: { effect: 4.2.1 } }\npackages:"
  );
  const slack = new Set(["workers/slack"]);
  assert.equal(onlyLinks(before, added, slack), false);
  assert.equal(onlyLinks(added, before, slack), false);
  // An entry of a package the change does not touch, a new version, and the root's own.
  assert.equal(onlyLinks(before, linked, new Set(["workers/slack"])), false);
  assert.equal(
    onlyLinks(before, lock("effect: 4.2.2", "effect@4.2.2: {}"), gmail),
    false
  );
  assert.equal(
    onlyLinks(before, before.replace("5.1.2", "5.1.3"), gmail),
    false
  );
  assert.equal(
    onlyLinks(before, before.replace("configDependencies", "other"), gmail),
    false
  );
});

test("no package selected is one shard that runs the scripts' tests only", () => {
  assert.deepEqual(shardsOf([]), [
    {
      packages: "",
      parts: "",
      python: false,
      scripts: true,
      shard: "1 of 1",
    },
  ]);
});

test("gateway's tests are dealt in two parts to two shards, and stay whole in one shard", () => {
  const names = Array.from({ length: 30 }, (_, index) => `p${index}`);
  const shards = shardsOf(["gateway", ...names], { gateway: 100 });
  const parts = shards
    .map((shard) => shard.parts)
    .filter((part) => part !== "");
  assert.deepEqual(parts.toSorted(), ["gateway:1/2", "gateway:2/2"]);
  const whole = shards.flatMap((shard) => shard.packages.split(" "));
  assert.ok(!whole.includes("gateway"));
  assert.deepEqual(
    whole.filter((name) => name !== "").toSorted(),
    [...names].toSorted()
  );
  const [alone] = shardsOf(["gateway"]);
  assert.equal(alone?.packages, "gateway");
  assert.equal(alone?.parts, "");
});

test("a few packages whose tests take long are dealt into more shards, and quick ones stay in one", () => {
  const seconds = { gateway: 336, pools: 65, watch: 252 };
  const shards = shardsOf(["gateway", "pools", "watch"], seconds);
  assert.deepEqual(
    shards.map(({ packages, parts }) => [packages, parts]),
    [
      ["", "gateway:1/2 gateway:2/2"],
      ["pools watch", ""],
    ]
  );
  assert.equal(shardsOf(["pools", "watch"], seconds).length, 1);
  // However long they take: never more than six, nor more than there are packages.
  const long = ["a", "b", "c", "d", "e", "f", "g"];
  const hours = Object.fromEntries(long.map((name) => [name, 9000]));
  assert.equal(shardsOf(long, hours).length, 6);
  assert.deepEqual(
    shardsOf(["a", "b"], hours).map(({ packages }) => packages),
    ["b", "a"]
  );
});

test("ci.yml runs the parts a shard is dealt, and gateway's PostgreSQL check with the first", () => {
  const workflow = readFileSync(
    path.join(import.meta.dirname, "../.github/workflows/ci.yml"),
    "utf-8"
  );
  assert.match(workflow, /PARTS: \$\{\{ matrix\.parts \}\}/u);
  assert.match(workflow, /for part in \$PARTS; do\n.*run test --shard=/u);
  assert.ok(workflow.includes("contains(matrix.parts, 'gateway:1/')"));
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
  for (const name of ["aws", "capture", "sample-service"]) {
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
