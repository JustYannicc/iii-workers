// Synthetic stand-ins for the Tailscale worker's egress functions, which the pools
// worker reads on every readiness probe. They reach no network. (Vault metadata
// comes from the real stock secrets worker, with vault-backend.ts behind it.)
//   III_URL=<scratch engine> STUB_CONFIG=<json file> node stub-workers.ts
// STUB_CONFIG: { route, port, exit, exitAddress, directAddress }
import "iii-effect/private";
import { readFileSync } from "node:fs";

import { Effect, Layer, Schema } from "effect";
import { implement, layer, runMain, serve } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

const config = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      route: Schema.String,
      port: Schema.Int,
      exit: Schema.String,
      exitAddress: Schema.String,
      directAddress: Schema.String,
    })
  )
)(readFileSync(process.env.STUB_CONFIG ?? "", "utf-8"));
const since = Date.now();

const maybe = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));
const egressStatus = defineFunction({
  id: "tailscale::egress::status",
  description: "Synthetic egress route status for the proof harness.",
  input: Schema.Struct({ route: Schema.String }),
  output: Schema.Struct({
    route: maybe(Schema.String),
    since: maybe(Schema.Int),
    exit_node: maybe(
      Schema.Struct({
        name: Schema.String,
        online: Schema.Boolean,
        in_use: Schema.Boolean,
      })
    ),
    listening: Schema.optionalKey(
      Schema.Struct({
        http: Schema.NullOr(Schema.Boolean),
        socks: Schema.Boolean,
      })
    ),
    proxy: maybe(Schema.String),
    locked: Schema.Boolean,
    up: Schema.Boolean,
  }),
  readOnly: true,
});
const egressVerify = defineFunction({
  id: "tailscale::egress::verify",
  description: "Synthetic egress verification for the proof harness.",
  input: Schema.Struct({ route: Schema.String }),
  output: Schema.Struct({
    ok: Schema.Boolean,
    route: maybe(Schema.String),
    direct_address: maybe(Schema.String),
    address_seen: maybe(Schema.String),
    expected_by: Schema.optionalKey(
      Schema.NullOr(Schema.Literals(["list", "tailnet"]))
    ),
    exit_node: maybe(Schema.String),
  }),
  readOnly: true,
});

const worker = layer({
  description: "Proof harness stand-ins for egress status.",
  name: "proof-stubs",
  version: "0.0.0",
});

runMain(
  serve(
    implement(egressStatus, ({ route }) =>
      Effect.succeed({
        route,
        since,
        exit_node: { name: config.exit, online: true, in_use: true },
        listening: { http: null, socks: true },
        proxy: `socks5h://127.0.0.1:${config.port}`,
        locked: true,
        up: route === config.route,
      })
    ),
    implement(egressVerify, ({ route }) =>
      Effect.succeed({
        ok: route === config.route,
        route,
        direct_address: config.directAddress,
        address_seen: config.exitAddress,
        expected_by: "list" as const,
        exit_node: config.exit,
      })
    )
  ).pipe(Layer.provide(worker))
);
