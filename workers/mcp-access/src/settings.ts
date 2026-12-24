import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const ReviewedTool = Schema.NonEmptyString.check(
  Schema.isPattern(/^(?!(?:execute|docs|search)$)/u)
);
export const allowedTool = Schema.is(ReviewedTool);

export const settings = defineSettings({
  description:
    "Choose which reviewed reads agents may use on granted accounts.",
  schema: Schema.Struct({
    reviewedReads: Schema.Array(
      Schema.Struct({
        prefix: Schema.NonEmptyString.annotate({
          title: "Server prefix",
          description:
            "Match managed server names starting with this service prefix.",
        }),
        reads: Schema.Array(ReviewedTool).annotate({
          title: "Reviewed reads",
          description:
            "Only these tools may run when marked read-only and visible to models.",
        }),
      })
    )
      .annotate({
        title: "Reviewed reads by service",
        description:
          "Let agents use only these tools of each service, on accounts you have granted access to, with an empty list stopping all reads.",
      })
      .pipe(
        Schema.withDecodingDefaultKey(
          Effect.succeed([
            { prefix: "cloudflare-", reads: ["whoami", "dns_records"] },
          ])
        )
      ),
  }),
});
