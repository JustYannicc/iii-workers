import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { hookExit, lintedPath } from "./agent-edit-hook.ts";

const root = "/work/iii-workers";

await test("a file the repository's lint covers is linted, absolute or relative", () => {
  assert.equal(
    lintedPath(root, "/work/iii-workers/workers/todoist/src/index.ts"),
    "workers/todoist/src/index.ts"
  );
  assert.equal(lintedPath(root, "README.md"), "README.md");
});

await test("an example, ui-sdk-effect, a file outside the repository, or a payload with no file passes quietly", () => {
  assert.equal(
    lintedPath(root, "/work/iii-workers/examples/shadcn-atoms/lint.config.ts"),
    undefined
  );
  assert.equal(
    lintedPath(root, "/work/iii-workers/packages/ui-sdk-effect/scripts/pin.ts"),
    undefined
  );
  assert.equal(
    lintedPath(root, "/work/iii-workers/.claude/worktrees/x/src/a.ts"),
    undefined
  );
  assert.equal(lintedPath(root, "/work/other/src/index.ts"), undefined);
  assert.equal(lintedPath(root, "/work/iii-workers"), undefined);
  assert.equal(lintedPath(root, undefined), undefined);
  assert.equal(lintedPath(root, ""), undefined);
});

// macOS's temporary folder is a symbolic link (/var to /private/var); a payload may name either.
const linked = mkdtempSync(path.join(tmpdir(), "agent-edit-hook-"));
writeFileSync(path.join(linked, "a.ts"), "");
after(() => {
  rmSync(linked, { force: true, recursive: true });
});

await test("a file named through a symbolic link of the repository is still inside it", () => {
  assert.equal(
    lintedPath(linked, path.join(realpathSync(linked), "a.ts")),
    "a.ts"
  );
  assert.equal(
    lintedPath(realpathSync(linked), path.join(linked, "a.ts")),
    "a.ts"
  );
});

await test("ultracite's failure goes back to the agent as exit 2; a pass or a file it does not cover is 0", () => {
  assert.equal(hookExit(0, ""), 0);
  assert.equal(hookExit(1, "a.ts:1:2: error anti-slop(no-runtime-typeof)"), 2);
  assert.equal(hookExit(null, "killed"), 2);
  assert.equal(hookExit(1, "No files found to lint"), 0);
});
