import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const ScopeSchema = Schema.Struct({
  repo: Schema.String.check(
    Schema.isPattern(
      /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/u
    )
  ).annotate({
    title: "GitHub repository",
    description: "Search this owner/repository for pull requests.",
  }),
  author: Schema.String.check(
    Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/u)
  ).annotate({
    title: "Agent login",
    description:
      "Include only pull requests opened by this dedicated agent login.",
  }),
});
export type Scope = typeof ScopeSchema.Type;

export const settings = defineSettings({
  description: "Choose the time limit and GitHub sources for agent activity.",
  schema: Schema.Struct({
    maximumHours: Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: 168 })
    )
      .annotate({
        title: "Maximum interval (hours)",
        description: "Reject longer requests, up to a maximum of seven days.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(24))),
    github: Schema.Array(ScopeSchema)
      .check(Schema.isMaxLength(4))
      .annotate({
        title: "GitHub sources",
        description:
          "Search up to four repository and agent pairs, or leave empty to skip GitHub.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  }),
});
