// A stand-in for the Tailscale worker and its SOCKS gate, on `TestClock`. Only sockets are real.
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import path from "node:path";

import { Deferred, Effect, Fiber, Layer, Predicate } from "effect";
import { TestClock } from "effect/testing";
import { implement, serve } from "iii-effect";

import { egressStatus, egressVerify } from "../../src/egress-contracts.ts";
import { serveEgress } from "../../src/pool-egress.ts";
import type { RouteAway } from "../../src/pool-egress.ts";
import { testWorker } from "./test-worker.ts";

export const route = "office";
const host = "service.example";
const exits = { first: ["192.0.2.1"], second: ["192.0.2.3"] };

export type Status = typeof egressStatus.output.Type;
export type Address = typeof egressVerify.output.Type;

export const seen: Address = {
  route,
  ok: true,
  expected_by: "list",
  exit_node: "first",
  address_seen: "192.0.2.1",
  direct_address: "192.0.2.9",
};

/** Lets everything that is due finish. No call here takes real time. */
const settle = Effect.yieldNow.pipe(Effect.repeat({ times: 40 }));

/** Moves the clock on by whole seconds, and lets each one finish. */
export const pass = (seconds: number) =>
  TestClock.adjust("1 second").pipe(
    Effect.andThen(settle),
    Effect.repeat({ times: seconds - 1 }),
    Effect.asVoid
  );

/** What `check` answers while the clock moves on by so many seconds. */
export const during = <A>(seconds: number, check: Effect.Effect<A>) =>
  Effect.gen(function* waitFor() {
    const answer = yield* Effect.forkChild(check, { startImmediately: true });
    yield* pass(seconds);
    return yield* Fiber.join(answer);
  });

const knock = async (socket: string) => {
  const client = createConnection(socket);
  const parts: Buffer[] = [];
  client.on("data", (data: Buffer) => {
    parts.push(data);
  });
  const closed = once(client, "close");
  client.write(
    Buffer.concat([
      Buffer.from([5, 1, 0, 5, 1, 0, 3, host.length]),
      Buffer.from(host),
      Buffer.from([1, 187]),
    ])
  );
  await closed;
  return Buffer.concat(parts).toString("latin1").endsWith("ok");
};

export interface Office {
  readonly answer: {
    status: Effect.Effect<Status, string>;
    verify: Effect.Effect<Address, string>;
    lease: Effect.Effect<void, string>;
  };
  /** The route is up in this state, through its first exit. */
  readonly up: Status & { readonly since: number };
  /** The line has been down and is up again, so it needs a new proof. */
  readonly restart: () => void;
  readonly count: { status: number; verify: number; through: number };
  readonly ready: Effect.Effect<boolean>;
  /** Whether a new connection reached the other side of the gate. */
  readonly connect: Effect.Effect<boolean>;
  readonly told: (RouteAway | "passed" | "slow" | "checking" | undefined)[];
}

export const withOffice = async (
  body: (office: Office) => Effect.Effect<void>,
  first: { readonly verify?: Office["answer"]["verify"] } = {}
) => {
  const directory = mkdtempSync("/tmp/office-");
  const count = { status: 0, verify: 0, through: 0 };
  const gate = createServer((conn) => {
    conn.on("error", () => {
      conn.destroy();
    });
    conn.once("data", () => {
      conn.write(Buffer.from([5, 0]));
      conn.once("data", () => {
        count.through += 1;
        conn.end("ok");
      });
    });
  });
  try {
    gate.listen(0, "127.0.0.1");
    await once(gate, "listening");
    const address = gate.address();
    if (address === null || Predicate.isString(address)) {
      throw new Error("the gate has no port");
    }
    const { port } = address;
    const up = {
      route,
      up: true,
      daemon: true,
      locked: true,
      proxy: `socks5h://127.0.0.1:${port}`,
      listening: { socks: true, http: null },
      since: 1,
      exit_node: { name: "first", online: true, in_use: true },
    };
    const answer: Office["answer"] = {
      status: Effect.succeed(up),
      verify: first.verify ?? Effect.succeed(seen),
      lease: Effect.void,
    };
    // A stand-in that still works on an answer would hold up the end of the test.
    const over = Deferred.makeUnsafe<never, string>();
    const give = <A>(what: Effect.Effect<A, string>) =>
      Effect.orDie(Effect.raceFirst(what, Deferred.await(over)));
    const stock = serve(
      implement(egressStatus, () =>
        Effect.suspend(() => {
          count.status += 1;
          return give(answer.status);
        })
      ),
      implement(egressVerify, () =>
        Effect.suspend(() => {
          count.verify += 1;
          return give(answer.verify);
        })
      )
    ).pipe(Layer.provideMerge(testWorker()));
    const socket = path.join(directory, "gate");
    const told: Office["told"] = [];
    await Effect.runPromise(
      Effect.gen(function* openOffice() {
        const { ready } = yield* serveEgress({
          socket,
          route,
          port,
          hosts: [host],
          exits,
          check: Effect.suspend(() => answer.lease),
          onAway: (what) => {
            told.push(what);
          },
        });
        const connect = Effect.promise(async () => await knock(socket));
        let since = 1;
        const restart = () => {
          since += 1;
          answer.status = Effect.succeed({ ...up, since });
        };
        yield* body({
          answer,
          up,
          restart,
          count,
          ready,
          connect,
          told,
        }).pipe(
          Effect.ensuring(Effect.andThen(Deferred.fail(over, "over"), settle))
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(stock.pipe(Layer.provideMerge(TestClock.layer())))
      )
    );
  } finally {
    gate.close();
    rmSync(directory, { recursive: true, force: true });
  }
};
