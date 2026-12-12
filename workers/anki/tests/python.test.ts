// What the worker's Python program runs on is pinned: every package by version and hash, Anki at
// the version the worker is built for. pnpm --filter anki python installs it with hashes required.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { ANKI_VERSION, machine } from "../src/machine.ts";
import { needs, pythonMissing, uvMissing } from "./python-env.ts";

const lock = readFileSync(
  new URL("../python/requirements.txt", import.meta.url),
  "utf-8"
);
const packages = lock
  .split(/\n(?=[a-z])/u)
  .filter((entry) => /^[a-z]/u.test(entry));

await test("the lock pins Anki at the version the worker is built for", () => {
  assert.ok(
    packages.some((entry) => entry.startsWith(`anki==${ANKI_VERSION} `))
  );
});

await test("every package in the lock has an exact version and a hash", () => {
  assert.ok(packages.length > 1);
  for (const entry of packages) {
    assert.match(entry, /^[a-z0-9._-]+==[^\s;]+/u, entry.split("\n")[0]);
    assert.match(entry, /--hash=sha256:[0-9a-f]{64}/u, entry.split("\n")[0]);
  }
});

/** uv, with the network off: nothing it installs can come from anywhere but the folder given. */
const uv = (...args: string[]) =>
  spawnSync("uv", args, {
    encoding: "utf-8",
    env: { ...process.env, UV_OFFLINE: "1" },
  });

// A wheel made on the spot, so the proof needs no registry and no cache: the smallest package pip
// accepts, written by the Python the tests run.
const WHEEL = String.raw`
import sys, zipfile
name = "tinyprobe-0.1-py3-none-any.whl"
files = {
    "tinyprobe/__init__.py": "",
    "tinyprobe-0.1.dist-info/METADATA": "Metadata-Version: 2.1\nName: tinyprobe\nVersion: 0.1\n",
    "tinyprobe-0.1.dist-info/WHEEL": "Wheel-Version: 1.0\nGenerator: test\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
}
files["tinyprobe-0.1.dist-info/RECORD"] = "".join(f"{path},,\n" for path in files) + "tinyprobe-0.1.dist-info/RECORD,,\n"
with zipfile.ZipFile(sys.argv[1] + "/" + name, "w") as wheel:
    for path, text in files.items():
        wheel.writestr(path, text)
`;

// With hashes required and nothing but a local folder to install from, uv installs a package
// only when its hash matches the requirement: one with another hash and one without a hash are
// refused, the same package with its own hash installs. This is the rule python/requirements.txt
// is installed by (pnpm --filter anki python, the server's install), shown with nothing fetched.
interface Installs {
  readonly made: SpawnSyncReturns<string>;
  readonly venv: SpawnSyncReturns<string>;
  readonly wrong: SpawnSyncReturns<string>;
  readonly unpinned: SpawnSyncReturns<string>;
  readonly pinned: SpawnSyncReturns<string>;
}

/** The wheel, a virtual environment and the three installs, run once before the assertions. */
const tryInstalls = (): Installs => {
  const dir = mkdtempSync(path.join(tmpdir(), "anki-hashes-"));
  const [python = ""] = machine().python;
  const venv = path.join(dir, "venv");
  const wheels = path.join(dir, "wheels");
  const install = (requirements: string) => {
    const file = path.join(dir, "requirements.txt");
    writeFileSync(file, requirements);
    return uv(
      "pip",
      "install",
      "--reinstall",
      "--no-index",
      "--find-links",
      wheels,
      "--python",
      path.join(venv, "bin/python"),
      "--require-hashes",
      "-r",
      file
    );
  };
  try {
    mkdirSync(wheels);
    const made = spawnSync(python, ["-I", "-c", WHEEL, wheels], {
      encoding: "utf-8",
    });
    const wheel = path.join(wheels, "tinyprobe-0.1-py3-none-any.whl");
    const hash =
      made.status === 0
        ? createHash("sha256").update(readFileSync(wheel)).digest("hex")
        : "";
    // In this order: the environment first, then the refusals, then the install that works.
    const made_venv = uv("venv", "--quiet", "--python", python, venv);
    const wrong = install(`tinyprobe==0.1 --hash=sha256:${"0".repeat(64)}\n`);
    const unpinned = install("tinyprobe==0.1\n");
    const pinned = install(`tinyprobe==0.1 --hash=sha256:${hash}\n`);
    return { made, pinned, unpinned, venv: made_venv, wrong };
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
};

await needs(
  "the installer refuses a wrong or missing hash, offline",
  pythonMissing() ?? uvMissing(),
  async () => {
    const installs = tryInstalls();
    await test("the installer refuses a wrong or missing hash, offline", () => {
      assert.equal(installs.made.status, 0, installs.made.stderr);
      assert.equal(installs.venv.status, 0, installs.venv.stderr);
      assert.notEqual(installs.wrong.status, 0, "a wrong hash was installed");
      assert.match(installs.wrong.stderr, /hash/iu);
      assert.notEqual(
        installs.unpinned.status,
        0,
        "a package without a hash was installed"
      );
      assert.match(installs.unpinned.stderr, /hash/iu);
      assert.equal(installs.pinned.status, 0, installs.pinned.stderr);
    });
  }
);
