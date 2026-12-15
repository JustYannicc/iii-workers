import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";

const Release = Schema.Struct({
  current: Schema.NonEmptyString,
  latest: Schema.NullOr(Schema.NonEmptyString),
  name: Schema.NonEmptyString,
  reason: Schema.NonEmptyString,
});

export const Report = Schema.Struct({
  checkedAt: Schema.NonEmptyString,
  message: Schema.String,
  packages: Schema.Array(Release),
});
export type UpdateReport = typeof Report.Type;

export const status = defineFunction({
  description:
    "Read the latest package update report. Null means no report is available.",
  error: CallFailed,
  id: "package-updates::status",
  input: Schema.Struct({}),
  output: Schema.NullOr(Report),
  readOnly: true,
});
