// Dashboards: finding them, and reading one down to the query behind each panel. Grafana keeps a
// panel's queries in `targets`, its data source as a uid, a name or a variable, and the panels of
// a collapsed row inside the row; this flattens all of that into one list of panels.
import { Effect, Predicate, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { getDashboard, searchDashboards } from "./contracts.ts";
import { exprOf, folderOf, text } from "./fields.ts";
import { handedOver } from "./handed-over.ts";
import { exactly } from "./held.ts";
import { grafana } from "./service.ts";
import type { DatasourceRef, Panel } from "./shapes.ts";

const Hit = Schema.Struct({
  folderTitle: Schema.optionalKey(Schema.String),
  folderUid: Schema.optionalKey(Schema.String),
  isStarred: Schema.optionalKey(Schema.Boolean),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  title: Schema.String,
  uid: Schema.String,
  url: Schema.String,
});

export const searchDashboardsLive = implement(searchDashboards, (input) =>
  Effect.gen(function* searchDashboardsHandler() {
    const log = yield* EvlogLogger;
    const limit = input.limit ?? 50;
    const hits = yield* grafana
      .send({
        account: input.account,
        method: "GET",
        path: "/api/search",
        query: {
          folderUIDs: input.folderUid,
          limit,
          page: input.cursor,
          query: input.query,
          starred: input.starred,
          tag: input.tag,
          type: "dash-db",
        },
      })
      .pipe(grafana.as(Schema.Array(Hit)));
    log.set({ grafana: { dashboards: hits.length } });
    return {
      next_cursor: hits.length >= limit ? (input.cursor ?? 1) + 1 : null,
      dashboards: hits.map((hit) => ({
        ...folderOf(hit.folderTitle, hit.folderUid),
        starred: hit.isStarred ?? false,
        tags: hit.tags ?? [],
        title: hit.title,
        uid: hit.uid,
        url: hit.url,
      })),
    };
  })
);

const Target = Schema.Record(Schema.String, Schema.Unknown);
const RawPanelFields = {
  datasource: Schema.optionalKey(Schema.Unknown),
  libraryPanel: Schema.optionalKey(
    Schema.Struct({
      name: Schema.optionalKey(Schema.String),
      uid: Schema.String,
    })
  ),
  description: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(Schema.Int),
  targets: Schema.optionalKey(Schema.Array(Target)),
  title: Schema.optionalKey(Schema.String),
  type: Schema.optionalKey(Schema.String),
};
const RawInner = Schema.Struct(RawPanelFields);
const RawPanel = Schema.Struct({
  ...RawPanelFields,
  // A collapsed row holds its panels; rows do not nest.
  panels: Schema.optionalKey(Schema.Array(RawInner)),
});

const RawVariable = Schema.Struct({
  current: Schema.optionalKey(Schema.Unknown),
  name: Schema.String,
  query: Schema.optionalKey(Schema.Unknown),
  type: Schema.String,
});

const RawDashboard = Schema.Struct({
  dashboard: Schema.Struct({
    panels: Schema.optionalKey(Schema.Array(RawPanel)),
    // Dashboards saved before Grafana 5 keep their panels in rows.
    rows: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          panels: Schema.optionalKey(Schema.Array(RawInner)),
          title: Schema.optionalKey(Schema.String),
        })
      )
    ),
    tags: Schema.optionalKey(Schema.Array(Schema.String)),
    templating: Schema.optionalKey(
      Schema.Struct({ list: Schema.optionalKey(Schema.Array(RawVariable)) })
    ),
    time: Schema.optionalKey(
      Schema.Struct({ from: Schema.String, to: Schema.String })
    ),
    title: Schema.String,
    uid: Schema.String,
    version: Schema.optionalKey(Schema.Int),
  }),
  meta: Schema.Struct({
    folderTitle: Schema.optionalKey(Schema.String),
    folderUid: Schema.optionalKey(Schema.String),
    url: Schema.optionalKey(Schema.String),
  }),
});

/** A data source as a dashboard names it: an object with a uid, a name, or nothing. */
const datasourceOf = (value: unknown): DatasourceRef | undefined => {
  if (typeof value === "string") {
    return value === "" ? undefined : { name: value };
  }
  if (!Predicate.isObject(value)) {
    return undefined;
  }
  const uid = Predicate.hasProperty(value, "uid") ? text(value.uid) : undefined;
  const type = Predicate.hasProperty(value, "type")
    ? text(value.type)
    : undefined;
  return uid === undefined && type === undefined
    ? undefined
    : {
        ...(type === undefined ? {} : { type }),
        ...(uid === undefined ? {} : { uid }),
      };
};

const panelQueryOf = (
  target: Record<string, unknown>,
  panel?: DatasourceRef
) => {
  const expr = exprOf(target);
  const datasource = datasourceOf(target.datasource) ?? panel;
  return {
    ...(datasource === undefined ? {} : { datasource }),
    ...(expr === undefined ? {} : { expr }),
    hidden: target.hide === true,
    model: target,
    refId: text(target.refId) ?? "A",
  };
};

const panelOf = (
  raw: typeof RawInner.Type,
  row: string | undefined
): Panel[] => {
  if (raw.id === undefined || raw.type === "row") {
    return [];
  }
  const datasource = datasourceOf(raw.datasource);
  const library = raw.libraryPanel;
  const description = text(raw.description);
  return [
    {
      ...(datasource === undefined ? {} : { datasource }),
      ...(description === undefined ? {} : { description }),
      id: raw.id,
      ...(library === undefined ? {} : { libraryPanel: library.uid }),
      queries: (raw.targets ?? []).map((target) =>
        panelQueryOf(target, datasource)
      ),
      ...(row === undefined ? {} : { row }),
      title: raw.title ?? library?.name ?? "",
      type: raw.type ?? "",
    },
  ];
};

/** Every panel of a dashboard, the ones in collapsed rows included, each with its row. */
const panelsOf = (panels: readonly (typeof RawPanel.Type)[]): Panel[] => {
  let row: string | undefined;
  return panels.flatMap((raw) => {
    if (raw.type === "row") {
      row = text(raw.title);
      return (raw.panels ?? []).flatMap((inner) => panelOf(inner, row));
    }
    return panelOf(raw, row);
  });
};

const variableText = (value: unknown): string | undefined => {
  const plain = Array.isArray(value)
    ? value.filter((one) => typeof one === "string").join(", ")
    : value;
  return text(plain);
};

const variableOf = (raw: typeof RawVariable.Type) => {
  const query = Predicate.hasProperty(raw.query, "query")
    ? text(raw.query.query)
    : text(raw.query);
  const current = Predicate.hasProperty(raw.current, "text")
    ? variableText(raw.current.text)
    : undefined;
  return {
    ...(current === undefined ? {} : { current }),
    name: raw.name,
    ...(query === undefined ? {} : { query }),
    type: raw.type,
  };
};

/** A dashboard as Grafana has it, with every panel on it. */
export const readDashboard = Effect.fnUntraced(function* readDashboard(
  account: string | undefined,
  uid: string
) {
  const { dashboard, meta } = yield* exactly({
    account,
    method: "GET",
    params: { uid },
    path: `/api/dashboards/uid/{uid}`,
  }).pipe(grafana.as(RawDashboard));
  const panels = [
    ...panelsOf(dashboard.panels ?? []),
    ...(dashboard.rows ?? []).flatMap((old) =>
      (old.panels ?? []).flatMap((inner) => panelOf(inner, text(old.title)))
    ),
  ];
  return { dashboard, meta, panels, title: dashboard.title };
});

export const getDashboardLive = implement(
  getDashboard,
  ({ account, panel, uid }) =>
    Effect.gen(function* getDashboardHandler() {
      const log = yield* EvlogLogger;
      const {
        dashboard,
        meta,
        panels: all,
      } = yield* readDashboard(account, uid);
      const panels =
        panel === undefined ? all : all.filter(({ id }) => id === panel);
      log.set({
        grafana: {
          dashboard: uid,
          panels: panels.length,
          version: dashboard.version,
        },
      });
      return yield* handedOver(getDashboard, {
        ...folderOf(meta.folderTitle, meta.folderUid),
        panels,
        tags: dashboard.tags ?? [],
        time: dashboard.time ?? { from: "now-6h", to: "now" },
        title: dashboard.title,
        uid: dashboard.uid,
        url: meta.url ?? `/d/${dashboard.uid}`,
        variables: (dashboard.templating?.list ?? []).map(variableOf),
        version: dashboard.version ?? 0,
      });
    })
);
