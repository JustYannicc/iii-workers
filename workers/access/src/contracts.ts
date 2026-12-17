import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

export const status = defineFunction({
  id: "access::status",
  description:
    "Check whether the private access worker can reach its active directory.",
  readOnly: true,
  input: Schema.Struct({}),
  output: Schema.Struct({ ready: Schema.Boolean }),
});
