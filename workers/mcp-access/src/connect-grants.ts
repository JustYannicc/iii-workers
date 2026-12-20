// Switch to connect/contracts when Connect exports its MCP grant list.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

export const Identity = Schema.NullOr(
  Schema.Struct({
    issuer: Schema.String,
    subject: Schema.String,
    account_id: Schema.String,
    zone_ids: Schema.Array(Schema.String),
  })
);

// A sign-in's generation: 32 lowercase hex characters, new on every sign-in.
export const Generation = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{32}$/u)
);

export const Binding = Schema.Struct({
  fingerprint: Schema.String,
  generation: Generation,
  identity: Identity,
});

export const listGrants = defineFunction({
  id: "connect::mcp-grants::list",
  description: "Accounts the person has granted to agents.",
  input: Schema.Struct({}),
  output: Schema.Struct({
    grants: Schema.Array(
      Schema.Struct({
        server: Schema.String,
        service: Schema.String,
        label: Schema.String,
        binding: Binding,
        agents: Schema.Array(Schema.String),
        granted_at: Schema.Finite,
      })
    ),
  }),
});
