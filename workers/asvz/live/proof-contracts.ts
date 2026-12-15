// The proof's own two functions, which live/stand-ins.ts serves and live/prove.ts calls: a person
// allowing exactly one call, and what the stand-ins saw.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { enrol, withdraw } from "../src/contracts.ts";

export const allow = defineFunction({
  description:
    "A person allows exactly this call of asvz::enrolments::create or ::delete, for the proof.",
  id: "asvz-proof::allow",
  input: Schema.Struct({
    arguments: Schema.Unknown,
    function_id: Schema.Literals([enrol.id, withdraw.id]),
    session: Schema.NonEmptyString,
  }),
  output: Schema.Struct({ receipts: Schema.Int }),
});

export const seen = defineFunction({
  description: "What the stand-ins saw so far, for the proof.",
  id: "asvz-proof::seen",
  input: Schema.Struct({}),
  output: Schema.Struct({
    handed: Schema.Array(
      Schema.Struct({
        approved: Schema.Boolean,
        method: Schema.String,
        path: Schema.String,
      })
    ),
    receipts: Schema.Int,
    guest_reads: Schema.Array(Schema.String),
  }),
  readOnly: true,
});
