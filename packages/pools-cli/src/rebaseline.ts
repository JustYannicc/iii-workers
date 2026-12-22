import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import { NoticeError } from "./access.ts";

const poolName = /^[a-zA-Z0-9._-]{1,128}$/u;
const timeout = 30_000;
const success = Buffer.from("rebaseline-enrollment complete\n");
const alreadyVerified = Buffer.from("Enrollment is already verified.\n");
const refused = Buffer.from("Enrollment rebaseline refused.\n");
const uncertain = new NoticeError(
  "Enrollment rebaseline outcome is unknown. Inspect the Access audit and usage history before running it again."
);
const releaseManifest = Schema.Struct({
  runtime: Schema.NonEmptyString,
  backend: Schema.NonEmptyString,
  stage: Schema.NonEmptyString,
  images: Schema.Record(Schema.String, Schema.NonEmptyString),
});

export interface RebaselineCommand {
  readonly releaseRoot: string;
  readonly entryFile: string;
  readonly accessConfigFile: string;
  readonly poolName: string;
}

const permissionsOf = (mode: number) => mode % 0o1000;

const noGroupOrOtherWrite = (mode: number) => {
  const permissions = permissionsOf(mode);
  const group = Math.floor(permissions / 0o10) % 0o10;
  const other = permissions % 0o10;
  return group % 4 < 2 && other % 4 < 2;
};

const owned = (file: string, directory: boolean) => {
  const stat = lstatSync(file);
  const permissions = permissionsOf(stat.mode);
  if (
    stat.isSymbolicLink() ||
    (directory ? !stat.isDirectory() : !stat.isFile()) ||
    (stat.nlink !== 1 && !directory) ||
    (process.getuid !== undefined && stat.uid !== process.getuid()) ||
    !noGroupOrOtherWrite(stat.mode) ||
    (directory && permissions !== 0o700)
  ) {
    throw new NoticeError(
      "Use a private, owner-controlled release and Access configuration."
    );
  }
};

const configFile = (value: string | undefined) => {
  if (value === undefined || !path.isAbsolute(value)) {
    throw new NoticeError(
      "Set ACCESS_CONFIG_FILE to the private Access configuration on this host."
    );
  }
  try {
    const absolute = path.resolve(value);
    if (absolute !== value || realpathSync(absolute) !== absolute) {
      throw new NoticeError(
        "ACCESS_CONFIG_FILE must be an absolute regular file without links."
      );
    }
    const descriptor = openSync(
      absolute,
      constants.O_RDONLY + constants.O_NOFOLLOW + constants.O_NONBLOCK
    );
    try {
      const stat = fstatSync(descriptor);
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        (process.getuid !== undefined && stat.uid !== process.getuid()) ||
        permissionsOf(stat.mode) % 0o100 !== 0 ||
        stat.size > 1_048_576
      ) {
        throw new NoticeError(
          "ACCESS_CONFIG_FILE must be a private owner-only regular file."
        );
      }
      const decoded: unknown = JSON.parse(readFileSync(descriptor, "utf-8"));
      if (
        !Schema.is(Schema.Struct({ databaseUrl: Schema.NonEmptyString }))(
          decoded
        )
      ) {
        throw new NoticeError("ACCESS_CONFIG_FILE has no Access database URL.");
      }
    } finally {
      closeSync(descriptor);
    }
    return absolute;
  } catch (error) {
    if (error instanceof NoticeError) {
      throw error;
    }
    throw new NoticeError("ACCESS_CONFIG_FILE is unreadable or malformed.");
  }
};

const release = (value: string) => {
  if (!path.isAbsolute(value)) {
    throw new NoticeError(
      "Supply an absolute path to a trusted, verified release directory."
    );
  }
  try {
    const root = path.resolve(value);
    if (root !== value || realpathSync(root) !== root) {
      throw new NoticeError(
        "The release directory must be a physical path without links."
      );
    }
    owned(root, true);
    const manifestPath = path.join(root, "release.json");
    const commands = path.join(root, "commands");
    const entry = path.join(commands, "database.mjs");
    owned(manifestPath, false);
    owned(commands, true);
    owned(entry, false);
    const data: unknown = JSON.parse(readFileSync(manifestPath, "utf-8"));
    const parsed = Schema.decodeUnknownSync(releaseManifest)(data);
    const expectedImages = [
      "engine",
      "proxy",
      "pools",
      "access",
      "ledger",
      "watch",
      "gateway",
    ];
    if (
      Object.keys(parsed.images).length !== expectedImages.length ||
      expectedImages.some((name) => !(name in parsed.images))
    ) {
      throw new NoticeError(
        "The release directory has no manifest in the expected shape."
      );
    }
    return { root, entry };
  } catch (error) {
    if (error instanceof NoticeError) {
      throw error;
    }
    throw new NoticeError(
      "The release directory is inaccessible, untrusted or has no manifest in the expected shape."
    );
  }
};

export const prepareRebaseline = (
  releaseDirectory: string,
  accessConfig: string | undefined,
  pool: string | undefined
): RebaselineCommand => {
  const checkedRelease = release(releaseDirectory);
  if (pool === undefined || !poolName.test(pool)) {
    throw new NoticeError(
      "Set POOL_NAME to the configured pool identifier on this host."
    );
  }
  return {
    releaseRoot: checkedRelease.root,
    entryFile: checkedRelease.entry,
    accessConfigFile: configFile(accessConfig),
    poolName: pool,
  };
};

type ChildReply = Pick<
  SpawnSyncReturns<Buffer>,
  "error" | "signal" | "status" | "stdout" | "stderr"
>;

export const rebaselineResult = (reply: ChildReply, elapsedMs: number) => {
  if (
    reply.error !== undefined ||
    reply.signal !== null ||
    elapsedMs >= timeout
  ) {
    throw uncertain;
  }
  const { status, stdout, stderr } = reply;
  if (status === 0 && stdout.equals(success) && stderr.length === 0) {
    return "complete" as const;
  }
  if (status === 1 && stdout.length === 0) {
    if (stderr.equals(alreadyVerified)) {
      return "already-verified" as const;
    }
    if (stderr.equals(refused)) {
      return "denied" as const;
    }
  }
  throw uncertain;
};

export const runRebaselineChild = (
  command: RebaselineCommand,
  node: string,
  session: string
) => {
  if (!/^[A-Za-z0-9_-]{43}$/u.test(session)) {
    throw uncertain;
  }
  let result: SpawnSyncReturns<Buffer>;
  const started = performance.now();
  try {
    result = spawnSync(node, [command.entryFile, "rebaseline-enrollment"], {
      cwd: command.releaseRoot,
      env: {
        ACCESS_CONFIG_FILE: command.accessConfigFile,
        POOL_NAME: command.poolName,
      },
      input: session,
      timeout,
      maxBuffer: 1024,
      windowsHide: true,
    });
  } catch {
    throw uncertain;
  }
  return rebaselineResult(result, performance.now() - started);
};
