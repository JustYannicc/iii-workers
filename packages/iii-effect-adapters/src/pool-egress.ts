// A restricted Unix socket in front of the Tailscale worker's SOCKS gate.
// Only a domain CONNECT crosses this boundary. The route resolves the name.
import { chmodSync } from "node:fs";
import { createServer, isIP, Socket } from "node:net";
import path from "node:path";

import { Effect, Exit, Schema } from "effect";
import type { IIIWorker } from "iii-effect";

import { denied, EgressUnavailable, isAway, routeProof } from "./pool-route.ts";
import type { RouteAway, RouteProof } from "./pool-route.ts";
import { refusing } from "./pool-runtime.ts";

export { EgressUnavailable } from "./pool-route.ts";
export type { RouteAway } from "./pool-route.ts";

export interface EgressOptions<R = never> {
  readonly socket: string;
  readonly route: string;
  readonly port: number;
  readonly hosts: readonly string[];
  readonly exits: Readonly<Record<string, readonly string[]>>;
  readonly check: Effect.Effect<void, unknown, R>;
  readonly fresh?: () => boolean;
  /** Told after each finished check what is away, `passed`, `slow` where it
   * passed late, or `undefined` where it failed and nothing outside was named.
   * `checking`: readiness was cut and the worker's answer is still to come. */
  readonly onAway?:
    | ((what: RouteAway | "passed" | "slow" | "checking" | undefined) => void)
    | undefined;
}

// Readiness is cut after five seconds. End the whole check before that.
const checkMs = 4000;
// The writer's status is cut after 1.5 seconds, so a slower check that passes
// still leaves the pool not ready.
const slowNanos = 1_000_000_000n;
const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;
const config = Schema.is(
  Schema.Struct({
    socket: Schema.String,
    route: Schema.String,
    port: Schema.Int,
    hosts: Schema.Array(Schema.String),
    exits: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  })
);
const valid = <R>(o: EgressOptions<R>) =>
  config(o) &&
  path.isAbsolute(o.socket) &&
  !o.socket.includes("\0") &&
  Buffer.byteLength(o.socket) <= 100 &&
  o.route.length > 0 &&
  Number.isInteger(o.port) &&
  o.port > 0 &&
  o.port <= 65_535 &&
  o.hosts.length > 0 &&
  o.hosts.every((host) => host.length <= 253 && domain.test(host)) &&
  Object.keys(o.exits).length > 0 &&
  Object.values(o.exits).every(
    (ips) => ips.length > 0 && ips.every((ip) => isIP(ip) !== 0)
  );

// Every admission asks the worker about its line and reads the proof for it.
const admit = <R>(
  o: EgressOptions<R>,
  proof: RouteProof,
  wait: RouteProof["wait"] = proof.wait
) =>
  Effect.gen(function* readProof() {
    // Its failure, and a wait that is cut, is the lease's and not the route's.
    const lease = o.check.pipe(
      Effect.onExit((exit) =>
        Exit.isSuccess(exit) ? Effect.void : refusing("lease")
      )
    );
    yield* lease;
    const seen = yield* proof.look;
    const line = proof.stands(seen) ? seen : yield* wait(seen);
    return Effect.gen(function* unchanged() {
      if ((yield* proof.look) !== line || !proof.stands(line)) {
        return yield* denied;
      }
      yield* lease;
      // The lease can take seconds to confirm. The proof must outlast that too.
      if (!proof.stands(line)) {
        return yield* denied;
      }
    });
  });

// Read only the next field. Any pipelined TLS bytes stay on the paused socket.
const read = (socket: Socket, size: number) =>
  Effect.callback<Buffer, EgressUnavailable>((resume) => {
    const cleanup = () => {
      socket.off("close", closed);
      socket.off("readable", available);
    };
    const closed = () => {
      cleanup();
      resume(denied);
    };
    const available = () => {
      const bytes: unknown = socket.read(size);
      if (Buffer.isBuffer(bytes)) {
        cleanup();
        resume(Effect.succeed(bytes));
      } else if (socket.destroyed || socket.readableEnded) {
        closed();
      }
    };
    socket.once("close", closed);
    socket.on("readable", available);
    available();
    return Effect.sync(cleanup);
  });

const hello = Buffer.from([5, 1, 0]);
const selected = Buffer.from([5, 0]);
const connectName = Buffer.from([5, 1, 0, 3]);
const request = (client: Socket, hosts: readonly string[]) =>
  Effect.gen(function* readConnect() {
    if (!(yield* read(client, 3)).equals(hello)) {
      return yield* denied;
    }
    client.write(selected);
    const head = yield* read(client, 5);
    const length = head.readUInt8(4);
    if (!(head.subarray(0, 4).equals(connectName) && length > 0)) {
      return yield* denied;
    }
    const rest = yield* read(client, length + 2);
    if (
      rest.readUInt16BE(length) !== 443 ||
      !hosts.includes(rest.toString("latin1", 0, length))
    ) {
      return yield* denied;
    }
    return Buffer.concat([head, rest]);
  });

const bridge = <R>(client: Socket, o: EgressOptions<R>, proof: RouteProof) =>
  Effect.gen(function* relay() {
    const bytes = yield* request(client, o.hosts);
    const unchanged = yield* admit(o, proof);
    if (client.destroyed) {
      return yield* denied;
    }
    const gate = new Socket();
    gate.on("error", () => {
      gate.destroy();
    });
    gate.once("close", () => {
      client.destroy();
    });
    client.once("close", () => {
      gate.destroy();
    });
    gate.connect(o.port, "127.0.0.1");
    gate.write(hello);
    if (!(yield* read(gate, 2)).equals(selected)) {
      return yield* denied;
    }
    yield* unchanged;
    if (client.destroyed || gate.destroyed || o.fresh?.() === false) {
      return yield* denied;
    }
    gate.write(bytes);
    gate.pipe(client);
    client.pipe(gate);
  });

/** Use a fresh private directory. An existing socket is never taken over. */
export const serveEgress = <R>(o: EgressOptions<R>) =>
  Effect.gen(function* serveBridge() {
    if (!valid(o)) {
      return yield* denied;
    }
    const context = yield* Effect.context<IIIWorker | R>();
    const run = Effect.runForkWith(context);
    const proof = yield* routeProof(o);
    const clients = new Set<Socket>();
    const server = createServer((client) => {
      clients.add(client);
      client.on("error", () => {
        client.destroy();
      });
      client.once("close", () => {
        clients.delete(client);
      });
      run(
        bridge(client, o, proof).pipe(
          Effect.timeout(15_000),
          Effect.catchCause(() =>
            Effect.sync(() => {
              client.destroy();
            })
          )
        )
      );
    });
    server.maxConnections = 256;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        server.close();
        for (const client of clients) {
          client.destroy();
        }
      })
    );
    yield* Effect.callback<undefined, EgressUnavailable>((resume) => {
      server.on("error", () => {
        server.close();
        resume(denied);
      });
      server.listen(o.socket, () => {
        resume(
          Effect.try({
            try: () => {
              chmodSync(o.socket, 0o600);
            },
            catch: () => new EgressUnavailable(),
          }).pipe(Effect.as(undefined))
        );
      });
    });
    const scope = yield* Effect.scope;
    let checks = 0;
    let settled = 0;
    let newestCut = 0;
    let listening = false;
    const ready = Effect.suspend(() => {
      checks += 1;
      const order = checks;
      // Checks overlap. An older one never replaces what a newer one found.
      const settle = (
        what: RouteAway | "passed" | "slow" | undefined,
        from = order
      ) => {
        if (from > settled) {
          settled = from;
          o.onAway?.(what);
        }
      };
      let waiting = false;
      let waited = false;
      let slow = false;
      const wait: RouteProof["wait"] = (seen) =>
        Effect.gen(function* awaitProof() {
          waiting = true;
          const line = yield* proof.wait(seen);
          waiting = false;
          waited = true;
          slow = line.took !== undefined && line.took >= slowNanos;
          return line;
        });
      return Effect.gen(function* probe() {
        if (!server.listening) {
          return yield* denied;
        }
        const unchanged = yield* admit(o, proof, wait);
        // Nothing has passed since the first look unless it had to wait.
        if (waited) {
          yield* unchanged;
        }
        settle(slow ? "slow" : "passed");
        return server.listening;
      }).pipe(
        Effect.tapError((failure) =>
          Effect.sync(() => {
            settle(isAway(failure) ? failure : undefined);
          })
        ),
        // Readiness ends here. The answer it waited for is still reported once.
        Effect.timeoutOrElse({
          duration: checkMs,
          orElse: () =>
            Effect.gen(function* cut() {
              if (!waiting) {
                settle(slow ? "address_check" : undefined);
                return yield* denied;
              }
              newestCut = Math.max(newestCut, order);
              if (!listening) {
                listening = true;
                yield* proof.landed.pipe(
                  Effect.flatMap((what) =>
                    Effect.sync(() => {
                      listening = false;
                      settle(what, newestCut);
                    })
                  ),
                  Effect.forkIn(scope, { startImmediately: true })
                );
              }
              if (order > settled) {
                o.onAway?.("checking");
              }
              return yield* denied;
            }),
        })
      );
    }).pipe(
      Effect.orElseSucceed(() => false),
      Effect.provide(context)
    );
    return { ready };
  });
