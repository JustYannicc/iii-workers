import { given } from "connect/service";
// Annotations: the notes on a Grafana's graphs, read and written.
import { Clock, Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { createAnnotation, listAnnotations } from "./contracts.ts";
import { readDashboard } from "./dashboards.ts";
import { handedOver } from "./handed-over.ts";
import { exactly, heldTo, notFound } from "./held.ts";
import { grafana } from "./service.ts";

const RawAnnotation = Schema.Struct({
  dashboardUID: Schema.optionalKey(Schema.NullOr(Schema.String)),
  id: Schema.Int,
  login: Schema.optionalKey(Schema.String),
  panelId: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  tags: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  // Left out when empty.
  text: Schema.optionalKey(Schema.String),
  time: Schema.Int,
  timeEnd: Schema.optionalKey(Schema.Int),
});

export const listAnnotationsLive = implement(listAnnotations, (input) =>
  Effect.gen(function* listAnnotationsHandler() {
    const log = yield* EvlogLogger;
    // Grafana filters by time only when both ends are above 0: one end alone is made whole.
    const bounded = input.from !== undefined || input.to !== undefined;
    const to = bounded
      ? (input.to ?? (yield* Clock.currentTimeMillis))
      : undefined;
    const from = bounded ? Math.max(1, input.from ?? 1) : undefined;
    const found = yield* grafana
      .send({
        account: input.account,
        method: "GET",
        path: "/api/annotations",
        query: {
          dashboardUID: input.dashboardUid,
          from,
          limit: input.limit ?? 100,
          panelId: input.panelId,
          tags: input.tag,
          to,
          type: "annotation",
        },
      })
      .pipe(grafana.as(Schema.Array(RawAnnotation)));
    log.set({ grafana: { annotations: found.length } });
    return yield* handedOver(listAnnotations, {
      more: found.length >= (input.limit ?? 100),
      oldest:
        found.length === 0 ? null : Math.min(...found.map(({ time }) => time)),
      annotations: found.map((raw) => ({
        ...(raw.dashboardUID === undefined ||
        raw.dashboardUID === null ||
        raw.dashboardUID === ""
          ? {}
          : { dashboardUid: raw.dashboardUID }),
        id: raw.id,
        ...(raw.login === undefined || raw.login === ""
          ? {}
          : { login: raw.login }),
        // Grafana says 0 for no panel and gives a moment the same end as its start.
        ...(raw.panelId === undefined ||
        raw.panelId === null ||
        raw.panelId === 0
          ? {}
          : { panelId: raw.panelId }),
        tags: raw.tags ?? [],
        text: raw.text ?? "",
        time: raw.time,
        ...(raw.timeEnd === undefined || raw.timeEnd === raw.time
          ? {}
          : { timeEnd: raw.timeEnd }),
      })),
    });
  })
);

/** The dashboard, and the panel on it, are called what the person read. */
const isPlace = Effect.fnUntraced(function* isPlace({
  account,
  dashboardTitle,
  dashboardUid: uid,
  panelId,
  panelTitle,
}: typeof createAnnotation.input.Type) {
  if (uid === undefined) {
    return;
  }
  const { panels, title } = yield* readDashboard(account, uid);
  yield* heldTo("dashboard", title === dashboardTitle);
  if (panelId !== undefined) {
    const panel = panels.find(({ id }) => id === panelId);
    yield* panel === undefined
      ? notFound("panel")
      : heldTo("panel", panel.title === panelTitle);
  }
});

export const createAnnotationLive = implement(createAnnotation, (input) =>
  Effect.gen(function* createAnnotationHandler() {
    yield* requirePersonApproval(createAnnotation);
    const log = yield* EvlogLogger;
    yield* isPlace(input);
    const time = input.time ?? (yield* Clock.currentTimeMillis);
    const { id } = yield* exactly({
      account: input.account,
      body: given({
        dashboardUID: input.dashboardUid,
        panelId: input.panelId,
        tags: input.tags,
        text: input.text,
        time,
        timeEnd: input.timeEnd,
      }),
      method: "POST",
      path: "/api/annotations",
    }).pipe(grafana.as(Schema.Struct({ id: Schema.Int })));
    log.set({ grafana: { annotation: id, dashboard: input.dashboardUid } });
    return { id };
  })
);
