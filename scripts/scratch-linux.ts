// Compose on Linux sets both comm and argv[0] to a role label. Neither
// identifies the executable. Read the running image through procfs.
import { createHash } from "node:crypto";
import { readFileSync, readlinkSync, realpathSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import { PINNED_III, readReleases } from "./engine-binary.ts";
import type { Marker } from "./scratch-engine.ts";

export const LinuxIdentity = Schema.Struct({
  binary: Schema.String,
  bootId: Schema.String.check(Schema.isUUID()),
  startTicks: Schema.String.check(Schema.isPattern(/^[0-9]+$/u)),
});

const bootId = () =>
  readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim();

// proc_pid_stat(5) field 22. Only the fixed scratch namespace is valid.
// An exact comm also makes the field offsets unambiguous.
export const startTicks = (stat: string, pid: number, parent: number) => {
  const fields = stat.split(" ");
  const [ticks] = fields.slice(21);
  if (
    fields[0] !== String(pid) ||
    fields[1] !== "(iii:e:default)" ||
    fields[3] !== String(parent) ||
    ticks === undefined ||
    !/^[0-9]+$/u.test(ticks)
  ) {
    throw new Error("Unexpected Linux scratch engine process");
  }
  return ticks;
};

const ticksOf = (pid: number, parent: number) =>
  startTicks(readFileSync(`/proc/${pid}/stat`, "utf-8"), pid, parent);

export const linuxIdentity = (binary: string, pid: number, parent: number) =>
  Schema.decodeUnknownSync(LinuxIdentity)({
    binary: realpathSync(binary),
    bootId: bootId(),
    startTicks: ticksOf(pid, parent),
  });

interface ProcessInfo {
  readonly uid: number | undefined;
  readonly status: string;
  readonly executable: string;
  readonly cmdline: string;
  readonly bootId: string;
  readonly startTicks: string;
  readonly sha256: string;
}

const inspect = (marker: Marker): ProcessInfo => {
  const { pid, composePid } = marker;
  const proc = `/proc/${pid}`;
  const before = ticksOf(pid, composePid);
  const info = {
    uid: process.geteuid?.(),
    status: readFileSync(`${proc}/status`, "utf-8"),
    executable: readlinkSync(`${proc}/exe`),
    cmdline: readFileSync(`${proc}/cmdline`, "utf-8"),
    bootId: bootId(),
    startTicks: before,
    sha256: createHash("sha256")
      .update(readFileSync(`${proc}/exe`))
      .digest("hex"),
  };
  if (ticksOf(pid, composePid) !== before) {
    throw new Error("Linux scratch engine changed during inspection");
  }
  return info;
};

const sameUser = ({ uid, status }: ProcessInfo) => {
  const ids = status
    .split("\n")
    .find((line) => line.startsWith("Uid:"))
    ?.trim()
    .split(/\s+/u)
    .slice(1);
  return (
    uid !== undefined &&
    ids?.length === 4 &&
    ids.every((id) => id === String(uid))
  );
};

export const linuxEngineOf = (
  marker: Marker,
  root: string,
  read = inspect,
  arch = process.arch
) => {
  try {
    const { linux } = marker;
    if (
      !linux ||
      marker.iii !== PINNED_III ||
      marker.url !== `ws://127.0.0.1:${marker.port}`
    ) {
      return false;
    }
    const config = path.join(
      realpathSync(root),
      ".iii/engine/.iii/compose/default/engine-config.yaml"
    );
    const pin =
      readReleases()[PINNED_III]?.platforms[`linux-${arch}`]?.binarySha256;
    const info = read(marker);
    return (
      sameUser(info) &&
      info.bootId === linux.bootId &&
      info.startTicks === linux.startTicks &&
      info.executable === linux.binary &&
      path.isAbsolute(linux.binary) &&
      realpathSync(linux.binary) === linux.binary &&
      pin !== undefined &&
      info.sha256 === pin &&
      info.cmdline === `iii:e:default\0--config\0${config}\0` &&
      realpathSync(config) === config
    );
  } catch {
    return false;
  }
};
