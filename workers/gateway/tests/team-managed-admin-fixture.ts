// A harness for the managed worker's administrator rows: the real control
// routes and pool_admin_audit on an in-memory PostgreSQL with a held lease,
// behind the real socket door, with stand-ins for Access, the router and Proxy
// that count their calls when they run.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { connect } from "node:net";
import pathsNode from "node:path";

import { AccessVerificationError } from "access/client";
import type { Principal } from "access/client";
import { Effect, Layer, Logger, References } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { handoverRoutes } from "managed-contract/routes";

import { refusal } from "../src/routing/types.ts";
import type { Principal as RoutingPrincipal } from "../src/routing/types.ts";
import { controlRoutes } from "../src/team/managed-control.ts";
import type { ControlInputs } from "../src/team/managed-control.ts";
import type { DoorOptions } from "../src/team/transport.ts";
import { postgres } from "./team-postgres.ts";
import { accepting, directory, open } from "./team-socket-fixture.ts";

export const MARKER = "planted-marker-c41e";
export const ADMIN = "A".repeat(43);
export const DEVICE = "D".repeat(43);
export const GONE = "G".repeat(43);
export const KEY_ID = "4b7f3c1e-9d2a-4f6b-8c3d-2e1f0a9b8c7d";

export const principal = (caller: string, admin: boolean): Principal => ({
  caller,
  credential: `credential-of-${caller}`,
  team: "team-a",
  admin,
  expiresAt: Date.now() + 600_000,
  maxConcurrent: 4,
  entitlements: [],
});

export type Verify = (session: string, call: number) => Principal;
export type Access = ControlInputs["access"];
export type Router = ControlInputs["router"];
export type Proxy = ControlInputs["proxy"];

// A subscription slot the deployment signs in, a service slot and an
// inactive one, which row 15 refuses.
export const SLOTS = [
  { account: "slot-a", provider: "codex" },
  { account: "svc", provider: "gemini", service: true },
  { account: "svc-codex", provider: "codex", service: true },
  { account: "old", provider: "codex", inactive: true },
] as const;
export const AUTHORIZE = `https://auth.openai.com/oauth/authorize?${new URLSearchParams(
  {
    redirect_uri: "http://localhost:1455/auth/callback",
    state: "a".repeat(64),
    code_challenge: "c".repeat(43),
  }
).toString()}`;
export const CALLBACK = `http://localhost:1455/auth/callback?${new URLSearchParams(
  { code: "code-1", state: "a".repeat(64) }
).toString()}`;

export const byDefault: Verify = (session) => {
  if (session === ADMIN) {
    return principal("admin-1", true);
  }
  if (session === DEVICE) {
    return principal("member-1", false);
  }
  throw new AccessVerificationError("denied");
};

export const stale: Verify = () => ({
  ...principal("admin-1", true),
  expiresAt: Date.now() - 1,
});

export const ends: Verify = (session, call) => {
  if (call === 1) {
    return byDefault(session, call);
  }
  throw new AccessVerificationError("denied");
};

export const thrown: Verify = () => {
  throw new Error(MARKER);
};

export const unusedExchange: Access["exchange"] = async () =>
  await Promise.reject(new Error("not in this test"));

export interface Harness {
  readonly disconnect?: Parameters<typeof controlRoutes>[0]["disconnect"];
  readonly verify?: Verify;
  readonly keys?: Partial<Pick<Access, "listKeys" | "revokeKey">>;
  readonly router?: Partial<Router>;
  readonly proxy?: Partial<Proxy>;
  readonly serving?: () => boolean;
  // SQL run before the door opens, such as a table that refuses inserts.
  readonly before?: (
    pool: string
  ) => Effect.Effect<void, unknown, SqlClient.SqlClient>;
  // How a task runs, given the runner the managed runtime would use.
  readonly run?: (plain: ControlInputs["run"]) => ControlInputs["run"];
  // Told when verifySession is asked, which then waits for `hold`.
  readonly entered?: () => void;
  readonly hold?: Promise<undefined>;
}

export interface Calls {
  verify: number;
  list: number[];
  revoke: string[];
  changes: unknown[];
  catalog: number;
  signIn: { account: string; binding: string }[];
  complete: { account: string; binding: string; callback: string }[];
  pending: string[];
  inventory: number;
}

export interface Raw {
  readonly status: number;
  readonly body: string;
  readonly text: string;
}

// `halfClose: false` keeps the client's side open until the worker closes,
// as a relay that waits for its answer does.
export const raw = async (
  path: string,
  text: string,
  halfClose = true
): Promise<Raw> => {
  const { promise, resolve, reject } = Promise.withResolvers<Raw>();
  const socket = connect({ path });
  const chunks: Buffer[] = [];
  socket.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
  });
  socket.on("error", reject);
  socket.on("close", () => {
    const all = Buffer.concat(chunks).toString();
    const [head = "", body = ""] = all.split("\r\n\r\n", 2);
    resolve({ status: Number(head.split(" ")[1] ?? 0), body, text: all });
  });
  if (halfClose) {
    socket.end(text);
  } else {
    socket.write(text);
  }
  return await promise;
};

export const rowOf = (number: number) => {
  const row = handoverRoutes[number - 1];
  assert.ok(row);
  return row.path;
};

export const post = async (
  path: string,
  number: number,
  session: string,
  body = "{}",
  halfClose = true
) =>
  await raw(
    path,
    [
      `POST ${rowOf(number)} HTTP/1.1`,
      "Host: pools",
      "Content-Type: application/json",
      `Content-Length: ${Buffer.byteLength(body)}`,
      `Authorization: Bearer ${session}`,
      "",
      body,
    ].join("\r\n"),
    halfClose
  );

export interface AuditRow {
  readonly pool: string;
  readonly actor: string;
  readonly action: string;
  readonly account: string | null;
  readonly outcome: string;
}

// Runs `scenario` against the real control routes on an in-memory
// PostgreSQL with a held lease, and returns the journal and the log lines.
export const harness = async (
  options: Harness,
  scenario: (
    path: string,
    calls: Calls,
    logged: Promise<undefined>
  ) => Promise<void>
) => {
  const calls: Calls = {
    verify: 0,
    list: [],
    revoke: [],
    changes: [],
    catalog: 0,
    signIn: [],
    complete: [],
    pending: [],
    inventory: 0,
  };
  const logs: string[] = [];
  const logged = Promise.withResolvers<undefined>();
  const verify = options.verify ?? byDefault;
  const access: Access = {
    exchange: unusedExchange,
    verifySession: async (session) => {
      options.entered?.();
      await options.hold;
      calls.verify += 1;
      return await Promise.resolve(verify(session, calls.verify));
    },
    listKeys: async (session, offset, signal) => {
      calls.list.push(offset);
      if (options.keys?.listKeys) {
        return await options.keys.listKeys(session, offset, signal);
      }
      return {
        keys: [{ credential: KEY_ID, kind: "static", expiresAt: 9 }],
        next: null,
      };
    },
    revokeKey: async (session, credential, signal) => {
      calls.revoke.push(credential);
      if (options.keys?.revokeKey) {
        return await options.keys.revokeKey(session, credential, signal);
      }
      return { revoked: true } as const;
    },
  };
  const router: Router = {
    // Counted when the effect runs, not when it is built.
    catalog: (who: RoutingPrincipal) =>
      Effect.suspend(() => {
        calls.catalog += 1;
        return (
          options.router?.catalog?.(who) ??
          Effect.succeed({
            revision: 3,
            models: [{ provider: "codex", model: "gpt-x", enabled: true }],
            validUntil: Date.now() + 60_000,
          })
        );
      }),
    setEnabled: (verifyAdmin, change, control) =>
      Effect.suspend(() => {
        calls.changes.push(change);
        return (
          options.router?.setEnabled?.(verifyAdmin, change, control) ??
          verifyAdmin.pipe(
            Effect.mapError(() => refusal("forbidden")),
            Effect.map(() => {
              control?.pending(change.revision + 1);
              control?.committed(change.revision + 1);
              return change.revision + 1;
            })
          )
        );
      }),
  };
  const proxy: Proxy = {
    inventory: async (signal) => {
      calls.inventory += 1;
      if (options.proxy?.inventory) {
        return await options.proxy.inventory(signal);
      }
      return [{ account: "slot-a", provider: "codex", connected: true }];
    },
    signIn: async (account, binding, signal) => {
      calls.signIn.push({ account, binding });
      if (options.proxy?.signIn) {
        return await options.proxy.signIn(account, binding, signal);
      }
      return { url: AUTHORIZE };
    },
    complete: async (account, binding, callback, signal) => {
      calls.complete.push({ account, binding, callback });
      if (options.proxy?.complete) {
        await options.proxy.complete(account, binding, callback, signal);
      }
    },
    signInPending: async (account, signal) => {
      calls.pending.push(account);
      if (options.proxy?.signInPending) {
        return await options.proxy.signInPending(account, signal);
      }
      return false;
    },
  };
  const rows = await Effect.runPromise(
    Effect.gen(function* run() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      const token = yield* acquire(randomUUID(), randomUUID(), 60_000);
      if (options.before) {
        yield* options.before(token.pool);
      }
      const context = yield* Effect.context<SqlClient.SqlClient>();
      const runPromise = Effect.runPromiseWith(context);
      const routes = controlRoutes({
        disconnect:
          options.disconnect ?? (() => Effect.die("unexpected disconnect")),
        access,
        router,
        proxy,
        slots: SLOTS,
        run: (options.run ?? ((plain) => plain))(
          async (task, signal) => await runPromise(task, { signal })
        ),
        token,
        serving: options.serving ?? (() => true),
        loggers: yield* References.CurrentLoggers,
      });
      const door: DoorOptions = {
        authorize: async () =>
          await Promise.reject(new Error("not in this test")),
        access: routes.access,
        console: routes.console,
        health: async () => await Promise.resolve(true),
        totalMs: 60_000,
      };
      const path = pathsNode.join(directory(), "worker.sock");
      yield* Effect.promise(async () => {
        await open(path, accepting, door);
        await scenario(path, calls, logged.promise);
      });
      const exists = yield* sql<{ ok: boolean }>`SELECT
        to_regclass('pool_admin_audit') IS NOT NULL AS ok`;
      if (exists[0]?.ok !== true) {
        return [];
      }
      return yield* sql<AuditRow>`SELECT pool, actor, action, account, outcome
        FROM pool_admin_audit ORDER BY at`;
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          postgres,
          Logger.layer([
            Logger.make(({ message, fiber }) => {
              logs.push(
                JSON.stringify([
                  message,
                  fiber.getRef(References.CurrentLogAnnotations),
                ])
              );
              logged.resolve(undefined);
            }),
          ])
        )
      )
    )
  );
  return {
    calls,
    logs,
    audit: rows.map(({ actor, action, account, outcome }) => ({
      actor,
      action,
      account,
      outcome,
    })),
  };
};

// Runs independent cases side by side; each opens its own connection.
export const each = async <T>(
  items: readonly T[],
  run: (item: T) => Promise<void>
) => {
  await Promise.all(items.map(run));
};
