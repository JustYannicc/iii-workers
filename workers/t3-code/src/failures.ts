/* oxlint-disable max-classes-per-file -- the ways a call can be refused read best side by side. */
// What the worker itself refuses, whatever T3 says.
import { Schema } from "effect";

/** No project of T3's has this id, name or folder, or two have this name. */
export class NoSuchProject extends Schema.TaggedError<NoSuchProject>()(
  "NoSuchProject",
  { found: Schema.Int, project: Schema.String }
) {
  override get message() {
    return this.found === 0
      ? `T3 Code has no project ${JSON.stringify(this.project)}`
      : `T3 Code has ${this.found} projects named ${JSON.stringify(this.project)}: give the id`;
  }
}

/** Neither the call, the project nor the settings name an agent and a model. */
export class NoModelChosen extends Schema.TaggedError<NoModelChosen>()(
  "NoModelChosen",
  { project: Schema.String }
) {
  override get message() {
    return `No agent and model are chosen for ${this.project}: give both, or set the defaults in t3-code's settings`;
  }
}

/** Somebody other than iii's harness called a function that speaks for the person. */
export class NotFromHarness extends Schema.TaggedError<NotFromHarness>()(
  "NotFromHarness",
  {}
) {}

/** iii's agents have as many threads as they may. A person and iii's schedules are not counted. */
export class TooManyThreads extends Schema.TaggedError<TooManyThreads>()(
  "TooManyThreads",
  { limit: Schema.Int, of: Schema.Literals(["running", "today"]) }
) {
  override get message() {
    return this.of === "running"
      ? `iii's agents already have ${this.limit} threads at work in T3 Code. Wait until one is done.`
      : `iii's agents have started ${this.limit} threads in T3 Code in the last 24 hours, as many as they may.`;
  }
}
