import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const host =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/u;
const local = /(?:^|\.)(?:localhost|local|internal|lan|home\.arpa|ts\.net)$/u;

const mapping = Schema.Struct({
  host: Schema.String.check(Schema.isMaxLength(253), Schema.isPattern(host))
    .annotate({
      title: "Product host",
      description:
        "Use the exact lowercase public hostname without a scheme, path or wildcard.",
    })
    .check(Schema.makeFilter((value) => !local.test(value))),
  worker: Schema.String.check(
    Schema.isPattern(/^[a-z][a-z0-9-]{0,31}$/u)
  ).annotate({
    title: "Worker",
    description:
      "Name the installed worker that owns the declared service with the same ID.",
  }),
});

export type Mapping = typeof mapping.Type;

export const settings = defineSettings({
  description:
    "Additional public product sites for workers with a declared sign-in.",
  schema: Schema.Struct({
    extra_sites: Schema.Array(mapping)
      .check(
        Schema.isMaxLength(32),
        Schema.makeFilter(
          (sites) =>
            new Set(sites.map((site) => site.host)).size === sites.length ||
            "Give each host only once."
        )
      )
      .annotate({
        title: "Additional product sites",
        description:
          "Suggest a worker's functions on these exact public hostnames.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  }),
});
