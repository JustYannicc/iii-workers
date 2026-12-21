import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import pathsNode from "node:path";

import { Effect, Scope, Exit } from "effect";
import { onTestFinished } from "vitest";

import { socketDoor } from "../src/team/managed.ts";
import type { AcceptPeer } from "../src/team/managed.ts";
import type { DoorOptions } from "../src/team/transport.ts";
// A door whose every dependency records that it was reached. No test here
// gets as far as admission: the socket and its routes are the subject.
export const recorder = () => {
  const reached: string[] = [];
  const options: DoorOptions = {
    authorize: async () => {
      reached.push("authorize");
      return await Promise.reject(new Error("not in this test"));
    },
    access: async () => {
      reached.push("access");
      await Promise.reject(new Error("unexpected access route"));
    },
    console: async () => {
      reached.push("console");
      await Promise.reject(new Error("unexpected console route"));
    },
    health: async (probe) => {
      reached.push(probe);
      return await Promise.resolve(true);
    },
    totalMs: 60_000,
  };
  return { reached, options };
};

export const directory = () => {
  const dir = mkdtempSync(pathsNode.join(tmpdir(), "pools-socket-"));
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
};

export const open = async (
  path: string,
  accept: AcceptPeer,
  options: DoorOptions
) => {
  const scope = Scope.makeUnsafe();
  const exit = await Effect.runPromiseExit(
    socketDoor(path, accept)
      .open(options)
      .pipe(Effect.provideService(Scope.Scope, scope))
  );
  const close = async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  };
  onTestFinished(close);
  return { exit, close };
};

export const get = async (path: string, url: string) => {
  const { promise, resolve } = Promise.withResolvers<
    { status: number; body: string } | "closed"
  >();
  const req = request({ socketPath: path, path: url, method: "GET" }, (res) => {
    const chunks: Buffer[] = [];
    res.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    res.on("end", () => {
      resolve({
        status: res.statusCode ?? 0,
        body: Buffer.concat(chunks).toString(),
      });
    });
  });
  req.on("error", () => {
    resolve("closed");
  });
  req.end();
  return await promise;
};

export const accepting: AcceptPeer = async () => await Promise.resolve(true);
