import "iii-effect/private";
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, test, vi } from "vitest";

import { ensure, git } from "./previous-release/fetch.ts";

let folder = "";
let here = "";
let tries = "";
let commit = "";

// A real fetch from a second repository. Its server side fails as often as it is told.
const failing = (times: number) => {
  const server = path.join(folder, "upload-pack");
  writeFileSync(
    server,
    `#!/bin/sh\necho try >> '${tries}'\n[ "$(wc -l < '${tries}')" -gt ${times} ] || exit 1\nexec git-upload-pack "$@"\n`
  );
  chmodSync(server, 0o700);
  git(here, "config", "remote.origin.uploadpack", server);
};
const tried = () => readFileSync(tries, "utf-8").split("\n").length - 1;

beforeEach(() => {
  // A hook that runs the tests names its own repository here.
  for (const name of Object.keys(process.env)) {
    if (name.startsWith("GIT_")) {
      vi.stubEnv(name, undefined);
    }
  }
  folder = mkdtempSync(path.join(tmpdir(), "previous-release-fetch-"));
  here = path.join(folder, "here");
  tries = path.join(folder, "tries");
  const there = path.join(folder, "there");
  for (const repository of [here, there]) {
    mkdirSync(repository);
    git(repository, "init", "--quiet");
  }
  git(
    there,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "--allow-empty",
    "--message=release"
  );
  commit = git(there, "rev-parse", "HEAD").toString().trim();
  git(here, "remote", "add", "origin", there);
  vi.spyOn(console, "warn");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

test("a fetch that fails once is tried again, and then not at all", () => {
  failing(1);
  ensure(here, commit, 1);
  git(here, "cat-file", "-e", `${commit}^{commit}`);
  assert.equal(tried(), 2);
  assert.match(
    String(vi.mocked(console.warn).mock.calls[0]?.[0]),
    /git ended with exit code 128\. Trying once more\./u
  );
  ensure(here, commit, 1);
  assert.equal(tried(), 2);
});

test("a second failure ends it with git's exit code", () => {
  failing(2);
  assert.throws(
    () => {
      ensure(here, commit, 1);
    },
    {
      message:
        /could not be fetched in two tries: git ended with exit code 128\. Nothing was checked/u,
    }
  );
  assert.equal(tried(), 2);
});
