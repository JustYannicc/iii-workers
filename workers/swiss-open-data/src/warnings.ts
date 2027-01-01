/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// MeteoSwiss's official warnings, as MeteoSwiss publishes them in CAP 1.2 through MeteoAlarm's feed
// for Switzerland. Its own warnings are not in MeteoSwiss's open data; this feed is the documented
// way out. One download holds every warning with the polygon of each warning region.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { warnings } from "./contracts.ts";
import type { Point, Warning } from "./contracts.ts";
import { fitting } from "./fitting.ts";
import { lastRead, noteRead } from "./looks.ts";
import { settings } from "./settings.ts";
import { Sources } from "./source.ts";
import { placeFor } from "./weather.ts";

const Info = Schema.Struct({
  area: Schema.Array(
    Schema.Struct({
      altitude: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
      areaDesc: Schema.String,
      polygon: Schema.optionalKey(Schema.Array(Schema.String)),
    })
  ),
  certainty: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  event: Schema.String,
  expires: Schema.optionalKey(Schema.String),
  headline: Schema.optionalKey(Schema.String),
  instruction: Schema.optionalKey(Schema.String),
  language: Schema.String,
  onset: Schema.optionalKey(Schema.String),
  parameter: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ value: Schema.String, valueName: Schema.String })
    )
  ),
  senderName: Schema.optionalKey(Schema.String),
  severity: Schema.optionalKey(Schema.String),
});
type Info = typeof Info.Type;

const Feed = Schema.Struct({
  warnings: Schema.Array(
    Schema.Struct({
      alert: Schema.Struct({
        identifier: Schema.String,
        info: Schema.Array(Info),
        msgType: Schema.optionalKey(Schema.String),
      }),
    })
  ),
});

/** A CAP polygon, "lat,lon lat,lon …", as points. */
export const ringOf = (polygon: string): Point[] =>
  polygon
    .trim()
    .split(/\s+/u)
    .map((pair) => pair.split(",").map(Number))
    .filter(([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon))
    .map(([latitude = 0, longitude = 0]) => ({ latitude, longitude }));

/** Whether a point lies inside a ring (ray casting). */
export const inside = (point: Point, ring: readonly Point[]): boolean => {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i];
    const b = ring[j];
    if (a !== undefined && b !== undefined) {
      const crosses =
        a.longitude > point.longitude !== b.longitude > point.longitude &&
        point.latitude <
          ((b.latitude - a.latitude) * (point.longitude - a.longitude)) /
            (b.longitude - a.longitude) +
            a.latitude;
      if (crosses) {
        within = !within;
      }
    }
  }
  return within;
};

const awareness = (info: Info) => {
  const value =
    info.parameter?.find((each) => each.valueName === "awareness_level")
      ?.value ?? "";
  const [level = "1", color = ""] = value.split(";").map((part) => part.trim());
  return { color, level: Math.trunc(Number(level)) || 1 };
};

/** A warning for one region, with the region's rings for place tests. */
export interface RegionWarning {
  readonly warning: Warning;
  readonly rings: readonly (readonly Point[])[];
}

const FEED = {
  fresh: "5 minutes",
  source: "feeds.meteoalarm.org (MeteoSwiss)",
  url: "https://feeds.meteoalarm.org/api/v1/warnings/feeds-switzerland",
} as const;

/** Every warning in force or announced, one per region, at or above a level, in a language. */
export const warningsInForce = (language: string, minimum: number) =>
  Effect.gen(function* readWarningsInForce() {
    const sources = yield* Sources;
    const feed = yield* sources.json(FEED, Feed);
    const readAt = yield* sources.readAt(FEED);
    yield* noteRead("warnings", readAt);
    const now = Date.now();
    const regions = feed.warnings.flatMap(({ alert }): RegionWarning[] => {
      if (alert.msgType === "Cancel") {
        return [];
      }
      const info =
        alert.info.find((each) => each.language.startsWith(language)) ??
        alert.info.find((each) => each.language.startsWith("en")) ??
        alert.info[0];
      if (info === undefined) {
        return [];
      }
      const expires =
        info.expires === undefined ? Number.NaN : Date.parse(info.expires);
      const { color, level } = awareness(info);
      if (expires < now || level < minimum) {
        return [];
      }
      return info.area.map((area) => ({
        rings: (area.polygon ?? []).map(ringOf),
        warning: {
          above_meters: area.altitude ?? null,
          area: area.areaDesc,
          certainty: info.certainty ?? "",
          color,
          description: info.description ?? "",
          event: info.event,
          expires: info.expires ?? null,
          headline: info.headline ?? info.event,
          id: alert.identifier,
          instruction: info.instruction ?? null,
          level,
          onset: info.onset ?? null,
          sender: info.senderName ?? "MeteoSwiss",
          severity: info.severity ?? "",
        },
      }));
    });
    return { readAt, regions };
  });

/** Whether a point lies in any of a region's rings. */
export const covers = (region: RegionWarning, point: Point): boolean =>
  region.rings.some((ring) => inside(point, ring));

/** A warning as answered: its long texts may be left out. */
type Shown = Omit<Warning, "description"> & {
  readonly description: string | null;
};

/** What an answer leaves out, counted by kind and level. */
const kindsOf = (left: readonly Warning[]) => {
  const kinds = new Map<
    string,
    { event: string; level: number; regions: number }
  >();
  for (const { event, level } of left) {
    const key = `${level} ${event}`;
    const regions = (kinds.get(key)?.regions ?? 0) + 1;
    kinds.set(key, { event, level, regions });
  }
  return [...kinds.values()];
};

export const warningsLive = implement(warnings, (input) =>
  Effect.gen(function* warningsHandler() {
    const log = yield* EvlogLogger;
    log.set({
      weather: { near: input.near !== undefined, postcode: input.postcode },
    });
    const language = input.language ?? (yield* settings.get).language;
    const at =
      input.postcode === undefined && input.near === undefined
        ? undefined
        : (yield* placeFor(input)).location;
    const { readAt, regions } = yield* warningsInForce(
      language,
      input.minimum_level ?? 2
    ).pipe(
      Effect.catch((error) =>
        lastRead("warnings").pipe(
          Effect.flatMap((last) => Effect.fail(error.lastReadAt(last)))
        )
      )
    );
    const found = regions
      .filter((region) => at === undefined || covers(region, at))
      .map(({ warning }) => warning)
      .toSorted((a, b) => b.level - a.level);
    const texts = input.texts ?? at !== undefined;
    const shown = fitting<Shown>(
      texts
        ? found
        : found.map((each) => ({
            ...each,
            description: null,
            instruction: null,
          })),
      input.limit ?? 50
    );
    log.set({ weather: { shown: shown.length, warnings: found.length } });
    return {
      left_out: kindsOf(found.slice(shown.length)),
      read_at: new Date(readAt).toISOString(),
      total: found.length,
      warnings: shown,
    };
  })
);
