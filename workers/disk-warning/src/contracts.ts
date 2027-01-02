import { Schema } from "effect";
import { CallFailed, defineFunction } from "iii-effect/contract";

export const Level = Schema.Literals(["clear", "warning", "urgent"]);
export const Report = Schema.Struct({
  checkedAt: Schema.Int,
  free: Schema.NullOr(Schema.Int),
  level: Level,
  deliveryFailed: Schema.Boolean,
});

export const status = defineFunction({
  title: "Check free disk space",
  id: "disk-warning::status",
  readOnly: true,
  description:
    "Read the last disk check, free bytes (null if unreadable), pressure level and delivery failure flag. Null before the first check.",
  input: Schema.Struct({}),
  output: Schema.NullOr(Report),
  error: CallFailed,
});
