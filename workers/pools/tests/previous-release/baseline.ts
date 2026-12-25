// The one place that names the previous release, with what differs from it on purpose.
// The rule and how to raise it: docs/previous-release.md.
import { Schema } from "effect";

import file from "../../previous-release.json" with { type: "json" };

const why = Schema.String.check(Schema.isMinLength(20));
export const baseline = Schema.decodeUnknownSync(
  Schema.Struct({
    commit: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u)),
    /** A line of the database schema only one release has, and why the previous one copes. */
    schemaChanges: Schema.Array(Schema.Struct({ line: Schema.String, why })),
    /** A field or value this release reads but never writes, until the next release does. */
    readNotWritten: Schema.Array(
      Schema.Struct({
        document: Schema.String,
        /** Such as `active.*.newField`; `*` is every entry of a list. */
        path: Schema.String,
        /** Only this value of the field is new. */
        value: Schema.optionalKey(
          Schema.Union([
            Schema.String,
            Schema.Finite,
            Schema.Boolean,
            Schema.Null,
          ])
        ),
        why,
      })
    ),
    /** Stored columns no scenario fills, and why. */
    columnsNotCovered: Schema.Array(
      Schema.Struct({ columns: Schema.Array(Schema.String), why })
    ),
  }),
  { onExcessProperty: "error" }
)(file);
