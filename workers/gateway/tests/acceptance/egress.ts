import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createServer, createConnection } from "node:net";
import path from "node:path";

import { PgClient } from "@effect/sql-pg";
import { Effect, Layer, Redacted, Schedule } from "effect";
import { isString } from "effect/Predicate";
import { call, layer } from "iii-effect";
import { egressStatus } from "iii-effect-adapters/egress-contracts";
import {
  acquire,
  check,
  createLeaseTable,
  release,
} from "iii-effect-adapters/generation";
import { serveEgress } from "iii-effect-adapters/pool-egress";

import { poll } from "../../../../scripts/engine-process.ts";
import { verifiedWorker } from "./binary.ts";
import { exits } from "./exits.ts";
import { postgres } from "./postgres.ts";
import { marker, registerScans } from "./privacy.ts";
import { runAcceptance, writeReceipt } from "./receipt.ts";
import { scratch } from "./scratch.ts";
import { checkWatchdog } from "./watchdog-check.ts";

const host = "models.invalid";
const backupArgument = /(?:^|[ \t])--exit-node=192\.0\.2\.2(?=[ \t]|$)/mu;
const connect = async (file: string, name: string, port: number) => {
  const client = createConnection(file);
  const signal = AbortSignal.timeout(5000);
  const close = () => {
    client.destroy();
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    await once(client, "connect", { signal });
    const end = Buffer.alloc(2);
    end.writeUInt16BE(port);
    client.write(
      Buffer.concat([
        Buffer.from([5, 1, 0, 5, 1, 0, 3, name.length]),
        Buffer.from(name),
        end,
      ])
    );
    const chunks: Buffer[] = [];
    for await (const chunk of client) {
      assert.ok(Buffer.isBuffer(chunk));
      chunks.push(chunk);
    }
    signal.throwIfAborted();
    const bytes = Buffer.concat(chunks);
    assert.ok(bytes.subarray(0, 2).equals(Buffer.from([5, 0])));
    if (bytes.length === 2) {
      return;
    }
    assert.ok(bytes.subarray(2, 6).equals(Buffer.from([5, 0, 0, 1])));
    return bytes.subarray(12).toString();
  } finally {
    signal.removeEventListener("abort", close);
    client.destroy();
  }
};

const acceptance = async (
  worker: ReturnType<typeof verifiedWorker>,
  scope: AsyncDisposableStack,
  dir: string
) => {
  const engine = await scratch(scope, { listen: "" });
  const pg = await postgres(scope, engine);
  const canary = marker();
  const canaries = { canary, password: pg.password };
  // A launch failure can leave output before exits returns its worker.
  let workerOutput = () => {
    const file = path.join(engine.cwd, "tailscale.log");
    return existsSync(file) ? readFileSync(file, "utf-8") : "";
  };
  registerScans(
    scope,
    {
      logs: () => engine.read("logs").join("\n"),
      spans: () => engine.read("spans").join("\n"),
      postgres: pg.output,
      worker: () => workerOutput(),
    },
    canaries
  );
  let visits = 0;
  const provider = createServer((client) => {
    visits += 1;
    client.end(canary);
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  scope.defer(() => {
    provider.close();
  });
  const address = provider.address();
  assert.ok(address !== null && !isString(address));
  // The scratch directory is deleted on disposal. Keep only the receipt beside it.
  const evidence = `${engine.cwd}.egress.json`;
  const rig = await exits(
    scope,
    dir,
    engine,
    worker,
    { [host]: address.port },
    (receipt) => {
      writeReceipt(evidence, receipt);
      process.stdout.write(`Egress receipt: ${evidence}\n`);
      return evidence;
    },
    "delayed"
  );
  workerOutput = rig.worker.output;
  const { socket, route } = rig.options;
  const request = (name = host, port = 443) =>
    Effect.promise(async () => await connect(socket, name, port));
  const wait = (exit: string, up: boolean) =>
    call(egressStatus, { route }).pipe(
      Effect.retry({
        while: (error) => error.message.includes("starting: route"),
        schedule: Schedule.spaced(200),
      }),
      Effect.repeat({
        schedule: Schedule.spaced(200),
        until: (value) => value.exit_node?.name === exit && value.up === up,
      }),
      Effect.timeout(15_000)
    );
  const exercise = Effect.gen(function* exercise() {
    const pool = randomUUID();
    const owner = randomUUID();
    yield* createLeaseTable;
    const token = yield* acquire(pool, owner, 180_000);
    const gate = yield* serveEgress({
      ...rig.options,
      check: check(token),
    });
    yield* wait("primary", true);
    assert.equal(yield* gate.ready, true);
    assert.ok((yield* request()) === canary);
    assert.ok((yield* request("other.invalid")) === undefined);
    assert.ok((yield* request(host, 80)) === undefined);
    assert.equal(rig.sets(), "", "no exit change before a failure");
    rig.observed(rig.addresses.backup);
    // The line stays up, so only the next fetch of the page can tell.
    yield* gate.ready.pipe(
      Effect.repeat({
        schedule: Schedule.spaced(200),
        until: (open) => !open,
      }),
      Effect.timeout(10_000)
    );
    assert.ok((yield* request()) === undefined);
    rig.peers(false, true, "primary");
    yield* wait("backup", false);
    // The worker itself must ask for the backup before the test plays it.
    const switched = yield* Effect.promise(
      async () =>
        await poll(
          () => (backupArgument.test(rig.sets()) ? true : undefined),
          50,
          Date.now() + 5000
        )
    );
    assert.equal(switched, true, "the worker never set the backup exit");
    rig.peers(false, true, "backup");
    yield* wait("backup", true);
    assert.equal(yield* gate.ready, true);
    assert.ok((yield* request()) === canary);
    rig.peers(false, false, "backup");
    yield* wait("backup", false);
    assert.equal(yield* gate.ready, false);
    assert.ok((yield* request()) === undefined);
    rig.peers(false, true, "backup");
    yield* wait("backup", true);
    assert.equal(yield* gate.ready, true);
    // The same gate relays again, so the refusal below is the lease's alone.
    assert.ok((yield* request()) === canary);
    yield* release(token);
    // The same owner, so only the generation differs.
    const next = yield* acquire(pool, owner, 180_000);
    assert.equal(next.generation, token.generation + 1);
    assert.equal(yield* gate.ready, false);
    assert.ok((yield* request()) === undefined);
    assert.equal(visits, 3);
    assert.equal(rig.unexpected(), 0);
    const nextSocket = `${socket}.new`;
    const replacement = yield* serveEgress({
      ...rig.options,
      socket: nextSocket,
      check: check(next),
    });
    assert.equal(yield* replacement.ready, true);
    const answer = yield* Effect.promise(
      async () => await connect(nextSocket, host, 443)
    );
    assert.ok(answer === canary);
    assert.equal(visits, 4);
  });
  await Effect.runPromise(
    exercise.pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          PgClient.layer({ url: Redacted.make(pg.databaseUrl) }),
          layer({
            name: "egress-proof",
            url: engine.url,
            version: "0.0.1",
            description: "Exercise a local egress route.",
          })
        )
      )
    )
  );
  return rig.cleanup;
};

const input = verifiedWorker(process.env);
await checkWatchdog();
await runAcceptance(async (scope, dir) => await acceptance(input, scope, dir));
process.stdout.write("Egress acceptance passed\n");
