// Addresses and geodata from the federal geoportal (api3.geo.admin.ch), holidays from the
// OpenHolidays API, waste collection from OpenERZ, which gathers the municipalities' calendars.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  holidays,
  identify,
  NotFound,
  NotPublished,
  searchAddresses,
  searchLayers,
  WasteKind,
  wasteCollections,
} from "./contracts.ts";
import type { Address } from "./contracts.ts";
import { fitting } from "./fitting.ts";
import { settings } from "./settings.ts";
import { Sources } from "./source.ts";

const GEOADMIN = "api3.geo.admin.ch";
const GEOADMIN_API = "https://api3.geo.admin.ch/rest/services/api";

/** However many are asked for, the service never names more layers than this. */
const MOST_LAYERS = 30;
/** The most features the geoportal gives for one layer at once. */
const MOST_FEATURES = 200;

const stripTags = (text: string) => text.replaceAll(/<[^>]*>/gu, "").trim();

const Found = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      attrs: Schema.Struct({
        detail: Schema.optionalKey(Schema.String),
        featureId: Schema.optionalKey(Schema.NullOr(Schema.String)),
        label: Schema.String,
        lat: Schema.optionalKey(Schema.Finite),
        layer: Schema.optionalKey(Schema.String),
        lon: Schema.optionalKey(Schema.Finite),
      }),
    })
  ),
});

/** The detail line's municipality number (after the postcode) and canton (last). */
const detailOf = (detail: string | undefined) => {
  const tokens = (detail ?? "").split(/\s+/u);
  const postIndex = tokens.findIndex((token) => /^\d{4}$/u.test(token));
  const bfs = tokens.slice(postIndex + 1).find((token) => /^\d+$/u.test(token));
  const canton = tokens.at(-1);
  return {
    canton:
      canton !== undefined && /^[a-z]{2}$/u.test(canton)
        ? canton.toUpperCase()
        : null,
    municipality_number: bfs === undefined ? null : Number(bfs),
  };
};

/** "Bundesplatz 3 <b>3011 Bern</b>" as its street, number, postcode and town. */
const labelOf = (label: string) => {
  const bold = /<b>(?<postcode>\d{4})\s+(?<town>[^<]+)<\/b>/u.exec(label);
  const postcode = bold?.groups?.postcode;
  const town = bold?.groups?.town?.trim();
  const before = label.slice(0, label.indexOf("<b>")).trim();
  const numbered = /^(?<street>.*\S)\s+(?<number>\d[\w/.-]*)$/u.exec(before);
  return {
    label: `${before}${bold === null ? "" : `, ${postcode} ${town}`}`,
    number: numbered?.groups?.number ?? null,
    postcode: postcode ?? null,
    street: numbered?.groups?.street ?? (before === "" ? null : before),
    town: town ?? null,
  };
};

/** "Bundesplatz 3 <b>3011 Bern</b>" and its detail line as an address. */
export const addressOf = (
  attrs: (typeof Found.Type.results)[number]["attrs"]
): Address | undefined => {
  if (attrs.lat === undefined || attrs.lon === undefined) {
    return undefined;
  }
  const [egid] = (attrs.featureId ?? "").split("_");
  const { canton, municipality_number } = detailOf(attrs.detail);
  const { label, number, postcode, street, town } = labelOf(attrs.label);
  return {
    building_id: egid === undefined || egid === "" ? null : egid,
    canton,
    label,
    location: { latitude: attrs.lat, longitude: attrs.lon },
    municipality_number,
    number,
    postcode,
    street,
    town,
  };
};

export const searchAddressesLive = implement(searchAddresses, (input) =>
  Effect.gen(function* searchAddressesHandler() {
    const log = yield* EvlogLogger;
    log.set({ addresses: { query: input.query } });
    const wanted = input.limit ?? 5;
    const sources = yield* Sources;
    const found = yield* sources.json(
      {
        fresh: "1 day",
        query: {
          // One more than is answered: it says whether there are others.
          limit: wanted + 1,
          origins: "address",
          searchText: input.query,
          sr: 4326,
          type: "locations",
        },
        source: GEOADMIN,
        url: `${GEOADMIN_API}/SearchServer`,
      },
      Found
    );
    const addresses = found.results
      .slice(0, wanted)
      .flatMap((result) => addressOf(result.attrs) ?? []);
    const more = found.results.length > wanted;
    log.set({ addresses: { found: addresses.length, more } });
    return { addresses, more };
  })
);

export const searchLayersLive = implement(searchLayers, (input) =>
  Effect.gen(function* searchLayersHandler() {
    const log = yield* EvlogLogger;
    log.set({ geo: { query: input.query } });
    const language = input.language ?? (yield* settings.get).language;
    const wanted = input.limit ?? 10;
    const sources = yield* Sources;
    const found = yield* sources.json(
      {
        fresh: "1 day",
        query: {
          lang: language,
          limit: Math.min(wanted + 1, MOST_LAYERS),
          searchText: input.query,
          type: "layers",
        },
        source: GEOADMIN,
        url: `${GEOADMIN_API}/SearchServer`,
      },
      Found
    );
    return {
      layers: found.results
        .slice(0, wanted)
        .flatMap(({ attrs }) =>
          attrs.layer === undefined
            ? []
            : [{ id: attrs.layer, title: stripTags(attrs.label) }]
        ),
      more:
        found.results.length > wanted || found.results.length >= MOST_LAYERS,
    };
  })
);

const Identified = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      attributes: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
      featureId: Schema.optionalKey(
        Schema.NullOr(Schema.Union([Schema.String, Schema.Finite]))
      ),
      id: Schema.optionalKey(
        Schema.NullOr(Schema.Union([Schema.String, Schema.Finite]))
      ),
      layerBodId: Schema.String,
    })
  ),
});

const LAYER = /^[a-z0-9][a-z0-9._-]*$/u;

export const identifyLive = implement(identify, (input) =>
  Effect.gen(function* identifyHandler() {
    const log = yield* EvlogLogger;
    log.set({ geo: { layers: input.layers } });
    const bad = input.layers.find((layer) => !LAYER.test(layer));
    if (bad !== undefined) {
      return yield* new NotFound({ given: bad, what: "layer" });
    }
    const language = input.language ?? (yield* settings.get).language;
    const { latitude, longitude } = input.at;
    // The geoportal measures tolerance in pixels of a map: one of 100 by 100 pixels over 100 by
    // 100 meters makes a pixel a meter.
    const dLat = 50 / 111_320;
    const dLon = 50 / (111_320 * Math.cos((latitude * Math.PI) / 180));
    const sources = yield* Sources;
    const found = yield* sources.json(
      {
        fresh: "1 hour",
        query: {
          geometry: `${longitude},${latitude}`,
          geometryType: "esriGeometryPoint",
          imageDisplay: "100,100,96",
          lang: language,
          layers: `all:${input.layers.join(",")}`,
          limit: MOST_FEATURES,
          mapExtent: [
            longitude - dLon,
            latitude - dLat,
            longitude + dLon,
            latitude + dLat,
          ].join(","),
          returnGeometry: "false",
          sr: 4326,
          tolerance: input.tolerance_meters ?? 10,
        },
        source: GEOADMIN,
        url: `${GEOADMIN_API}/MapServer/identify`,
      },
      Identified
    );
    const features = found.results.map((result) => ({
      attributes: result.attributes ?? {},
      id: String(result.featureId ?? result.id ?? ""),
      layer: result.layerBodId,
    }));
    const shown = fitting(features);
    const full = input.layers.some(
      (id) =>
        features.filter(({ layer }) => layer === id).length >= MOST_FEATURES
    );
    const more = full || features.length > shown.length;
    log.set({ geo: { features: shown.length, more } });
    return { features: shown, more };
  })
);

const OPENHOLIDAYS = "openholidaysapi.org";

const Holidays = Schema.Array(
  Schema.Struct({
    endDate: Schema.String,
    name: Schema.Array(
      Schema.Struct({ language: Schema.String, text: Schema.String })
    ),
    nationwide: Schema.Boolean,
    startDate: Schema.String,
    subdivisions: Schema.optionalKey(
      Schema.Array(Schema.Struct({ shortName: Schema.String }))
    ),
  })
);

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

const addDays = (day: string, days: number) => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return isoDay(date);
};

const todayInSwitzerland = () =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Zurich" }).format(
    new Date()
  );

export const holidaysLive = implement(holidays, (input) =>
  Effect.gen(function* holidaysHandler() {
    const log = yield* EvlogLogger;
    log.set({
      holidays: { canton: input.canton, school: input.school === true },
    });
    const language = input.language ?? (yield* settings.get).language;
    const from = input.from ?? todayInSwitzerland();
    const to = input.to ?? addDays(from, 365);
    const sources = yield* Sources;
    const found = yield* sources.json(
      {
        fresh: "1 day",
        query: {
          countryIsoCode: "CH",
          languageIsoCode: language.toUpperCase(),
          subdivisionCode:
            input.canton === undefined ? undefined : `CH-${input.canton}`,
          validFrom: from,
          validTo: to,
        },
        source: OPENHOLIDAYS,
        url: `https://openholidaysapi.org/${input.school === true ? "SchoolHolidays" : "PublicHolidays"}`,
      },
      Holidays
    );
    const list = found.map((holiday) => ({
      cantons: (holiday.subdivisions ?? []).map((each) => each.shortName),
      ends: holiday.endDate,
      name:
        holiday.name.find((each) => each.language.toLowerCase() === language)
          ?.text ??
        holiday.name[0]?.text ??
        "",
      nationwide: holiday.nationwide,
      starts: holiday.startDate,
    }));
    log.set({ holidays: { found: list.length } });
    return { holidays: list };
  })
);

const OPENERZ = "openerz.metaodi.ch";

const Calendar = Schema.Struct({
  _metadata: Schema.optionalKey(Schema.Struct({ total_count: Schema.Int })),
  result: Schema.Array(
    Schema.Struct({
      area: Schema.optionalKey(
        Schema.NullOr(Schema.Union([Schema.String, Schema.Finite]))
      ),
      date: Schema.String,
      description: Schema.optionalKey(Schema.NullOr(Schema.String)),
      station: Schema.optionalKey(Schema.NullOr(Schema.String)),
      waste_type: Schema.String,
    })
  ),
});

/** The most entries asked for at once; the busiest calendar known has about 830 in a year. */
const MOST_ENTRIES = 5000;

const isWasteKind = Schema.is(WasteKind);

const kindOf = (type: string): WasteKind =>
  isWasteKind(type) ? type : "other";

const blankToNull = (text: string | null | undefined) =>
  text === null || text === undefined || text.trim() === ""
    ? null
    : text.trim();

export const wasteCollectionsLive = implement(wasteCollections, (input) =>
  Effect.gen(function* wasteCollectionsHandler() {
    const log = yield* EvlogLogger;
    log.set({ waste: { postcode: input.postcode } });
    const from = input.from ?? todayInSwitzerland();
    const to = input.to ?? addDays(from, 28);
    const sources = yield* Sources;
    const url = "https://openerz.metaodi.ch/api/calendar.json";
    const found = yield* sources.json(
      {
        fresh: "6 hours",
        query: {
          end: to,
          limit: MOST_ENTRIES,
          sort: "date",
          start: from,
          // Asking for "other" asks for everything, then keeps what OpenERZ has no name for.
          types:
            input.kinds?.includes("other") === true ? undefined : input.kinds,
          zip: input.postcode,
        },
        source: OPENERZ,
        url,
      },
      Calendar
    );
    if (found.result.length === 0) {
      // Nothing in the window: either a quiet month, or a municipality that publishes nothing.
      const ever = yield* sources.json(
        {
          fresh: "1 day",
          query: { limit: 1, zip: input.postcode },
          source: OPENERZ,
          url,
        },
        Calendar
      );
      if (ever.result.length === 0) {
        return yield* new NotPublished({
          what: `A waste collection calendar for ${input.postcode}`,
          where:
            "the municipalities OpenERZ gathers, about 240, listed at https://openerz.metaodi.ch/api/parameter/regions",
        });
      }
    }
    // OpenERZ filters by its own kinds; what it calls something else comes back as "other",
    // which is filtered here.
    const wanted = input.kinds === undefined ? undefined : new Set(input.kinds);
    const collections = found.result
      .map((entry) => ({
        area: String(entry.area ?? input.postcode),
        date: entry.date.slice(0, 10),
        kind: kindOf(entry.waste_type),
        note: blankToNull(entry.description),
        place: blankToNull(entry.station),
      }))
      .filter((each) => wanted === undefined || wanted.has(each.kind));
    // Only whole days are answered, so asking again from the next one misses and repeats nothing.
    const { length } = found.result;
    const cutThere =
      (found._metadata?.total_count ?? length) > length
        ? found.result.at(-1)?.date.slice(0, 10)
        : undefined;
    const next = collections[fitting(collections).length]?.date ?? cutThere;
    const whole =
      next === undefined
        ? collections
        : collections.filter(({ date }) => date < next);
    log.set({ waste: { collections: whole.length, next_from: next } });
    return { collections: whole, next_from: next ?? null };
  })
);
