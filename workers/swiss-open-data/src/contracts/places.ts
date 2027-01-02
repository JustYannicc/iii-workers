/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Where things are and what is true there: official addresses, the federal geodata layers at a
// point, public and school holidays by canton, and when the bins are collected.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { NotFound, NotPublished, SourceFailure } from "./errors.ts";
import {
  Canton,
  Day,
  language,
  limit,
  optional,
  Point,
  Postcode,
} from "./shared.ts";

export const Address = Schema.Struct({
  label: Schema.String.annotate({
    description: "Bundesplatz 3, 3011 Bern",
  }),
  street: Schema.NullOr(Schema.String),
  number: Schema.NullOr(Schema.String),
  postcode: Schema.NullOr(Schema.String),
  town: Schema.NullOr(Schema.String),
  canton: Schema.NullOr(Schema.String),
  municipality_number: Schema.NullOr(Schema.Int).annotate({
    description:
      "The federal statistical office's number of the municipality (BFS-Nr.).",
  }),
  building_id: Schema.NullOr(Schema.String).annotate({
    description:
      "The building's federal id (EGID), the key of the buildings and dwellings register.",
  }),
  location: Point,
});
export type Address = typeof Address.Type;

export const searchAddresses = defineFunction({
  title: "Find a Swiss address",
  description:
    "Finds official Swiss building addresses from the federal address register, with their point, postcode, canton and building id.",
  error: SourceFailure,
  id: "swiss-open-data::addresses::search",
  input: Schema.Struct({
    query: Schema.String.annotate({
      description: "An address as written: Bundesplatz 3 Bern.",
    }),
    limit: limit(20, 5, "addresses"),
  }),
  output: Schema.Struct({
    more: Schema.Boolean.annotate({
      description:
        "Whether more addresses fit: write a fuller one, with the town, or ask for a larger limit.",
    }),
    addresses: Schema.Array(Address),
  }),
  readOnly: true,
});

export const searchLayers = defineFunction({
  title: "Search map layers",
  description:
    "Searches the federal geoportal's map layers (over 900: noise, radon, flood and avalanche hazard, zoning, solar potential, public transport quality, protected areas) for one to read at a point with swiss-open-data::geo::identify.",
  error: SourceFailure,
  id: "swiss-open-data::geo::layers",
  input: Schema.Struct({
    query: Schema.String.annotate({
      description: "What the layer is about: noise, solar roof, flood.",
    }),
    language,
    limit: limit(30, 10, "layers"),
  }),
  output: Schema.Struct({
    more: Schema.Boolean.annotate({
      description:
        "Whether there can be more layers than these: ask for a larger limit, or with another word.",
    }),
    layers: Schema.Array(
      Schema.Struct({
        id: Schema.String.annotate({
          description: "Such as ch.bfe.solarenergie-eignung-daecher.",
        }),
        title: Schema.String,
      })
    ),
  }),
  readOnly: true,
});

export const identify = defineFunction({
  title: "Show what maps say about a point",
  description:
    "What federal geodata layers say at a point: the features found there with all their attributes, such as a roof's solar potential, the noise level, the flood hazard, the building's register entry.",
  error: Schema.Union([SourceFailure, NotFound]),
  id: "swiss-open-data::geo::identify",
  input: Schema.Struct({
    at: Point,
    layers: Schema.Array(Schema.String)
      .check(Schema.isMinLength(1), Schema.isMaxLength(10))
      .annotate({
        description: "Layer ids from swiss-open-data::geo::layers.",
      }),
    tolerance_meters: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 500, minimum: 0 })).annotate(
        {
          description: "How far from the point a feature may be. Default 10.",
        }
      )
    ),
    language,
  }),
  output: Schema.Struct({
    more: Schema.Boolean.annotate({
      description:
        "Whether more lies there than one answer holds: ask with a smaller tolerance_meters or fewer layers.",
    }),
    features: Schema.Array(
      Schema.Struct({
        layer: Schema.String,
        id: Schema.String,
        attributes: Schema.Record(Schema.String, Schema.Json),
      })
    ),
  }),
  readOnly: true,
});

export const Holiday = Schema.Struct({
  name: Schema.String,
  starts: Day,
  ends: Day,
  nationwide: Schema.Boolean,
  cantons: Schema.Array(Schema.String).annotate({
    description:
      "Where it applies when not nationwide, as codes such as ZH or AG-ZZ (a district).",
  }),
});

export const holidays = defineFunction({
  title: "List Swiss holidays",
  description:
    "Public holidays, or school holidays, in Switzerland or one canton, between two dates. Cantons differ: Saint Stephen's Day, Berchtoldstag and Corpus Christi are not everywhere.",
  error: SourceFailure,
  id: "swiss-open-data::holidays::list",
  input: Schema.Struct({
    canton: optional(Canton),
    from: optional(
      Day.annotate({ description: "First day. Today unless given." })
    ),
    to: optional(
      Day.annotate({ description: "Last day. A year after from unless given." })
    ),
    school: optional(
      Schema.Boolean.annotate({
        description: "School holidays instead of public ones.",
      })
    ),
    language,
  }),
  output: Schema.Struct({ holidays: Schema.Array(Holiday) }),
  readOnly: true,
});

export const WasteKind = Schema.Literals([
  "waste",
  "organic",
  "paper",
  "cardboard",
  "metal",
  "plastic",
  "textile",
  "bulky_goods",
  "incombustibles",
  "special",
  "chipping_service",
  "mobile",
  "oekibus",
  "other",
]);
export type WasteKind = typeof WasteKind.Type;

export const wasteCollections = defineFunction({
  title: "Show when the bins are collected",
  description:
    "When the bins are collected at a postcode: household waste, paper, cardboard, green waste and the rest, from the municipalities that publish their calendars (about 240, from OpenERZ).",
  error: Schema.Union([SourceFailure, NotPublished, NotFound]),
  id: "swiss-open-data::waste::collections",
  input: Schema.Struct({
    postcode: Postcode,
    kinds: optional(Schema.Array(WasteKind)),
    from: optional(
      Day.annotate({ description: "First day. Today unless given." })
    ),
    to: optional(
      Day.annotate({
        description: "Last day. Four weeks after from unless given.",
      })
    ),
  }),
  output: Schema.Struct({
    next_from: Schema.NullOr(Day).annotate({
      description:
        "The first day not in this answer, because it would be too long: ask again with it as from. Null when every day asked for is here.",
    }),
    collections: Schema.Array(
      Schema.Struct({
        date: Day,
        kind: WasteKind,
        area: Schema.String.annotate({
          description: "The collection area, where a postcode has several.",
        }),
        place: Schema.NullOr(Schema.String).annotate({
          description:
            "A collection point, for kinds brought somewhere (mobile, cargo tram).",
        }),
        note: Schema.NullOr(Schema.String),
      })
    ),
  }),
  readOnly: true,
});
