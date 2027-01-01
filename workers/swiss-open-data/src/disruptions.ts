// Railway disruptions from SBB's open rail traffic information (Opendatasoft on data.sbb.ch), built
// with `records` as the README's "A new dataset as a function" shows. The list can stand still while
// trains don't, so an answer says when its newest notice is too old to know what is disrupted now.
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

/**
 * How long SBB's list may be quiet before it says nothing about now. It normally gets notices every
 * day; the longest quiet between October 2025 and November 2026 was three days.
 */
const QUIET_DAYS = 3;
const DAY_MS = 86_400_000;

/** When SBB's list got its newest notice, whatever it is about; null when it holds none. */
export const newestNotice = Effect.gen(function* readNewestNotice() {
  const page = yield* records(
    {
      dataset: "rail-traffic-information",
      fresh: "2 minutes",
      limit: 1,
      orderBy: "published desc",
      portal: SBB_DATA,
      select: "published",
    },
    Notice
  );
  return page.rows[0]?.published ?? null;
});

const inWords = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "long",
  timeZone: "Europe/Zurich",
});

/** Why the list can't say what is disrupted now, or null when it is fresh enough to. */
export const unknownSince = (
  newest: string | null,
  now: number
): string | null => {
  const at = newest === null ? Number.NaN : Date.parse(newest);
  if (now - at <= QUIET_DAYS * DAY_MS) {
    return null;
  }
  const since = Number.isNaN(at)
    ? "holds no dated notice"
    : `has had nothing new since ${inWords.format(at)}`;
  return `I don't know what is disrupted now: SBB's open list ${since}. That doesn't mean that all is running. A station's departures show cancellations and delays.`;
};

const swissClock = new Intl.DateTimeFormat("sv-SE", {
  dateStyle: "short",
  timeStyle: "medium",
  timeZone: "Europe/Zurich",
});

/** How many hours Swiss clocks are ahead of UTC at a moment: 1 in winter, 2 in summer. */
const hoursAhead = (at: number): number =>
  Math.round(
    (Date.parse(`${swissClock.format(at).replace(" ", "T")}Z`) - at) / 3_600_000
  );

/**
 * When a notice starts or ends. SBB writes the Swiss clock's time and calls it UTC: a notice that
 * says 16:11 in its text has 16:11+00:00 here. `published` is real UTC.
 */
export const swissTime = (value: string | null | undefined): string | null => {
  const clock =
    /^(?<clock>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:Z|\+00:00)$/u.exec(
      value ?? ""
    )?.groups?.clock;
  if (clock === undefined) {
    return value ?? null;
  }
  const asUtc = Date.parse(`${clock}Z`);
  // The offset an hour earlier, so the hours around a clock change come out right.
  const ahead = hoursAhead(asUtc - hoursAhead(asUtc) * 3_600_000);
  return `${clock}+0${ahead}:00`;
};

/** The newest notices, matching a line or place when given, current only unless asked. */
export const latestDisruptions = (input: {
  readonly query?: string | undefined;
  readonly current?: boolean | undefined;
  readonly limit: number;
  readonly offset?: number | undefined;
}) =>
  Effect.gen(function* readLatestDisruptions() {
    const filters = [
      // An end is written in the Swiss clock's time, so it is compared with that.
      input.current === false
        ? undefined
        : `enddatetime >= now(hours=${hoursAhead(Date.now())})`,
      input.query === undefined ? undefined : odsString(input.query),
    ].filter((each) => each !== undefined);
    const page = yield* records(
      {
        dataset: "rail-traffic-information",
        fresh: "2 minutes",
        limit: input.limit,
        offset: input.offset,
        orderBy: "published desc",
        portal: SBB_DATA,
        where: filters.length === 0 ? undefined : filters.join(" and "),
      },
      Notice
    );
    const notices = page.rows.map((row): Disruption => {
      const description = row.description ?? "";
      const title = row.title ?? "";
      return {
        description,
        ends: swissTime(row.enddatetime),
        id: row.link ?? `${title} ${row.published ?? ""}`.trim(),
        lines: linesOf(description),
        link: row.link ?? null,
        operator: row.author ?? null,
        published: row.published ?? null,
        starts: swissTime(row.startdatetime),
        title,
      };
    });
    return { notices, total: page.total };
  });

export const disruptionsLive = implement(disruptions, (input) =>
  Effect.gen(function* disruptionsHandler() {
    const log = yield* EvlogLogger;
    log.set({ transit: { query: input.query } });
    const [found, newest] = yield* Effect.all(
      [
        latestDisruptions({
          current: input.current,
          limit: input.limit ?? 10,
          offset: input.offset,
          query: input.query,
        }),
        newestNotice,
      ],
      { concurrency: 2 }
    );
    const unknown = unknownSince(newest, Date.now());
    log.set({
      transit: {
        disruptions: found.notices.length,
        newest_notice: newest,
        unknown: unknown !== null,
      },
    });
    return {
      // An empty list would read as "none".
      disruptions: unknown !== null && found.total === 0 ? null : found.notices,
      newest_notice: newest,
      total: found.total,
      unknown,
    };
  })
);
