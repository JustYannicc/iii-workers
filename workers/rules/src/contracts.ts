// What the worker offers beside the rules themselves. `rules::decide` is iii-effect's contract
// (`decide`), so every guard and this worker agree on it; each rule is `rules::<id>`
// (`src/rules/`). A worker that calls these imports this file.
import { Schema } from "effect";
import { Answer, defineFunction } from "iii-effect";

import { RuleAnswerKind, RuleMode } from "./rule.ts";
import { heldAccountWrites, neverRun } from "./rules/index.ts";

export { decide } from "iii-effect";

/** Each rule as a function, `rules::<id>`: what rules::decide asks. */
export const neverRunRule = neverRun.contract;
export const heldAccountWritesRule = heldAccountWrites.contract;

export const list = defineFunction({
  description:
    "Lists the rules as a person reads them: each rule's sentence, its examples, which functions it looks at and whether it is on, with what happens when no rule answers and what runs while the rules are not running.",
  guard: { unguarded: "It only reads the rules' own settings." },
  id: "rules::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    mode: RuleMode,
    rules: Schema.Array(
      Schema.Struct({
        examples: Schema.Array(
          Schema.Struct({
            answer: RuleAnswerKind,
            says: Schema.String,
          })
        ),
        function: Schema.String,
        functions: Schema.Array(Schema.String),
        id: Schema.String,
        mode: RuleMode,
        sentence: Schema.String,
      })
    ),
    runWhenRulesAway: Schema.Array(Schema.String),
    whenNoRuleApplies: Schema.Struct({
      agent: Answer,
      automation: Answer,
      program: Answer,
      schedule: Answer,
      unidentified: Answer,
      unknown: Answer,
      web: Answer,
      worker: Answer,
    }),
  }),
});
