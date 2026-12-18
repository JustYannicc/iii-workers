import { randomBytes } from "node:crypto";

import { Option, Schema } from "effect";

export const marker = () => randomBytes(24).toString("hex");

export const checkCanaries = (
  source: string,
  data: string,
  markers: Readonly<Record<string, string>>
) => {
  for (const [name, value] of Object.entries(markers)) {
    if (data.includes(value)) {
      throw new Error(`${source} retained the ${name} canary`);
    }
  }
};

const scanOrder = ["logs", "spans", "postgres", "worker"] as const;

// Each source gets its own disposer so a failed read or leak cannot skip the rest.
export const registerScans = (
  scope: AsyncDisposableStack,
  sources: Readonly<Record<(typeof scanOrder)[number], () => string>>,
  canaries: Readonly<Record<string, string>>
) => {
  for (const source of scanOrder) {
    scope.defer(() => {
      checkCanaries(source, sources[source](), canaries);
    });
  }
};

const rows = Schema.NonEmptyArray(Schema.JsonObject);
const logs = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      logs: rows,
      total: Schema.Int,
    })
  )
);
const spans = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      spans: rows,
      total: Schema.Int,
      storage: Schema.Struct({
        completeness: Schema.Literal("complete"),
        known_dropped_spans: Schema.Literal(0),
      }),
    })
  )
);

export const evidence = (source: "logs" | "spans", raw: string) => {
  const page =
    source === "logs"
      ? Option.getOrUndefined(logs(raw))
      : Option.getOrUndefined(spans(raw));
  if (page === undefined) {
    throw new Error(`Missing or incomplete engine ${source}`);
  }
  const entries = "logs" in page ? page.logs : page.spans;
  if (
    entries.length !== page.total ||
    (source === "logs" && page.total >= 1000)
  ) {
    throw new Error(`Incomplete engine ${source}`);
  }
  return entries.map((row) => JSON.stringify(row));
};
