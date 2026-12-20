// Stock workers without a connections declaration. Only a running worker in the table gets a row.
import { Context, Effect, Layer, Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { configurationList, typeSafeModels } from "./callees.ts";
import { STOCK_READ_TIMEOUT_MS, STOCK_STATUS_TTL_MS } from "./contracts.ts";
import type { listConnections } from "./contracts.ts";
import { say } from "./said.ts";

type Row = (typeof listConnections.output.Type)["workers"][number];
type State = NonNullable<Row["status"]>["state"];

const TYPE_SAFE = "judge-typesafe";

const modelState = (answer: typeof typeSafeModels.output.Type): State => {
  if (answer.status === "ok") {
    return answer.models.some(({ name }) => name.trim() !== "")
      ? "working"
      : "cant_check";
  }
  if (
    answer.code === "missing_key" ||
    (answer.code === "http" &&
      (answer.http_status === 401 || answer.http_status === 403))
  ) {
    return "needs_attention";
  }
  return "cant_check";
};

// Leave time for the reply. The provider's 30-second default can exceed its configured limit.
const availability = call(
  typeSafeModels,
  { timeout_ms: 2500 },
  { timeout: STOCK_READ_TIMEOUT_MS }
).pipe(
  Effect.map(modelState),
  Effect.orElseSucceed(() => "cant_check" as const)
);

// The provider registers the same form under its configured id, including under Compose.
const typeSafeForm = Schema.is(
  Schema.Struct({ ui_form: Schema.Literal(TYPE_SAFE) })
);
const settings = call(
  configurationList,
  {},
  { timeout: STOCK_READ_TIMEOUT_MS }
).pipe(
  Effect.map(({ configurations }) => {
    const matches = configurations.filter(({ metadata }) =>
      typeSafeForm(metadata)
    );
    const [entry] = matches;
    if (matches.length !== 1 || entry === undefined || entry.id.trim() === "") {
      return {};
    }
    return { settings: { configuration_id: entry.id, field: "api_key" } };
  }),
  Effect.orElseSucceed(() => ({}))
);

const typeSafeRow = (cached: typeof availability) =>
  Effect.gen(function* typeSafeConnection() {
    const [state, target] = yield* Effect.all([cached, settings], {
      concurrency: 2,
    });
    return {
      name: "TypeSafe (Jev)",
      needs: [{ key: { setting: "api_key" } }],
      status: { state, said: say(`connections-list.typesafe.${state}`).text },
      worker: TYPE_SAFE,
      ...target,
    };
  });

export class StockConnections extends Context.Service<
  StockConnections,
  ReadonlyMap<string, Effect.Effect<Row, never, IIIWorker>>
>()("connect/StockConnections") {}

// Keep only the state between page reads. Discover the settings destination on every read.
export const stockConnectionsLayer = Layer.effect(
  StockConnections,
  Effect.gen(function* stockConnections() {
    const cached = yield* Effect.cachedWithTTL(
      availability,
      STOCK_STATUS_TTL_MS
    );
    return StockConnections.of(new Map([[TYPE_SAFE, typeSafeRow(cached)]]));
  })
);
