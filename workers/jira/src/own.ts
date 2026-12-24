// What stays the person's own, and so runs without asking: watching an issue themselves, and the
// filters and dashboards only they see. private.ts first has Jira say that a thing is theirs alone;
// a change then answers what it replaced.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { orNone } from "./before.ts";
import {
  addOwnGadget,
  copyToOwnDashboard,
  createOwnDashboard,
  createOwnFilter,
  setOwnFilterColumns,
  startWatchingIssue,
  stopWatchingIssue,
  updateOwnDashboard,
  updateOwnFilter,
  updateOwnGadget,
} from "./contracts/own.ts";
import { ChoiceNotFound } from "./contracts/shared.ts";
import type { Site } from "./names/reads.ts";
import {
  madePrivate,
  me,
  ownDashboard,
  ownFilter,
  privateByDefault,
} from "./private.ts";
import { service } from "./service.ts";
import { API, below, siteOf } from "./site.ts";

/** The functions that do the same for what others see too, once the person approved it. */
const ASKS = {
  addGadget: "jira::api::add-gadget",
  copyDashboard: "jira::api::copy-dashboard",
  createDashboard: "jira::api::create-dashboard",
  createFilter: "jira::api::create-filter",
  setColumns: "jira::api::set-columns",
  updateDashboard: "jira::api::update-dashboard",
  updateFilter: "jira::api::update-filter",
  updateGadget: "jira::api::update-gadget",
};

/** Shared with nobody, said outright, so that no default decides it. */
const NOBODY = { editPermissions: [], sharePermissions: [] };

/** Whether the person watches the issue now; null when Jira does not say. */
const watches = (at: Site, key: string) =>
  at.send({ method: "GET", ...below(at.issue(key), "/watchers") }).pipe(
    service.as(
      Schema.Struct({
        isWatching: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
      })
    ),
    Effect.map(({ isWatching }) => isWatching ?? null)
  );

export const startWatchingIssueLive = implement(startWatchingIssue, (input) =>
  Effect.gen(function* startWatchingIssueHandler() {
    const at = yield* siteOf(input, { issue: input.key });
    const person = yield* me(at);
    const watching = yield* watches(at, input.key);
    yield* at.send({
      body: person,
      method: "POST",
      ...below(at.issue(input.key), "/watchers"),
    });
    return { before: { watching }, key: input.key, watching: true };
  })
);

export const stopWatchingIssueLive = implement(stopWatchingIssue, (input) =>
  Effect.gen(function* stopWatchingIssueHandler() {
    const at = yield* siteOf(input, { issue: input.key });
    const person = yield* me(at);
    const watching = yield* watches(at, input.key);
    yield* at.send({
      method: "DELETE",
      ...below(at.issue(input.key), "/watchers"),
      query: { accountId: person },
    });
    return { before: { watching }, key: input.key, watching: false };
  })
);

export const createOwnFilterLive = implement(createOwnFilter, (input) =>
  Effect.gen(function* createOwnFilterHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input);
    yield* privateByDefault(at, ASKS.createFilter);
    const made = yield* madePrivate(
      at,
      "filter",
      at.send({
        body: given({
          ...NOBODY,
          description: input.description,
          jql: input.jql,
          name: input.name,
        }),
        method: "POST",
        path: `${API}/filter`,
      })
    );
    log.set({ jira: { filter: made.id } });
    return made;
  })
);

export const updateOwnFilterLive = implement(updateOwnFilter, (input) =>
  Effect.gen(function* updateOwnFilterHandler() {
    const at = yield* siteOf(input, { filter: input.id });
    const now = yield* ownFilter(at, input.id, ASKS.updateFilter);
    yield* at.send({
      body: given({
        ...NOBODY,
        description: input.description ?? now.description ?? undefined,
        // Jira replaces the whole filter; its query goes back as it is.
        jql: now.jql,
        name: input.name ?? now.name,
      }),
      method: "PUT",
      params: { filter: input.id },
      path: `${API}/filter/{filter}`,
    });
    return {
      before: { description: now.description ?? null, name: now.name },
      id: input.id,
    };
  })
);

/** The columns a filter has of its own; Jira answers 404 when it has none. */
const columnsOf = (at: Site, id: string) =>
  orNone(
    at
      .send({
        method: "GET",
        params: { filter: id },
        path: `${API}/filter/{filter}/columns`,
      })
      .pipe(
        service.as(Schema.Array(Schema.Struct({ value: Schema.String }))),
        Effect.map((columns) => columns.map(({ value }) => value))
      )
  );

export const setOwnFilterColumnsLive = implement(setOwnFilterColumns, (input) =>
  Effect.gen(function* setOwnFilterColumnsHandler() {
    const at = yield* siteOf(input, { filter: input.id });
    yield* ownFilter(at, input.id, ASKS.setColumns);
    const columns = yield* columnsOf(at, input.id);
    yield* at.send({
      body: { columns: input.columns },
      method: "PUT",
      params: { filter: input.id },
      path: `${API}/filter/{filter}/columns`,
    });
    return { before: { columns }, id: input.id };
  })
);

export const createOwnDashboardLive = implement(createOwnDashboard, (input) =>
  Effect.gen(function* createOwnDashboardHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input);
    yield* privateByDefault(at, ASKS.createDashboard);
    const made = yield* madePrivate(
      at,
      "dashboard",
      at.send({
        body: given({
          ...NOBODY,
          description: input.description,
          name: input.name,
        }),
        method: "POST",
        path: `${API}/dashboard`,
      })
    );
    log.set({ jira: { dashboard: made.id } });
    return made;
  })
);

export const copyToOwnDashboardLive = implement(copyToOwnDashboard, (input) =>
  Effect.gen(function* copyToOwnDashboardHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { copied: input.id });
    yield* privateByDefault(at, ASKS.copyDashboard);
    const made = yield* madePrivate(
      at,
      "dashboard",
      at.send({
        body: given({
          ...NOBODY,
          description: input.description,
          name: input.name,
        }),
        method: "POST",
        params: { dashboard: input.id },
        path: `${API}/dashboard/{dashboard}/copy`,
      })
    );
    log.set({ jira: { dashboard: made.id } });
    return made;
  })
);

export const updateOwnDashboardLive = implement(updateOwnDashboard, (input) =>
  Effect.gen(function* updateOwnDashboardHandler() {
    const at = yield* siteOf(input, { dashboard: input.id });
    const now = yield* ownDashboard(at, input.id, ASKS.updateDashboard);
    yield* at.send({
      body: given({
        ...NOBODY,
        description: input.description ?? now.description ?? undefined,
        name: input.name ?? now.name,
      }),
      method: "PUT",
      params: { dashboard: input.id },
      path: `${API}/dashboard/{dashboard}`,
    });
    return {
      before: { description: now.description ?? null, name: now.name },
      id: input.id,
    };
  })
);

export const addOwnGadgetLive = implement(addOwnGadget, (input) =>
  Effect.gen(function* addOwnGadgetHandler() {
    const at = yield* siteOf(input, { dashboard: input.id });
    yield* ownDashboard(at, input.id, ASKS.addGadget);
    const { id } = yield* at
      .send({
        body: given({
          color: input.color,
          moduleKey: input.module_key,
          title: input.title,
          uri: input.uri,
        }),
        method: "POST",
        params: { dashboard: input.id },
        path: `${API}/dashboard/{dashboard}/gadget`,
      })
      .pipe(service.as(Schema.Struct({ id: Schema.Int })));
    return { gadget_id: String(id), id: input.id };
  })
);

const shown = Schema.optionalKey(Schema.NullOr(Schema.String));

export const updateOwnGadgetLive = implement(updateOwnGadget, (input) =>
  Effect.gen(function* updateOwnGadgetHandler() {
    const at = yield* siteOf(input, {
      dashboard: input.id,
      gadget: input.gadget_id,
    });
    yield* ownDashboard(at, input.id, ASKS.updateGadget);
    const { gadgets } = yield* at
      .send({
        method: "GET",
        params: { dashboard: input.id },
        path: `${API}/dashboard/{dashboard}/gadget`,
      })
      .pipe(
        service.as(
          Schema.Struct({
            gadgets: Schema.Array(
              Schema.Struct({ color: shown, id: Schema.Int, title: shown })
            ),
          })
        )
      );
    const now = gadgets.find(({ id }) => String(id) === input.gadget_id);
    if (now === undefined) {
      return yield* new ChoiceNotFound({
        available: gadgets.map(({ id }) => String(id)),
        given: input.gadget_id,
        what: "gadget on that dashboard",
      });
    }
    yield* at.send({
      // Atlassian does not say that what is left out stays, so it goes along as it is.
      body: given({
        color: input.color ?? now.color ?? undefined,
        title: input.title ?? now.title ?? undefined,
      }),
      method: "PUT",
      params: { dashboard: input.id, gadget: input.gadget_id },
      path: `${API}/dashboard/{dashboard}/gadget/{gadget}`,
    });
    return {
      before: { color: now.color ?? null, title: now.title ?? null },
      gadget_id: input.gadget_id,
      id: input.id,
    };
  })
);

export const ownThings = [
  startWatchingIssueLive,
  stopWatchingIssueLive,
  createOwnFilterLive,
  updateOwnFilterLive,
  setOwnFilterColumnsLive,
  createOwnDashboardLive,
  copyToOwnDashboardLive,
  updateOwnDashboardLive,
  addOwnGadgetLive,
  updateOwnGadgetLive,
] as const;
