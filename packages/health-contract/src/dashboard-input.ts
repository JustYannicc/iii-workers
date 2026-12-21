import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";

// Only the invocation identifies the caller. Keep iii's payload field out
// of the decoded parameters and the list of names in validation errors.
const callerField = "_caller_worker_id";
export const dashboardInputKeys = (fields: readonly string[]) =>
  Schema.Literals([...fields, callerField]).annotate({
    expected: "a dashboard parameter",
  });

const validMetadata = Schema.is(
  Schema.Struct({ [callerField]: Schema.optionalKey(Schema.String) })
);

export const dashboardInputChecks = (fields: readonly string[]) =>
  [
    Schema.isPropertyNames(dashboardInputKeys(fields)),
    Schema.makeFilter(validMetadata, { message: "Invalid dashboard metadata" }),
  ] as const;

export const EmptyDashboardInput = Schema.Record(Schema.String, Schema.Unknown)
  .check(...dashboardInputChecks([]))
  .pipe(
    Schema.decodeTo(Schema.Record(Schema.String, Schema.Never), {
      decode: SchemaGetter.transform(() => ({})),
      encode: SchemaGetter.passthrough(),
    })
  );
