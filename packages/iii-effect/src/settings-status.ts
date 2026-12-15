// A snapshot of this process only. Never retain arguments, results, error messages or settings.
import { Context, Effect, Schema } from "effect";
import { constUndefined } from "effect/Function";

import { defineFunction } from "./contract.ts";
import { settingsStatusId } from "./ids.ts";

const LastCall = Schema.Struct({
  at: Schema.Int,
  id: Schema.String,
  succeeded: Schema.Boolean,
});

export interface OperatorSetting {
  readonly env: string;
  readonly title: string;
  readonly description: string;
}

const HostChoice = Schema.Struct({
  title: Schema.String,
  description: Schema.String,
  set: Schema.Boolean,
});

export const SettingsStatus = Schema.Struct({
  entry: Schema.String,
  operator: Schema.Array(HostChoice),
  overrides: Schema.NullOr(Schema.Array(Schema.Array(Schema.String))),
  lastCall: Schema.NullOr(LastCall),
  readAt: Schema.NullOr(Schema.Int),
  problem: Schema.NullOr(Schema.Literals(["unavailable", "rejected"])),
});

export class Activity extends Context.Reference<
  ((id: string, succeeded: boolean) => void) | undefined
>("iii-effect/Activity", { defaultValue: constUndefined }) {}

export const settingsStatus = (worker: string) =>
  defineFunction({
    description:
      "When this worker last read its settings and finished a public call.",
    guard: {
      unguarded:
        "Reports times and outcomes only, even while the rules are unavailable.",
    },
    id: settingsStatusId(worker),
    input: Schema.Struct({}),
    internal: true,
    output: SettingsStatus,
    readOnly: true,
  });

export const trackSettings = (
  entry: string,
  choices: readonly OperatorSetting[] = []
) => {
  // Read only names declared in source. No caller can ask about another variable.
  const operator = choices.map(({ env, title, description }) => ({
    description,
    title,
    set: Boolean(process.env[env]?.trim()),
  }));
  let lastCall: typeof LastCall.Type | null = null;
  let readAt: number | null = null;
  let problem: typeof SettingsStatus.Type.problem = null;
  return {
    finished: (id: string, succeeded: boolean) => {
      lastCall = { at: Date.now(), id, succeeded };
    },
    read: Effect.sync(() => {
      readAt = Date.now();
      problem = null;
    }),
    failed: (unavailable: boolean) => {
      problem = unavailable ? "unavailable" : "rejected";
    },
    snapshot: Effect.sync(() => ({
      entry,
      lastCall,
      operator,
      problem,
      readAt,
    })),
  };
};
