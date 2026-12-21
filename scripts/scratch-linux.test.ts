import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, test } from "vitest";

import { PINNED_III, readReleases } from "./engine-binary.ts";
import {
  isEngineCommand,
  markerPath,
  readMarker,
  refusal,
  systemProbes,
} from "./scratch-engine.ts";
import { linuxEngineOf, startTicks } from "./scratch-linux.ts";

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "engine-identity-")));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});
const compose = path.join(root, ".iii/engine/.iii/compose");
const config = path.join(compose, "default/engine-config.yaml");
const binary = path.join(root, "iii");
mkdirSync(path.dirname(config), { recursive: true });
writeFileSync(config, "");
writeFileSync(binary, "");

const previous = {
  pid: 4242,
  composePid: 4241,
  httpPort: 50_124,
  port: 50_123,
  url: "ws://127.0.0.1:50123",
  iii: PINNED_III,
  startedAt: "2026-12-12T00:00:00.000Z",
};
const linux = {
  binary,
  bootId: "02d672d0-1ff3-4c79-8609-b5f56314f4c0",
  startTicks: "43210",
};
const marker = { ...previous, linux };
const pin = readReleases()[PINNED_III]?.platforms["linux-x64"]?.binarySha256;
assert.ok(pin !== undefined);
const engine = {
  uid: 1000,
  status: "Name:\tiii:e:default\nUid:\t1000\t1000\t1000\t1000\n",
  cmdline: `iii:e:default\0--config\0${config}\0`,
  executable: binary,
  bootId: linux.bootId,
  startTicks: linux.startTicks,
  sha256: pin,
};

test("the Linux role, owner, running image, exact config and birth must all match", () => {
  assert.ok(linuxEngineOf(marker, root, () => engine, "x64"));
  for (const change of [
    { cmdline: engine.cmdline.replace(root, `${root}-other`) },
    { cmdline: "iii\0--config\0/shared/engine.yaml\0" },
    { cmdline: engine.cmdline.replace("iii:e:", "iii:c:") },
    { cmdline: `${engine.cmdline}--extra\0` },
    { executable: "/other/iii" },
    { sha256: "0".repeat(64) },
    { status: "Uid:\t1001\t1001\t1001\t1001\n" },
    { status: "Uid:\t1000\t1001\t1000\t1000\n" },
    { status: "" },
    { bootId: "52b6c2d7-27e1-43fd-87b0-7143f1861355" },
    { startTicks: "43211" },
  ]) {
    assert.equal(
      linuxEngineOf(marker, root, () => ({ ...engine, ...change }), "x64"),
      false
    );
  }
  assert.equal(
    linuxEngineOf(
      marker,
      root,
      () => {
        throw new Error("procfs unavailable");
      },
      "x64"
    ),
    false
  );
});

test("a marker must match the pinned version, URL and prepared binary", () => {
  for (const change of [
    { iii: "0.0.1" },
    { url: "ws://127.0.0.1:50456" },
    { linux: { ...linux, binary: path.join(root, "other", "iii") } },
  ]) {
    assert.equal(
      linuxEngineOf({ ...marker, ...change }, root, () => engine, "x64"),
      false
    );
  }
});

test("only the scratch engine child supplies field 22 of proc_pid_stat", () => {
  const stat = `4242 (iii:e:default) S 4241 ${"0 ".repeat(17)}43210 0 0`;
  assert.equal(startTicks(stat, 4242, 4241), "43210");
  for (const wrong of [
    stat.replace("iii:e", "iii:c"),
    stat.replace("4241", "1000"),
    stat.replace("43210", "x"),
    "",
  ]) {
    assert.throws(() => startTicks(wrong, 4242, 4241));
  }
});

test("older markers still decode but need a restart on Linux", () => {
  writeFileSync(markerPath(root), JSON.stringify(previous));
  assert.deepEqual(readMarker(root), previous);
  assert.equal(
    linuxEngineOf(previous, root, () => engine, "x64"),
    false
  );
  if (process.platform === "linux") {
    assert.match(
      refusal(previous.url, root, {}, { ...systemProbes, alive: () => true }) ??
        "",
      /Stop and restart/u
    );
  }
});

test("the macOS process check still requires the iii command and local config", () => {
  const command = `${binary} --config ${config}`;
  assert.ok(isEngineCommand(binary, command, compose));
  assert.equal(isEngineCommand(binary, command, `${compose}-other`), false);
  assert.equal(
    isEngineCommand(binary, "iii --config /shared/config", compose),
    false
  );
  assert.equal(isEngineCommand("iii:e:default", command, compose), false);
});
