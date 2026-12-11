// Railway disruptions from SBB's open rail traffic information (Opendatasoft on data.sbb.ch), built
// with `records` as the README's "A new dataset as a function" shows. SBB updates this feed
// irregularly; departures and journeys carry real-time cancellations.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { disruptions } from "./contracts.ts";
import type { Disruption } from "./contracts.ts";
import { odsString, records } from "./records.ts";

const SBB_DATA = "https://data.sbb.ch";

const Notice = Schema.Struct({
  author: Schema.optionalKey(Schema.NullOr(Schema.String)),
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  enddatetime: Schema.optionalKey(Schema.NullOr(Schema.String)),
  link: Schema.optionalKey(Schema.NullOr(Schema.String)),
  published: Schema.optionalKey(Schema.NullOr(Schema.String)),
  startdatetime: Schema.optionalKey(Schema.NullOr(Schema.String)),
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const AFFECTED =
  /\b(?:Lines?|Linien?)\s+(?<named>[^.]*?)\s+(?:is|are|sind|ist)\s+(?:affected|betroffen)/u;

/** The lines a notice names as affected: "Lines S12, S24 and S33 are affected" → S12, S24, S33. */
export const linesOf = (text: string): string[] => {
  const named = AFFECTED.exec(text)?.groups?.named;
  if (named === undefined) {
    return [];
  }
  return named
    .split(/,\s*|\s+(?:and|und)\s+/u)
    .map((line) => line.trim())
    .filter((line) => /^[A-Z]{1,4}\s?\d{0,3}$/u.test(line))
    .map((line) => line.replaceAll(" ", ""));
};

/** The newest notices, matching a line or place when given, current only unless asked. */
export const latestDisruptions = (input: {
  readonly query?: string | undefined;
  readonly current?: boolean | undefined;
  readonly limit: number;
}) =>
  Effect.gen(function* readLatestDisruptions() {
    const filters = [
      input.current === false ? undefined : "enddatetime >= now()",
      input.query === undefined ? undefined : odsString(input.query),
    ].filter((each) => each !== undefined);
    const page = yield* records(
      {
        dataset: "rail-traffic-information",
        fresh: "2 minutes",
        limit: input.limit,
        orderBy: "published desc",
        portal: SBB_DATA,
        where: filters.length === 0 ? undefined : filters.join(" and "),
      },
      Notice
    );
    return page.rows.map((row): Disruption => {
      const description = row.description ?? "";
      const title = row.title ?? "";
      return {
        description,
        ends: row.enddatetime ?? null,
        id: row.link ?? `${title} ${row.published ?? ""}`.trim(),
        lines: linesOf(description),
        link: row.link ?? null,
        operator: row.author ?? null,
        published: row.published ?? null,
        starts: row.startdatetime ?? null,
        title,
      };
    });
  });

export const disruptionsLive = implement(disruptions, (input) =>
  Effect.gen(function* disruptionsHandler() {
    const log = yield* EvlogLogger;
    log.set({ transit: { query: input.query } });
    const found = yield* latestDisruptions({
      current: input.current,
      limit: input.limit ?? 10,
      query: input.query,
    });
    log.set({ transit: { disruptions: found.length } });
    return { disruptions: found };
  })
);
