// A dataset on an Opendatasoft portal as typed rows. SBB (data.sbb.ch), Basel-Stadt (data.bs.ch)
// and several other Swiss publishers run their catalogues on Opendatasoft, whose Explore API (v2.1)
// filters, sorts and pages on the server. A new dataset becomes a typed function with a contract
// and one `records` call: see the README's "A new dataset as a function".
import type { Duration } from "effect";
import { Effect, Schema } from "effect";

import { Sources } from "./source.ts";

export interface RecordsQuery {
  // check-public: allow-next-line SBB's public data portal
  /** The portal, such as https://data.sbb.ch. */
  readonly portal: string;
  /** The dataset's id on that portal, such as rail-traffic-information. */
  readonly dataset: string;
  /** An ODSQL filter, such as `enddatetime >= now()` or `"S12"` for full text. */
  readonly where?: string | undefined;
  readonly orderBy?: string | undefined;
  readonly select?: string | undefined;
  readonly limit: number;
  readonly offset?: number | undefined;
  readonly fresh: Duration.Input;
}

/** One page of a dataset's records, each decoded with `row`. */
export const records = <A>(
  query: RecordsQuery,
  row: Schema.Codec<A, unknown>
) =>
  Effect.gen(function* fetchRecords() {
    const sources = yield* Sources;
    const page = yield* sources.json(
      {
        fresh: query.fresh,
        query: {
          limit: query.limit,
          offset: query.offset,
          order_by: query.orderBy,
          select: query.select,
          where: query.where,
        },
        source: new URL(query.portal).host,
        url: `${query.portal}/api/explore/v2.1/catalog/datasets/${encodeURIComponent(query.dataset)}/records`,
      },
      Schema.Struct({
        results: Schema.Array(row),
        total_count: Schema.Int,
      })
    );
    return { rows: page.results, total: page.total_count };
  });

/** A text as an ODSQL string literal. */
export const odsString = (text: string): string =>
  `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
