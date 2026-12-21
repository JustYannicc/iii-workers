import assert from "node:assert/strict";

import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted } from "effect";
import type { Context } from "effect";
import type { SqlClient } from "effect/sql";
import type { Route } from "pool-routing";

import type { Principal, Request } from "../src/routing/router.ts";
import { account } from "./team-grant-fixture.ts";

const url = new URL(process.env.ROUTING_PG_URL ?? "");
assert.equal(url.hostname, "127.0.0.1", "loopback PostgreSQL only");
export const connect = (
  name: string,
  as?: {
    readonly user?: string;
    readonly database: string;
    readonly schema: string;
  }
) => {
  const address = new URL(url.href);
  if (as) {
    address.pathname = `/${as.database}`;
  }
  return PgClient.layer({
    url: Redacted.make(address.href),
    applicationName: name,
    maxConnections: 2,
    ...(as && {
      startupParameters: {
        search_path: as.schema,
        ...(as.user !== undefined && { role: as.user }),
      },
    }),
  });
};
export type On = <A, E>(
  effect: Effect.Effect<A, E, SqlClient.SqlClient>
) => Effect.Effect<A, E>;
export const on =
  (context: Context.Context<SqlClient.SqlClient>): On =>
  (effect) =>
    Effect.provideContext(effect, context);

const reading = Date.now();
export const route: Route = {
  provider: "lab",
  model: "version",
  account,
  aliases: [],
  restriction: null,
  connected: true,
  healthy: true,
  observedAt: reading,
  maxStreams: 8,
  billing: "quota",
  windows: [
    {
      bucket: "bucket",
      unit: "requests",
      kind: "quota",
      shared: false,
      observedAt: reading,
      resetAt: reading + 590_000,
      periodMs: 600_000,
      limit: 1000,
      remaining: 1000,
    },
  ],
};
export const who: Principal = {
  caller: "caller",
  credential: "credential",
  team: "team",
  admin: false,
  maxConcurrent: 64,
  expiresAt: reading + 600_000,
  entitlements: [],
};
export const request: Request = {
  principal: who,
  verify: Effect.succeed(who),
  provider: "lab",
  model: "version",
  estimate: { requests: 1 },
};
export const open = () => Effect.void;
