// A restricted Unix socket in front of the Tailscale worker's SOCKS gate.
// Only a domain CONNECT crosses this boundary. The route resolves the name.
import { chmodSync } from "node:fs";
import { createServer, isIP, Socket } from "node:net";
import path from "node:path";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { egressStatus, egressVerify } from "./egress-contracts.ts";

export interface EgressOptions<R = never> {
  readonly socket: string;
  readonly route: string;
  readonly port: number;
  readonly hosts: readonly string[];
  readonly exits: Readonly<Record<string, readonly string[]>>;
  readonly check: Effect.Effect<void, unknown, R>;
  readonly fresh?: () => boolean;
}

export class EgressUnavailable extends Schema.TaggedError<EgressUnavailable>()(
  "EgressUnavailable",
  {}
) {}
const denied = Effect.fail(new EgressUnavailable());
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

const status = <R>(o: EgressOptions<R>) =>
  Effect.gen(function* inspectGate() {
    const state = yield* call(
      egressStatus,
      { route: o.route },
      { timeout: 3000 }
    );
    const exit = state.exit_node;
    if (
      !(
        state.route === o.route &&
        state.up &&
        state.listening?.socks === true &&
        state.proxy === `socks5h://127.0.0.1:${o.port}` &&
        exit?.in_use === true &&
        exit.online &&
        Object.hasOwn(o.exits, exit.name) &&
        state.since !== null &&
        state.since !== undefined
      )
    ) {
      return yield* denied;
    }
    return { name: exit.name, since: state.since };
  });

const verify = <R>(o: EgressOptions<R>) =>
  Effect.gen(function* prove() {
    yield* o.check;
    const exit = yield* status(o);
    const result = yield* call(
      egressVerify,
      { route: o.route },
      { timeout: 8000 }
    );
    if (
      !(
        result.ok &&
        result.route === o.route &&
        result.exit_node === exit.name &&
        result.expected_by === "list" &&
        result.address_seen !== null &&
        result.address_seen !== undefined &&
        result.direct_address !== null &&
        result.direct_address !== undefined &&
        isIP(result.direct_address) !== 0 &&
        result.direct_address !== result.address_seen &&
        o.exits[exit.name]?.includes(result.address_seen) === true
      )
    ) {
      return yield* denied;
    }
    return Effect.gen(function* unchanged() {
      const current = yield* status(o);
      if (current.name !== exit.name || current.since !== exit.since) {
        return yield* denied;
      }
      yield* o.check;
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

const bridge = <R>(client: Socket, o: EgressOptions<R>) =>
  Effect.gen(function* relay() {
    const bytes = yield* request(client, o.hosts);
    const unchanged = yield* verify(o);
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
        bridge(client, o).pipe(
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
    const ready = Effect.gen(function* probe() {
      if (!server.listening) {
        return false;
      }
      const unchanged = yield* verify(o);
      yield* unchanged;
      return server.listening;
    }).pipe(
      Effect.timeout(15_000),
      Effect.orElseSucceed(() => false),
      Effect.provide(context)
    );
    return { ready };
  });
