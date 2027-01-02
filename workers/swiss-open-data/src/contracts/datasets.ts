// The national open-data catalogue, opendata.swiss: every dataset the Confederation, the cantons,
// the cities and public companies publish (Bern's, Basel's, SBB's among them), described in
// DCAT-AP CH. Search it, describe a dataset, and read one of its files as rows.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  NotFound,
  SourceFailure,
  TooLarge,
  UnreadableFormat,
} from "./errors.ts";
import { language, limit, optional } from "./shared.ts";

export const DatasetId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9._@-]+$/u)
).annotate({
  description: "A dataset's name on opendata.swiss, as search returns it.",
});

export const DatasetSummary = Schema.Struct({
  id: DatasetId,
  title: Schema.String,
  description: Schema.String.annotate({
    description: "The first 400 characters.",
  }),
  publisher: Schema.NullOr(Schema.String),
  keywords: Schema.Array(Schema.String),
  formats: Schema.Array(Schema.String),
  modified: Schema.NullOr(Schema.String),
  url: Schema.String.annotate({
    description: "The dataset's page on opendata.swiss.",
  }),
});

export const searchDatasets = defineFunction({
  title: "Search open data",
  description:
    "Searches opendata.swiss, the national open-data catalogue (federal offices, cantons, cities, SBB and other public companies): what is published about a subject, by whom, in which formats.",
  error: SourceFailure,
  id: "swiss-open-data::datasets::search",
  input: Schema.Struct({
    query: Schema.String.annotate({
      description: "Words, in any national language or English.",
    }),
    publisher: optional(
      Schema.String.annotate({
        description:
          "Only one publisher, by its catalogue name, such as kanton-basel-stadt, bundesamt-fur-statistik-bfs, sbb.",
      })
    ),
    format: optional(
      Schema.String.annotate({
        description: "Only datasets with a file in this format, such as CSV.",
      })
    ),
    language,
    limit: limit(50, 10, "datasets"),
    offset: optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  output: Schema.Struct({
    total: Schema.Int,
    datasets: Schema.Array(DatasetSummary),
  }),
  readOnly: true,
});

export const Resource = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  format: Schema.String,
  url: Schema.String,
  bytes: Schema.NullOr(Schema.Int),
  modified: Schema.NullOr(Schema.String),
  readable: Schema.Boolean.annotate({
    description:
      "Whether swiss-open-data::datasets::fetch reads it into rows (CSV, JSON, GeoJSON).",
  }),
});

export const getDataset = defineFunction({
  title: "Show a dataset",
  description:
    "Describes one dataset of opendata.swiss: what it holds, who publishes it, its licence, how often it changes, and its files with their formats.",
  error: Schema.Union([SourceFailure, NotFound]),
  id: "swiss-open-data::datasets::get",
  input: Schema.Struct({ id: DatasetId, language }),
  output: Schema.Struct({
    ...DatasetSummary.fields,
    description: Schema.String.annotate({ description: "In full." }),
    licence: Schema.NullOr(Schema.String),
    updated_every: Schema.NullOr(Schema.String),
    documentation: Schema.Array(Schema.String),
    resources: Schema.Array(Resource),
  }),
  readOnly: true,
});

export const fetchDataset = defineFunction({
  title: "Read a dataset's file",
  description:
    "Reads one file of an opendata.swiss dataset into rows: CSV, JSON or GeoJSON, filtered by column values and paged. Use swiss-open-data::datasets::get first to pick the file.",
  error: Schema.Union([SourceFailure, NotFound, TooLarge, UnreadableFormat]),
  id: "swiss-open-data::datasets::fetch",
  input: Schema.Struct({
    dataset: DatasetId,
    resource: optional(
      Schema.String.annotate({
        description:
          "The file's id from swiss-open-data::datasets::get. The first readable file unless given.",
      })
    ),
    where: optional(
      Schema.Record(Schema.String, Schema.String).annotate({
        description:
          "Keep rows whose column equals the value (compared as text, ignoring case).",
      })
    ),
    columns: optional(
      Schema.Array(Schema.String).annotate({
        description: "Only these columns.",
      })
    ),
    limit: limit(5000, 100, "rows (capped by the most_rows setting)"),
    offset: optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  output: Schema.Struct({
    resource: Resource,
    columns: Schema.Array(Schema.String),
    total: Schema.Int.annotate({
      description: "Rows that match, before paging.",
    }),
    rows: Schema.Array(Schema.Record(Schema.String, Schema.Json)),
  }),
  readOnly: true,
});
