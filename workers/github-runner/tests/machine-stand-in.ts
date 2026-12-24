// Connect's socket and the program that makes a machine, as this worker meets them.
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { onTestFinished } from "vitest";

import { listen } from "./listen.ts";

const HOUR = 3_600_000;

const folderOf = async (name: string) => {
  const folder = await mkdtemp(path.join(tmpdir(), name));
  onTestFinished(async () => {
    await rm(folder, { force: true, recursive: true });
  });
  return folder;
};

/** Connect's socket: what it refuses next, and what it was asked. */
export const startConnect = async () => {
  const socket = path.join(await folderOf("ghr-"), "c.sock");
  const asked: string[] = [];
  const refusals: {
    readonly error: string;
    readonly retry_after_s?: number;
    readonly status: number;
  }[] = [];
  const token = "REGISTRATION-SECRET";
  await listen((request, response, text) => {
    asked.push(`${request.method} ${request.url} ${text}`);
    const { status = 200, ...refusal } = refusals.shift() ?? {};
    response.writeHead(status, {
      "content-type": "application/json",
    });
    response.end(
      JSON.stringify(
        status === 200
          ? { expires_at: new Date(Date.now() + HOUR).toISOString(), token }
          : refusal
      )
    );
  }, socket);
  return { asked, refusals, socket, token };
};

/** A program that makes no machine: it writes down its order and does as `script` says. */
export const program = async (script: string) => {
  const folder = await folderOf("ghr-vm-");
  const file = path.join(folder, "vm");
  await writeFile(
    file,
    `#!/bin/sh\ncat > "$(dirname "$0")/order"\nenv > "$(dirname "$0")/env"\n${script}\n`
  );
  await chmod(file, 0o755);
  return {
    command: [file, "run"] as const,
    env: async () => await readFile(path.join(folder, "env"), "utf-8"),
    folder,
    order: async () => await readFile(path.join(folder, "order"), "utf-8"),
  };
};
