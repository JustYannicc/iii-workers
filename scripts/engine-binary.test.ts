import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import {
  PINNED_III,
  cacheDir,
  readReleases,
  resolveIii,
} from "./engine-binary.ts";
import type { Fetcher, Machine, Releases } from "./engine-binary.ts";

const homes: string[] = [];
after(() => {
  for (const home of homes) {
    rmSync(home, { force: true, recursive: true });
  }
});

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

const ARCHIVE = "the archive";
const BINARY = "the iii binary";

const releases: Releases = {
  "0.27.1": {
    platforms: {
      "darwin-arm64": {
        asset: "iii-aarch64-apple-darwin.tar.gz",
        binarySha256: sha(BINARY),
        sha256: sha(ARCHIVE),
      },
    },
    tag: "iii/v0.27.1",
  },
};

const machine = (overrides: Partial<Machine> = {}): Machine => {
  const home = mkdtempSync(path.join(tmpdir(), "engine-binary-"));
  homes.push(home);
  return { arch: "arm64", env: {}, home, platform: "darwin", ...overrides };
};

/** Serves `archive` for every download and unpacks `binary` from it; records the urls asked for. */
const fetcher = (archive = ARCHIVE, binary = BINARY) => {
  const urls: string[] = [];
  const served: Fetcher = {
    download: async (url, file) => {
      urls.push(url);
      writeFileSync(file, archive, { flag: "wx" });
      await Promise.resolve();
    },
    extract: (_archive, into) => {
      writeFileSync(path.join(into, "iii"), binary);
    },
  };
  return { served, urls };
};

const cached = (where: Machine) => path.join(cacheDir(where, "0.27.1"), "iii");

await test("III_BIN wins: nothing is downloaded or read from the cache", async () => {
  const { served, urls } = fetcher();
  const where = machine({ env: { III_BIN: "/opt/iii/iii" } });
  assert.deepEqual(await resolveIii("0.27.1", releases, where, served), {
    bin: "/opt/iii/iii",
    from: "III_BIN",
  });
  assert.deepEqual(urls, []);
});

await test("III_BIN naming a file not called iii is refused, since the check would not know its engine", async () => {
  const { served, urls } = fetcher();
  await assert.rejects(
    resolveIii(
      "0.27.1",
      releases,
      machine({ env: { III_BIN: "/opt/iii-0.27" } }),
      served
    ),
    /must name a file called iii/u
  );
  assert.deepEqual(urls, []);
});

await test("a miss downloads the pinned release's asset, checks it, and caches an executable iii", async () => {
  const { served, urls } = fetcher();
  const where = machine();
  const source = await resolveIii("0.27.1", releases, where, served);
  assert.deepEqual(source, { bin: cached(where), from: "download" });
  assert.deepEqual(urls, [
    "https://github.com/iii-hq/iii/releases/download/iii/v0.27.1/iii-aarch64-apple-darwin.tar.gz",
  ]);
  assert.equal(readFileSync(source.bin, "utf-8"), BINARY);
  assert.equal(statSync(source.bin).mode % 0o1000, 0o755);
  // Only the binary is left: the download folder went.
  assert.deepEqual(readdirSync(path.dirname(source.bin)), ["iii"]);
});

await test("a hit reuses the cached binary without downloading", async () => {
  const where = machine();
  await resolveIii("0.27.1", releases, where, fetcher().served);
  const { served, urls } = fetcher();
  assert.deepEqual(await resolveIii("0.27.1", releases, where, served), {
    bin: cached(where),
    from: "cache",
  });
  assert.deepEqual(urls, []);
});

await test("a cached binary that changed is fetched again, never run", async () => {
  const where = machine();
  await resolveIii("0.27.1", releases, where, fetcher().served);
  writeFileSync(cached(where), "tampered");
  const { served, urls } = fetcher();
  const source = await resolveIii("0.27.1", releases, where, served);
  assert.equal(source.from, "download");
  assert.equal(urls.length, 1);
  assert.equal(readFileSync(source.bin, "utf-8"), BINARY);
});

await test("a download whose checksum differs is refused and deleted", async () => {
  const where = machine();
  await assert.rejects(
    resolveIii("0.27.1", releases, where, fetcher("not the archive").served),
    /SHA-256 [0-9a-f]{64}, not the [0-9a-f]{64} committed .* deleted and nothing ran/u
  );
  assert.equal(existsSync(cached(where)), false);
  assert.deepEqual(readdirSync(cacheDir(where, "0.27.1")), []);
});

await test("an archive whose iii differs from the committed sum is refused and deleted", async () => {
  const where = machine();
  await assert.rejects(
    resolveIii(
      "0.27.1",
      releases,
      where,
      fetcher(ARCHIVE, "another binary").served
    ),
    /inside iii-aarch64-apple-darwin\.tar\.gz is not the one/u
  );
  assert.deepEqual(readdirSync(cacheDir(where, "0.27.1")), []);
});

const refusesUnlisted = async (version: string, where: Machine) => {
  const { served, urls } = fetcher();
  await assert.rejects(
    resolveIii(version, releases, where, served),
    /has no SHA-256 for iii .* Set III_BIN/u
  );
  assert.deepEqual(urls, []);
};

await test("a platform with no committed checksum is refused, pointing at III_BIN", async () => {
  await refusesUnlisted("0.27.1", machine({ arch: "x64", platform: "win32" }));
});

await test("a version with no committed checksum is refused, pointing at III_BIN", async () => {
  await refusesUnlisted("0.99.0", machine());
});

await test("the cache folder: Library/Caches in the home folder on macOS, XDG_CACHE_HOME or .cache there elsewhere", () => {
  const home = "/srv/u";
  const at = (platform: string, env: Machine["env"] = {}) =>
    cacheDir({ arch: "x64", env, home, platform }, "0.27.1");
  assert.equal(
    at("darwin", { XDG_CACHE_HOME: "/x" }),
    "/srv/u/Library/Caches/iii-workers/iii/0.27.1"
  );
  assert.equal(at("linux"), "/srv/u/.cache/iii-workers/iii/0.27.1");
  assert.equal(
    at("linux", { XDG_CACHE_HOME: "/x/cache" }),
    "/x/cache/iii-workers/iii/0.27.1"
  );
  // A relative XDG_CACHE_HOME is invalid by the spec, and ignored.
  assert.equal(
    at("linux", { XDG_CACHE_HOME: "cache" }),
    "/srv/u/.cache/iii-workers/iii/0.27.1"
  );
});

await test("the committed table covers the pinned iii on macOS and Linux, arm64 and x64", () => {
  const table = readReleases();
  const version = PINNED_III;
  assert.deepEqual(Object.keys(table[version]?.platforms ?? {}).toSorted(), [
    "darwin-arm64",
    "darwin-x64",
    "linux-arm64",
    "linux-x64",
  ]);
});
