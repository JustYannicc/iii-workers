// The processes and ports of a scratch engine, as `pnpm engine` handles them: a free loopback
// port, waiting for a condition, and reading iii's own process list (`iii ps --json`) and
// project status (`compose::status`) for the processes and readiness of one compose project.
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

import { Option, Schema } from "effect";

import { NEVER_SCRATCH } from "./scratch-engine.ts";
import { isRecord } from "./worker-shape.ts";

/** Listens on 127.0.0.1:`port` for a moment: the port it got, or undefined when it is taken. */
const tryListen = async (port: number): Promise<number | undefined> => {
  const server = createServer();
  try {
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    return isRecord(address) && Number.isInteger(address.port)
      ? Number(address.port)
      : undefined;
  } catch {
    return undefined;
  } finally {
    server.close();
  }
};

export const portFree = async (port: number): Promise<boolean> =>
  !NEVER_SCRATCH.has(port) && (await tryListen(port)) === port;

/** A loopback port the OS hands out: never one in NEVER_SCRATCH, nor one in `taken`. */
export const freePort = async (taken: readonly number[]): Promise<number> => {
  const port = await tryListen(0);
  if (port === undefined) {
    throw new Error("no free port on 127.0.0.1");
  }
  return NEVER_SCRATCH.has(port) || taken.includes(port)
    ? await freePort(taken)
    : port;
};

/** Asks `check` every `everyMs` until it answers, or `deadline` (epoch ms) passes. */
export const poll = async <T>(
  check: () => T | undefined,
  everyMs: number,
  deadline: number
): Promise<T | undefined> => {
  const found = check();
  if (found !== undefined || Date.now() >= deadline) {
    return found;
  }
  await sleep(everyMs);
  return await poll(check, everyMs, deadline);
};

const PsEntrySchema = Schema.Struct({
  compose_file: Schema.optional(Schema.NullOr(Schema.String)),
  kind: Schema.String,
  pid: Schema.Int,
});
export type PsEntry = typeof PsEntrySchema.Type;

const decodeEntry = Schema.decodeUnknownOption(PsEntrySchema);

/**
 * The processes in `iii ps --json` output that belong to the compose project `composeFile`. Each
 * entry is read on its own, so one this script does not understand hides no other.
 */
export const projectProcesses = (
  psJson: string,
  composeFile: string
): readonly PsEntry[] =>
  Option.getOrElse(
    Schema.decodeUnknownOption(
      Schema.fromJsonString(Schema.Array(Schema.Unknown))
    )(psJson),
    (): readonly unknown[] => []
  )
    .flatMap((entry) => Option.toArray(decodeEntry(entry)))
    .filter((each) => each.compose_file === composeFile);

const Status = Schema.Struct({
  containers: Schema.Array(Schema.Struct({ state: Schema.String })),
});

/**
 * What `compose::status` output says of the project: `ready` once every container is, `failed`
 * as soon as one has failed for good, else `waiting`.
 */
export const composeState = (
  statusJson: string
): "ready" | "failed" | "waiting" =>
  Option.match(
    Schema.decodeUnknownOption(Schema.fromJsonString(Status))(statusJson),
    {
      onNone: () => "waiting",
      onSome: ({ containers }) => {
        if (containers.some((each) => each.state === "failed")) {
          return "failed";
        }
        return containers.length > 0 &&
          containers.every((each) => each.state === "ready")
          ? "ready"
          : "waiting";
      },
    }
  );

/**
 * The TCP listeners of `pids` bound anywhere but 127.0.0.1, as `pid address` (such as `4242
 * *:3111`): what would let another machine reach a scratch engine's workers.
 */
export const offLoopback = (pids: readonly number[]): string[] => {
  if (pids.length === 0) {
    return [];
  }
  try {
    return listenersOffLoopback(
      execFileSync(
        "lsof",
        ["-nP", "-a", "-p", pids.join(","), "-iTCP", "-sTCP:LISTEN", "-Fpn"],
        { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }
      )
    );
  } catch (error) {
    // lsof exits 1 when one of the pids is gone or none listens, and still prints what the
    // others listen on: that output is read all the same.
    return error instanceof Error && "stdout" in error
      ? listenersOffLoopback(String(error.stdout))
      : [];
  }
};

/** `lsof -Fpn` output's listeners bound anywhere but 127.0.0.1, as `pid address`. */
export const listenersOffLoopback = (lsofFields: string): string[] => {
  let pid = "";
  return lsofFields.split("\n").flatMap((line) => {
    if (line.startsWith("p")) {
      pid = line.slice(1);
      return [];
    }
    return line.startsWith("n") && !line.startsWith("n127.0.0.1:")
      ? [`${pid} ${line.slice(1)}`]
      : [];
  });
};
