/* oxlint-disable max-classes-per-file -- Effect's tagged errors are one-line classes; one file reads better than three. */
// The failures a call or the worker can end in, as schemas. Apart from errors.ts, which reads this host's
// paths, so contract-entry.ts can hand them to a browser page.
import * as Schema from "effect/Schema";

/**
 * A call failed for a reason outside the callee's declared failures. `code` says why: iii's own
 * (`TIMEOUT`, `function_not_found`, `FORBIDDEN`, `invocation_failed` for a crash) or this
 * package's (`invalid_input`, `interrupted`, `undecodable_failure`, `invalid_output` for an answer this caller
 * cannot read, `answer_unwritten` for one the function could not write once it had run). `origin`
 * names the function the failure came from when it is not the one called: a failure that came
 * through several hops, passed on by a callee that does not declare it. A schema, so a contract
 * can declare it and pass it on to its own callers.
 */
export class CallFailed extends Schema.TaggedError<CallFailed>()("CallFailed", {
  code: Schema.String,
  functionId: Schema.String,
  message: Schema.String,
  origin: Schema.optional(Schema.String),
}) {}

/** The engine refused an observer, or it ended before it became active. */
export class ObserveFailed extends Schema.TaggedError<ObserveFailed>()(
  "ObserveFailed",
  { code: Schema.String, message: Schema.String }
) {}

/** The engine refused the worker (another one holds its name): `runMain` exits 1 with it. */
export class WorkerStopped extends Schema.TaggedError<WorkerStopped>()(
  "WorkerStopped",
  { code: Schema.String, message: Schema.String }
) {}
