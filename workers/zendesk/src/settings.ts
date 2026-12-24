// What a person can change in iii while the worker runs.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

import { PageSize } from "./shapes.ts";

export const settings = defineSettings({
  description: "How the zendesk worker reads lists.",
  schema: Schema.Struct({
    pageSize: PageSize.annotate({
      title: "Results per page",
      description:
        "How many tickets, comments or search results a list returns when a call does not say.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(25))),
  }),
});
