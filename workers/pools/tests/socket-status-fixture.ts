import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Exit, Layer, Scope } from "effect";
import { socketDoor, statusHolder } from "gateway/managed";
import type { AcceptPeer, ManagedDoor } from "gateway/managed";
import { onTestFinished } from "vitest";

import { socketStatus } from "../src/socket-status.ts";
import { startPools } from "../src/start.ts";
import { linuxPeer } from "./linux-peer.ts";

export const request =
  "GET /internal/managed/status HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";

export const reply = (status: string) => {
  const body = `{"runSequence":12,"launchOrdinal":1,"generation":4,"status":${status}}`;
  return `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
};

export const ready = reply('{"protocol":1,"ready":true}');

export const exchange = (file: string, raw = request) => {
  const client = connect(file);
  const chunks: Buffer[] = [];
  const result = Promise.withResolvers<string>();
  client.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
  });
  client.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "ECONNRESET" && error.code !== "EPIPE") {
      result.reject(error);
    }
  });
  client.once("close", () => {
    result.resolve(Buffer.concat(chunks).toString());
  });
  client.write(raw);
  return { client, response: result.promise };
};

const accept: AcceptPeer = async () => await Promise.resolve(true);
const unexpected = async () =>
  await Promise.reject(new Error("Unexpected route"));

interface Setup {
  readonly peer?: AcceptPeer;
  readonly launch?: Parameters<typeof socketStatus>[0];
  readonly beforeLease?: boolean;
  readonly withoutHook?: boolean;
}

const selected = (file: string, launch: string, peer: AcceptPeer) => {
  writeFileSync(
    launch,
    JSON.stringify({
      version: 1,
      runSequence: 12,
      launchOrdinal: 1,
      previous: { owner: randomUUID(), generation: 3 },
    }),
    { mode: 0o400 }
  );
  const doors: ManagedDoor[] = [];
  startPools(
    {
      POOLS_SOCKET: file,
      POOLS_PEER_UID: "20",
      POOLS_PEER_GID: "30",
      POOL_SUPERVISION_FILE: launch,
    },
    10,
    {
      require: () => {
        /* Synthetic credentials on a real Unix stream. */
      },
      verify: async (socket, options) => {
        assert.equal(options.expectUid, 20);
        assert.equal(options.expectGid, 30);
        assert.equal(socket.isPaused(), true);
        assert.equal(socket.bytesRead, 0);
        return await peer(socket);
      },
    },
    (door) => {
      doors.push(door);
      return Layer.empty;
    },
    linuxPeer(10, 30)
  );
  const [door] = doors;
  assert.ok(door);
  return door;
};

export const listen = async (setup: Setup = {}) => {
  const dir = mkdtempSync(path.join(tmpdir(), "pool-"));
  const file = path.join(dir, "s");
  const scope = Scope.makeUnsafe();
  onTestFinished(async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
    rmSync(dir, { recursive: true, force: true });
  });
  const peer = setup.peer ?? accept;
  const door =
    setup.withoutHook === true || "launch" in setup
      ? socketDoor(
          file,
          peer,
          undefined,
          setup.withoutHook === true ? undefined : socketStatus(setup.launch)
        )
      : selected(file, path.join(dir, "launch"), peer);
  const status = statusHolder();
  const health: string[] = [];
  // Wait for bind. The returned effect waits for listener failure until shutdown.
  await Effect.runPromise(
    door
      .open(
        {
          access: unexpected,
          console: unexpected,
          authorize: unexpected,
          totalMs: 60_000,
          health: async (probe) => {
            health.push(probe);
            return await Promise.resolve(true);
          },
        },
        setup.beforeLease === true ? undefined : { generation: 4, status }
      )
      .pipe(Effect.asVoid, Effect.provideService(Scope.Scope, scope))
  );
  return {
    file,
    health,
    status,
    read: async (raw?: string) => await exchange(file, raw).response,
  };
};
