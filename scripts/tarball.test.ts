import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { tarball } from "./tarball.ts";

// A path longer than the 100 bytes of a ustar name field, which goes into its prefix field.
const DEEP = `skills/${"a-long-folder-name-".repeat(5)}`;
const LONG = `${DEEP}/reference.md`;

/** A small bundle-shaped folder, its files written at `when`. */
const folder = (when: Date) => {
  const root = mkdtempSync(path.join(tmpdir(), "tarball-"));
  mkdirSync(path.join(root, "dist"));
  mkdirSync(path.join(root, DEEP), { recursive: true });
  const files = {
    "README.md": "# a worker\n",
    "dist/index.js": "console.log('hi');\n".repeat(100),
    "skills/SKILL.md": "---\nname: a\n---\n",
    [LONG]: "long\n",
  };
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(path.join(root, name), body);
    utimesSync(path.join(root, name), when, when);
  }
  chmodSync(path.join(root, "dist/index.js"), 0o755);
  return root;
};

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

await test("the same files pack to the same bytes, whenever they were written", () => {
  const first = folder(new Date("2026-01-01T00:00:00Z"));
  const second = folder(new Date("2026-12-08T09:30:00Z"));
  try {
    assert.equal(sha(tarball(first)), sha(tarball(second)));
    writeFileSync(path.join(second, "README.md"), "# changed\n");
    assert.notEqual(sha(tarball(first)), sha(tarball(second)));
  } finally {
    rmSync(first, { force: true, recursive: true });
    rmSync(second, { force: true, recursive: true });
  }
});

await test("the system's tar reads it back whole, modes and long names included", () => {
  const source = folder(new Date());
  const out = mkdtempSync(path.join(tmpdir(), "tarball-out-"));
  try {
    const archive = path.join(out, "bundle.tar.gz");
    writeFileSync(archive, tarball(source));
    const into = path.join(out, "x");
    mkdirSync(into);
    execFileSync("tar", ["-xzf", archive, "-C", into]);
    for (const name of [
      "README.md",
      "dist/index.js",
      "skills/SKILL.md",
      LONG,
    ]) {
      assert.equal(
        readFileSync(path.join(into, name), "utf-8"),
        readFileSync(path.join(source, name), "utf-8"),
        name
      );
    }
    const listed = execFileSync("tar", ["-tvzf", archive], {
      encoding: "utf-8",
    });
    assert.match(listed, /-rwxr-xr-x.*dist\/index\.js/u);
    assert.match(listed, /-rw-r--r--.*README\.md/u);
  } finally {
    rmSync(source, { force: true, recursive: true });
    rmSync(out, { force: true, recursive: true });
  }
});
