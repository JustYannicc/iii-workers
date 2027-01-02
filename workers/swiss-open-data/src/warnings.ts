/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// MeteoSwiss's official warnings, as MeteoSwiss publishes them in CAP 1.2 through MeteoAlarm's feed
// for Switzerland. Its own warnings are not in MeteoSwiss's open data; this feed is the documented
// way out. MeteoAlarm has it in two sizes: a list of about 2 MB with every current warning's outline,
// where each warning can then be read in full on its own, and the whole feed with everything in five
// languages, 9 to 22 MB. The list is read first, and the whole feed whenever the list doesn't do.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement, sayingChanges } from "iii-effect";

import { UnexpectedAnswer, warnings } from "./contracts.ts";
import type { Point, Warning } from "./contracts.ts";
import { fitting } from "./fitting.ts";
import { lastRead, noteRead } from "./looks.ts";
import { settings } from "./settings.ts";
import { Sources } from "./source.ts";
import { alertOf, listedWarnings } from "./warning-xml.ts";
import { placeFor } from "./weather.ts";

const Info = Schema.Struct({
  area: Schema.Array(
    Schema.Struct({
      altitude: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
      areaDesc: Schema.String,
      ceiling: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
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

const Alert = Schema.Struct({
  identifier: Schema.String,
  info: Schema.Array(Info),
  msgType: Schema.optionalKey(Schema.String),
});
export type Alert = typeof Alert.Type;

const Feed = Schema.Struct({
  warnings: Schema.Array(Schema.Struct({ alert: Alert })),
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

/** A warning for one region, as much of it as tells whether it matters. */
export interface RegionWarning {
  readonly id: string;
  readonly area: string;
  readonly event: string;
  readonly level: number;
  /** The region's rings, for place tests. */
  readonly rings: readonly (readonly Point[])[];
  /** The warning itself, or where to read it. */
  readonly from: { readonly alert: Alert } | { readonly page: string };
}

const SOURCE = "feeds.meteoalarm.org (MeteoSwiss)";
const WHOLE = {
  fresh: "5 minutes",
  source: SOURCE,
  url: "https://feeds.meteoalarm.org/api/v1/warnings/feeds-switzerland",
} as const;
const LIST = {
  fresh: "5 minutes",
  source: SOURCE,
  url: "https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-switzerland",
} as const;
/** Up to this many warnings are read one by one (44 KB each); for more, the whole feed is one request. */
const MOST_PAGES = 60;
/** MeteoSwiss's upper limit for a warning that has none. */
const NO_CEILING = 3000;

const infoIn = (alert: Alert, language: string) =>
  alert.info.find((each) => each.language.startsWith(language)) ??
  alert.info.find((each) => each.language.startsWith("en")) ??
  alert.info[0];

/** Whether a time is still to come; one that isn't given or can't be read never ends a warning. */
const isOver = (expires: string | undefined, now: number) =>
  expires !== undefined && Date.parse(expires) < now;

/** Every current warning of the whole feed. */
const wholeFeed = Effect.gen(function* readWholeFeed() {
  const sources = yield* Sources;
  const feed = yield* sources.json(WHOLE, Feed);
  const readAt = yield* sources.readAt(WHOLE);
  const now = Date.now();
  const regions = feed.warnings.flatMap(({ alert }): RegionWarning[] => {
    const info = infoIn(alert, "en");
    if (
      info === undefined ||
      alert.msgType === "Cancel" ||
      isOver(info.expires, now)
    ) {
      return [];
    }
    return info.area.map((area) => ({
      area: area.areaDesc,
      event: info.event,
      from: { alert },
      id: alert.identifier,
      level: awareness(info).level,
      rings: (area.polygon ?? []).map(ringOf),
    }));
  });
  return { readAt, regions };
});

/** Every current warning of the list; none when the list can't be read or used. */
const fromList = Effect.gen(function* readList() {
  const sources = yield* Sources;
  const text = yield* sources.text(LIST);
  const readAt = yield* sources.readAt(LIST);
  const listed = listedWarnings(text);
  if (listed === undefined) {
    return yield* new UnexpectedAnswer({
      reason: "the list of warnings is empty or in another form",
      source: SOURCE,
    });
  }
  const now = Date.now();
  const regions = listed
    .filter(({ cancelled, expires }) => !cancelled && !isOver(expires, now))
    .map(({ area, event, id, level, page, polygons }): RegionWarning => ({
      area,
      event,
      from: { page },
      id,
      level,
      rings: polygons.map(ringOf),
    }));
  return { readAt, regions };
});

/**
 * Every warning in force or announced, one per region. `whole` reads the whole feed at once; without
 * it the list is asked first. Only the whole feed is known to have warnings of level 1.
 */
export const currentWarnings = (whole: boolean) =>
  (whole
    ? wholeFeed
    : fromList.pipe(
        sayingChanges("reading the short list of warnings"),
        Effect.catch(() => wholeFeed)
      )
  ).pipe(Effect.tap(({ readAt }) => noteRead("warnings", readAt)));

const VALID_ABOVE = /\bvalid above (?<meters>\d{3,4}) ?m\b/iu;

/**
 * Above which height a warning holds. MeteoSwiss's text often names a greater height than the feed's
 * own field does ("Warning valid above 1200 m a.s.l." beside 400), and the text is what people are
 * told, so the greater one counts. The English text, whatever language is asked.
 */
const validAbove = (alert: Alert, altitude: number | null): number | null => {
  const text = infoIn(alert, "en")?.description ?? "";
  const said = VALID_ABOVE.exec(text)?.groups?.meters;
  return said === undefined ? altitude : Math.max(Number(said), altitude ?? 0);
};

const warningOf = (
  alert: Alert,
  region: RegionWarning,
  language: string
): Warning | undefined => {
  const info = infoIn(alert, language);
  const area = info?.area.find(({ areaDesc }) => areaDesc === region.area);
  if (info === undefined || area === undefined) {
    return undefined;
  }
  const { color, level } = awareness(info);
  const ceiling = area.ceiling ?? NO_CEILING;
  return {
    above_meters: validAbove(alert, area.altitude ?? null),
    area: area.areaDesc,
    below_meters: ceiling >= NO_CEILING ? null : ceiling,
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
  };
};

/** One warning read on its own page. */
const fromPage = (region: RegionWarning, page: string, language: string) =>
  Effect.gen(function* readPage() {
    const sources = yield* Sources;
    const text = yield* sources.text({
      fresh: "1 hour",
      source: SOURCE,
      url: `${WHOLE.url}/${page}`,
    });
    const alert = alertOf(text);
    const warning =
      alert?.identifier === region.id
        ? warningOf(alert, region, language)
        : undefined;
    return (
      warning ??
      (yield* new UnexpectedAnswer({
        reason: "a warning is in another form",
        source: SOURCE,
      }))
    );
  });

/** The same warnings from the whole feed; one it no longer has is over, and left out. */
const fromWhole = (regions: readonly RegionWarning[], language: string) =>
  wholeFeed.pipe(
    Effect.map((whole) => {
      const known = new Map(
        whole.regions.map((each) => [keyOf(each), each] as const)
      );
      return regions.flatMap((region) => {
        const from = known.get(keyOf(region))?.from;
        return from !== undefined && "alert" in from
          ? (warningOf(from.alert, region, language) ?? [])
          : [];
      });
    })
  );

/** What a region's warning is known by, from one check to the next. */
export const keyOf = ({ area, id }: { area: string; id: string }) =>
  `${id} ${area}`;

const asList = <T>(item: T | undefined): T[] =>
  item === undefined ? [] : [item];

/** These warnings in full, in a language, in the same order. */
export const inFull = (regions: readonly RegionWarning[], language: string) => {
  const pages = regions.filter(({ from }) => "page" in from).length;
  if (pages > MOST_PAGES) {
    return fromWhole(regions, language);
  }
  return Effect.all(
    regions.map((region) =>
      "page" in region.from
        ? fromPage(region, region.from.page, language).pipe(
            Effect.map((warning) => [warning])
          )
        : Effect.succeed(asList(warningOf(region.from.alert, region, language)))
    ),
    { concurrency: 4 }
  ).pipe(
    Effect.map((found) => found.flat()),
    Effect.catch(() => fromWhole(regions, language))
  );
};

/** Whether a point lies in any of a region's rings. */
export const covers = (
  region: RegionWarning | undefined,
  point: Point
): boolean => region?.rings.some((ring) => inside(point, ring)) === true;

/** A warning as answered: its long texts may be left out. */
type Shown = Omit<Warning, "description"> & {
  readonly description: string | null;
};

/** What an answer leaves out, counted by kind and level. */
const kindsOf = (left: readonly { event: string; level: number }[]) => {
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

const kindOf = ({ event, level }: RegionWarning) => `${level} ${event}`;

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
    const minimum = input.minimum_level ?? 2;
    const texts = input.texts ?? at !== undefined;
    const { found, full, readAt } = yield* Effect.gen(function* readFitting() {
      const current = yield* currentWarnings(minimum === 1);
      const matching = current.regions
        .filter(
          (region) =>
            region.level >= minimum && (at === undefined || covers(region, at))
        )
        .toSorted((a, b) => b.level - a.level);
      const first = matching.slice(0, input.limit ?? 50);
      // One of each kind beyond those too, for what the kind is called in the language asked.
      const named = new Set(first.map(kindOf));
      const others = matching.filter((region) => {
        const isNew = !named.has(kindOf(region));
        named.add(kindOf(region));
        return isNew;
      });
      return {
        found: matching,
        full: yield* inFull([...first, ...others], language),
        readAt: current.readAt,
      };
    }).pipe(
      Effect.catch((error) =>
        lastRead("warnings").pipe(
          Effect.flatMap((last) => Effect.fail(error.lastReadAt(last)))
        )
      )
    );
    const shown = fitting<Shown>(
      full.map((each) =>
        texts ? each : { ...each, description: null, instruction: null }
      ),
      input.limit ?? 50
    );
    const names = new Map(
      found.flatMap((region) => {
        const warning = full.find(
          ({ area, id }) => id === region.id && area === region.area
        );
        return warning === undefined
          ? []
          : [[kindOf(region), warning.event] as const];
      })
    );
    const answered = new Set(shown.map(keyOf));
    const left = found
      .filter((region) => !answered.has(keyOf(region)))
      .map((region) => ({
        event: names.get(kindOf(region)) ?? region.event,
        level: region.level,
      }));
    log.set({ weather: { shown: shown.length, warnings: found.length } });
    return {
      left_out: kindsOf(left),
      read_at: new Date(readAt).toISOString(),
      total: found.length,
      warnings: shown,
    };
  })
);
