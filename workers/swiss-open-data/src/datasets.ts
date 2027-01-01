/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The catalogue handlers, over opendata.swiss's CKAN API. Its metadata follows DCAT-AP CH, with
// most texts in four languages ({ de, fr, it, en }, often some left empty).
import { Effect, Predicate, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import type { SourceRefused } from "./contracts.ts";
import {
  fetchDataset,
  getDataset,
  NotFound,
  searchDatasets,
  UnreadableFormat,
} from "./contracts.ts";
import { csvRows } from "./csv.ts";
import { notTextKind } from "./file-kind.ts";
import type { Language } from "./settings.ts";
import { settings } from "./settings.ts";
import { Sources } from "./source.ts";

const CATALOGUE = "opendata.swiss";
// check-public: allow-next-line the national open-data catalogue, public
const CKAN = "https://ckan.opendata.swiss/api/3/action";

const ORDER: readonly Language[] = ["en", "de", "fr", "it"];

/** A text in the language asked for, else the first language that has one. */
export const textOf = (value: unknown, language: Language): string => {
  if (typeof value === "string") {
    return value;
  }
  if (!Predicate.isObject(value)) {
    return "";
  }
  for (const each of [language, ...ORDER]) {
    const text = value[each];
    if (typeof text === "string" && text.trim() !== "") {
      return text.trim();
    }
  }
  return "";
};

const listOf = (value: unknown, language: Language): string[] => {
  if (Array.isArray(value)) {
    return value.filter((each): each is string => typeof each === "string");
  }
  if (Predicate.isObject(value)) {
    for (const each of [language, ...ORDER]) {
      const list = value[each];
      if (Array.isArray(list) && list.length > 0) {
        return list.filter((item): item is string => typeof item === "string");
      }
    }
  }
  return [];
};

const CkanResource = Schema.Struct({
  byte_size: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  download_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  format: Schema.optionalKey(Schema.NullOr(Schema.String)),
  id: Schema.String,
  media_type: Schema.optionalKey(Schema.NullOr(Schema.String)),
  modified: Schema.optionalKey(Schema.NullOr(Schema.String)),
  metadata_modified: Schema.optionalKey(Schema.NullOr(Schema.String)),
  rights: Schema.optionalKey(Schema.NullOr(Schema.String)),
  title: Schema.optionalKey(Schema.Unknown),
  url: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
type CkanResource = typeof CkanResource.Type;

const CkanDataset = Schema.Struct({
  accrual_periodicity: Schema.optionalKey(Schema.NullOr(Schema.String)),
  description: Schema.optionalKey(Schema.Unknown),
  documentation: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  keywords: Schema.optionalKey(Schema.Unknown),
  license_title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  metadata_modified: Schema.optionalKey(Schema.NullOr(Schema.String)),
  modified: Schema.optionalKey(Schema.NullOr(Schema.String)),
  name: Schema.String,
  organization: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        name: Schema.String,
        title: Schema.optionalKey(Schema.Unknown),
      })
    )
  ),
  publisher: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ name: Schema.optionalKey(Schema.Unknown) }))
  ),
  resources: Schema.optionalKey(Schema.Array(CkanResource)),
  title: Schema.optionalKey(Schema.Unknown),
});
type CkanDataset = typeof CkanDataset.Type;

const READABLE = /^(?:csv|json|geojson)$/iu;

/** The text, or undefined when there is none or it is empty. */
const nonEmpty = (text: string | null | undefined) =>
  text === null || text === undefined || text === "" ? undefined : text;

const formatOf = (resource: CkanResource): string => {
  const declared = (resource.format ?? "").trim();
  if (declared !== "") {
    return declared.toUpperCase();
  }
  const media = (resource.media_type ?? "").toLowerCase();
  if (media.includes("csv")) {
    return "CSV";
  }
  if (media.includes("json")) {
    return media.includes("geo") ? "GEOJSON" : "JSON";
  }
  const extension = /\.(?<extension>[a-z0-9]+)(?:\?|$)/iu.exec(
    resource.download_url ?? resource.url ?? ""
  );
  return (extension?.groups?.extension ?? "").toUpperCase();
};

const resourceOf = (resource: CkanResource, language: Language) => {
  const format = formatOf(resource);
  return {
    bytes:
      typeof resource.byte_size === "number" && resource.byte_size > 0
        ? Math.round(resource.byte_size)
        : null,
    format,
    id: resource.id,
    modified:
      nonEmpty(resource.modified) ??
      nonEmpty(resource.metadata_modified) ??
      null,
    readable: READABLE.test(format),
    title: textOf(resource.title, language) || format,
    url: nonEmpty(resource.download_url) ?? nonEmpty(resource.url) ?? "",
  };
};

const summaryOf = (dataset: CkanDataset, language: Language, full = false) => {
  const description = textOf(dataset.description, language);
  return {
    description: full ? description : description.slice(0, 400),
    formats: [
      ...new Set(
        (dataset.resources ?? [])
          .map(formatOf)
          .filter((format) => format !== "")
      ),
    ],
    id: dataset.name,
    keywords: listOf(dataset.keywords, language),
    modified:
      nonEmpty(dataset.modified) ?? nonEmpty(dataset.metadata_modified) ?? null,
    publisher:
      nonEmpty(textOf(dataset.publisher?.name, language)) ??
      nonEmpty(textOf(dataset.organization?.title, language)) ??
      nonEmpty(dataset.organization?.name) ??
      null,
    title: textOf(dataset.title, language) || dataset.name,
    // check-public: allow-next-line the national open-data catalogue, public
    url: `https://opendata.swiss/${language}/dataset/${dataset.name}`,
  };
};

/** Words for a Solr filter: quoted, so nothing in them is syntax. */
const quoted = (text: string) =>
  `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

export const searchDatasetsLive = implement(searchDatasets, (input) =>
  Effect.gen(function* searchDatasetsHandler() {
    const log = yield* EvlogLogger;
    log.set({ datasets: { publisher: input.publisher, query: input.query } });
    const language = input.language ?? (yield* settings.get).language;
    const filters = [
      input.publisher === undefined
        ? undefined
        : `organization:${quoted(input.publisher)}`,
      input.format === undefined
        ? undefined
        : `res_format:${quoted(input.format.toUpperCase())}`,
    ].filter((each) => each !== undefined);
    const sources = yield* Sources;
    const answer = yield* sources.json(
      {
        fresh: "1 hour",
        query: {
          fq: filters.length === 0 ? undefined : filters.join(" AND "),
          q: input.query,
          rows: input.limit ?? 10,
          start: input.offset,
        },
        source: CATALOGUE,
        url: `${CKAN}/package_search`,
      },
      Schema.Struct({
        result: Schema.Struct({
          count: Schema.Int,
          results: Schema.Array(CkanDataset),
        }),
      })
    );
    log.set({ datasets: { total: answer.result.count } });
    return {
      datasets: answer.result.results.map((dataset) =>
        summaryOf(dataset, language)
      ),
      total: answer.result.count,
    };
  })
);

const datasetNamed = (id: string) =>
  Effect.gen(function* fetchDatasetNamed() {
    const sources = yield* Sources;
    const answer = yield* sources
      .json(
        {
          fresh: "1 hour",
          query: { id },
          source: CATALOGUE,
          url: `${CKAN}/package_show`,
        },
        Schema.Struct({ result: CkanDataset })
      )
      .pipe(
        Effect.catchIf(
          (failure): failure is SourceRefused =>
            failure._tag === "SourceRefused" &&
            (failure.status === 404 || failure.status === 403),
          () => Effect.fail(new NotFound({ given: id, what: "dataset" }))
        )
      );
    return answer.result;
  });

export const getDatasetLive = implement(getDataset, (input) =>
  Effect.gen(function* getDatasetHandler() {
    const log = yield* EvlogLogger;
    log.set({ datasets: { id: input.id } });
    const language = input.language ?? (yield* settings.get).language;
    const dataset = yield* datasetNamed(input.id);
    const resources = (dataset.resources ?? []).map((resource) =>
      resourceOf(resource, language)
    );
    log.set({ datasets: { resources: resources.length } });
    return {
      ...summaryOf(dataset, language, true),
      documentation: [...(dataset.documentation ?? [])],
      licence:
        dataset.license_title ??
        dataset.resources?.find((each) => nonEmpty(each.rights) !== undefined)
          ?.rights ??
        null,
      resources,
      updated_every: dataset.accrual_periodicity?.split("/").at(-1) ?? null,
    };
  })
);

type Row = Record<string, Schema.Json>;

const isJsonArray = (
  value: Schema.Json | undefined
): value is Schema.JsonArray => Array.isArray(value);

const isJsonObject = (
  value: Schema.Json | undefined
): value is Schema.JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const asRow = (item: Schema.Json): Row =>
  isJsonObject(item) ? item : { value: item };

/** A JSON file's rows: an array of objects, one under a usual key, or GeoJSON features. */
export const jsonRows = (value: Schema.Json): Row[] | undefined => {
  if (isJsonArray(value)) {
    return value.map(asRow);
  }
  if (!isJsonObject(value)) {
    return undefined;
  }
  const { features } = value;
  if (value.type === "FeatureCollection" && isJsonArray(features)) {
    return features.map((feature) => {
      const { geometry, properties } = isJsonObject(feature) ? feature : {};
      return {
        ...asRow(properties ?? {}),
        geometry: geometry ?? null,
      };
    });
  }
  for (const key of [
    "records",
    "results",
    "data",
    "items",
    "rows",
    "features",
  ]) {
    const list = value[key];
    if (isJsonArray(list)) {
      return list.map(asRow);
    }
  }
  return undefined;
};

const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Json)
);

/** A cell as text: objects and arrays as their JSON. */
const cellText = (value: Schema.Json | undefined) => {
  if (value === null || value === undefined) {
    return "";
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value);
};

const matches = (row: Row, where: Readonly<Record<string, string>>) =>
  Object.entries(where).every(
    ([column, wanted]) =>
      cellText(row[column]).trim().toLowerCase() === wanted.trim().toLowerCase()
  );

export const fetchDatasetLive = implement(fetchDataset, (input) =>
  Effect.gen(function* fetchDatasetHandler() {
    const log = yield* EvlogLogger;
    log.set({ datasets: { id: input.dataset, resource: input.resource } });
    const current = yield* settings.get;
    const dataset = yield* datasetNamed(input.dataset);
    const resources = (dataset.resources ?? []).map((each) =>
      resourceOf(each, current.language)
    );
    const chosen =
      input.resource === undefined
        ? resources.find((each) => each.readable)
        : resources.find((each) => each.id === input.resource);
    if (chosen === undefined) {
      return yield* new NotFound({
        given: input.resource ?? input.dataset,
        what:
          input.resource === undefined
            ? "readable file in the dataset"
            : "file in the dataset",
      });
    }
    const sources = yield* Sources;
    if (!(yield* sources.isPublicLink(chosen.url))) {
      return yield* new UnreadableFormat({
        format: "not at a public web address",
        url: chosen.url,
      });
    }
    if (!chosen.readable) {
      return yield* new UnreadableFormat({
        format: chosen.format || "unknown",
        url: chosen.url,
      });
    }
    const text = yield* sources.download({
      fresh: "1 hour",
      source: new URL(chosen.url).host,
      url: chosen.url,
    });
    const instead = notTextKind(text);
    if (instead !== undefined) {
      return yield* new UnreadableFormat({
        format: `${instead}, though the catalogue calls it ${chosen.format}`,
        url: chosen.url,
      });
    }
    let rows: Row[];
    let columns: string[];
    if (chosen.format === "CSV") {
      ({ columns, rows } = csvRows(text));
    } else {
      const parsed = yield* decodeJson(text).pipe(
        Effect.map(jsonRows),
        Effect.mapError(
          () =>
            new UnreadableFormat({
              format: `${chosen.format} that is not valid JSON`,
              url: chosen.url,
            })
        )
      );
      if (parsed === undefined) {
        return yield* new UnreadableFormat({
          format: `${chosen.format} without a list of records`,
          url: chosen.url,
        });
      }
      rows = parsed;
      columns = [
        ...new Set(parsed.slice(0, 100).flatMap((row) => Object.keys(row))),
      ];
    }
    const missing = Object.keys(input.where ?? {}).find(
      (column) =>
        !columns.includes(column) && !rows.some((row) => column in row)
    );
    if (missing !== undefined) {
      return yield* new NotFound({
        given: missing,
        what: `column in the file (it has ${columns.slice(0, 50).join(", ")})`,
      });
    }
    const kept =
      input.where === undefined
        ? rows
        : rows.filter((row) => matches(row, input.where ?? {}));
    const wanted = input.columns;
    const offset = input.offset ?? 0;
    const most = Math.min(input.limit ?? 100, current.most_rows);
    const page = kept
      .slice(offset, offset + most)
      .map((row) =>
        wanted === undefined
          ? row
          : Object.fromEntries(
              wanted.map((column) => [column, row[column] ?? null])
            )
      );
    log.set({
      datasets: {
        format: chosen.format,
        returned: page.length,
        total: kept.length,
      },
    });
    return {
      columns: wanted === undefined ? columns : [...wanted],
      resource: chosen,
      rows: page,
      total: kept.length,
    };
  })
);
