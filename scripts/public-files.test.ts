import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { test } from "vitest";

import { disablesIn } from "./lint-since.ts";
import { PINNED, sha256 } from "./pinned-upstream.ts";
import { checked, nameOf, skippedRules } from "./public-files.ts";
import { flaggedLines, problems } from "./public-patterns.ts";

const pinned = Object.entries(PINNED);
const formsBlock =
  "packages/console-blocks/src/generated/dashboardblocks/forms/forms-01.tsx";
const dialogParts =
  "packages/ui-sdk-effect/upstream/packages/core/src/components/dialog/dialog-parts.ts";

/** The lines of `bytes` the check flags when it reads them as the file `name`. */
const flagged = (name: string, bytes: Buffer) =>
  flaggedLines({
    lines: bytes.toString("utf-8").split(/\n|\0/u),
    name,
    skipping: skippedRules(name, bytes),
    text: false,
  });

test("check:public reads every file but the lockfile", () => {
  assert.equal(checked("workers/greeter/README.md"), true);
  assert.equal(checked(formsBlock), true);
  assert.equal(checked("pnpm-lock.yaml"), false);
  assert.equal(checked(""), false);
});

test("a file's name keeps a backslash on POSIX: only the platform's separator becomes /", () => {
  assert.equal(nameOf("/r", "/r/a/b.tsx"), "a/b.tsx");
  assert.equal(nameOf("/r", "/r/a\\b.tsx"), "a\\b.tsx");
});

test("every pinned file is still the bytes recorded for it, and needs what it is given", () => {
  for (const [file, pin] of pinned) {
    const bytes = readFileSync(file);
    assert.equal(
      sha256(bytes),
      pin.sha256,
      `${file} changed: check it is upstream's, then record its digest`
    );
    const lines = bytes.toString("utf-8").split(/\n|\0/u);
    for (const why of pin.publicRules) {
      assert.ok(
        lines.some((line) =>
          problems(line).some((p) => p.startsWith(`${why}:`))
        ),
        `${file} is not read with "${why}", which finds nothing in it`
      );
    }
    assert.ok(
      pin.publicRules.length > 0 ||
        disablesIn(bytes.toString("utf-8")).size > 0,
      `${file} is listed for nothing`
    );
    assert.deepEqual(flagged(file, bytes), [], file);
  }
});

test("only a listed path with its recorded bytes skips any rule", () => {
  const bytes = readFileSync(formsBlock);
  assert.deepEqual(skippedRules(formsBlock, bytes), ["email address"]);
  // One byte more, another path, a backslash for a slash, or an unlisted file: no rule skipped.
  assert.deepEqual(
    skippedRules(formsBlock, Buffer.concat([bytes, Buffer.from(" ")])),
    []
  );
  assert.deepEqual(skippedRules(`./${formsBlock}`, bytes), []);
  assert.deepEqual(
    skippedRules(
      formsBlock.replace("forms/forms-01", "forms\\forms-01"),
      bytes
    ),
    []
  );
  assert.deepEqual(skippedRules("workers/greeter/README.md", bytes), []);
  assert.deepEqual(skippedRules("toString", bytes), []);
});

test("a line added to a pinned file fails, and so does everything the file held", () => {
  // Built, so this file holds no address or name for the check to find.
  const cases = [
    { file: formsBlock, line: `'${["samara", "acme.com"].join("@")}'` },
    { file: formsBlock, line: `'${["amara", "acme.com.au"].join("@")}'` },
    { file: formsBlock, line: `'d${["'amara", "acme.com"].join("@")}'` },
    { file: dialogParts, line: `"${["prod-api", "internal"].join(".")}"` },
    { file: dialogParts, line: `"${["prod.api", "internal"].join(".")}"` },
  ];
  for (const { file, line } of cases) {
    const original = readFileSync(file);
    const changed = Buffer.concat([original, Buffer.from(`${line}\n`)]);
    const found = flagged(file, changed);
    assert.ok(
      found.some((flag) => flag.endsWith(line)),
      line
    );
    assert.ok(found.length > 1, `${line}: the file's own words fail again`);
  }
  // The same bytes under a backslash name are an unlisted file.
  const bytes = readFileSync(formsBlock);
  assert.ok(
    flagged(formsBlock.replace("forms/forms-01", "forms\\forms-01"), bytes)
      .length > 0
  );
});
