/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Filters, as users.settings.filters keeps them.
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.filters
import { given } from "connect/service";
import { byRoute, onItsWay } from "connect/tools";
import { Effect, Equal, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { heldTo, leftTo } from "./asks.ts";
import {
  createAnyFilter,
  deleteForwardingFilter,
  describeCreateAnyFilter,
  describeDeleteForwardingFilter,
} from "./filter-asks-contracts.ts";
import { createFilter, deleteFilter, listFilters } from "./filter-contracts.ts";
import { createFilterLine, deleteFilterLine } from "./filter-lines.ts";
import { filtersByTools } from "./filters-by-tools.ts";
import { ME } from "./google.ts";
import { labelsOf } from "./labels.ts";
import { labelChanges, SPAM } from "./modify.ts";
import { service } from "./service.ts";
import { describing, takesAll } from "./takes.ts";

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.filters#Filter
export const GmailFilter = Schema.Struct({
  action: Schema.optionalKey(
    Schema.Struct({
      addLabelIds: Schema.optionalKey(Schema.Array(Schema.String)),
      forward: Schema.optionalKey(Schema.String),
      removeLabelIds: Schema.optionalKey(Schema.Array(Schema.String)),
    })
  ),
  criteria: Schema.optionalKey(
    Schema.Struct({
      excludeChats: Schema.optionalKey(Schema.Boolean),
      from: Schema.optionalKey(Schema.String),
      hasAttachment: Schema.optionalKey(Schema.Boolean),
      negatedQuery: Schema.optionalKey(Schema.String),
      query: Schema.optionalKey(Schema.String),
      size: Schema.optionalKey(Schema.Int),
      sizeComparison: Schema.optionalKey(Schema.String),
      subject: Schema.optionalKey(Schema.String),
      to: Schema.optionalKey(Schema.String),
    })
  ),
  id: Schema.String,
});
export type GmailFilter = typeof GmailFilter.Type;

const asListed = (filter: GmailFilter) => {
  const criteria = filter.criteria ?? {};
  return {
    add_label_ids: filter.action?.addLabelIds ?? [],
    criteria: {
      exclude_chats: criteria.excludeChats ?? null,
      from: criteria.from ?? null,
      has_attachment: criteria.hasAttachment ?? null,
      negated_query: criteria.negatedQuery ?? null,
      query: criteria.query ?? null,
      size: criteria.size ?? null,
      size_comparison: criteria.sizeComparison ?? null,
      subject: criteria.subject ?? null,
      to: criteria.to ?? null,
    },
    forward: filter.action?.forward ?? null,
    id: filter.id,
    remove_label_ids: filter.action?.removeLabelIds ?? [],
  };
};

const PATH = `${ME}/settings/filters`;

/** The account's filters as Gmail keeps them. */
export const filtersOf = (account: string | undefined) =>
  service.send({ account, method: "GET", path: PATH }).pipe(
    service.as(
      Schema.Struct({ filter: Schema.optionalKey(Schema.Array(GmailFilter)) })
    ),
    Effect.map((list) => list.filter ?? [])
  );

export const listFiltersLive = implement(listFilters, ({ account }) =>
  byRoute({
    api: () =>
      filtersOf(account).pipe(
        Effect.map((filters) => ({ filters: filters.map(asListed) }))
      ),
    tools: () =>
      filtersByTools(account).pipe(
        Effect.map((filters) => ({
          filters: filters.map(asListed),
          incomplete: true as const,
        }))
      ),
  }).pipe(onItsWay(service, account))
);

const TRASH = "TRASH";

/** The labels a filter puts on and takes off, by id. */
const labelsFor = (input: typeof createFilter.input.Type, by: "any" | "name") =>
  labelChanges(
    {
      account: input.account,
      add_labels: input.add_labels,
      archive: input.archive,
      read: input.mark_read,
      remove_labels: input.remove_labels,
      starred: input.star,
    },
    by
  );

const addFilter = Effect.fnUntraced(function* addFilter(
  input: typeof createFilter.input.Type,
  { add, remove }: { readonly add: string[]; readonly remove: string[] }
) {
  const log = yield* EvlogLogger;
  const filter = yield* service
    .send({
      account: input.account,
      body: {
        action: given({
          addLabelIds: add,
          forward: input.forward,
          removeLabelIds: remove,
        }),
        criteria: given({
          excludeChats: input.exclude_chats,
          from: input.from,
          hasAttachment: input.has_attachment,
          negatedQuery: input.negated_query,
          query: input.query,
          size: input.size,
          sizeComparison: input.size_comparison,
          subject: input.subject,
          to: input.to,
        }),
      },
      method: "POST",
      path: PATH,
    })
    .pipe(service.as(GmailFilter));
  log.set({ gmail: { filter_id: filter.id } });
  return asListed(filter);
});

export const createFilterLive = implement(createFilter, (input) =>
  Effect.gen(function* create() {
    yield* takesAll(createFilter, input);
    yield* leftTo(createAnyFilter, "forwards", input.forward !== undefined);
    const labels = yield* labelsFor(input, "any");
    yield* leftTo(createAnyFilter, "bins", labels.add.includes(TRASH));
    yield* leftTo(createAnyFilter, "spam", labels.add.includes(SPAM));
    return yield* addFilter(input, labels);
  })
);

export const createAnyFilterLive = implement(createAnyFilter, (input) =>
  Effect.gen(function* createAny() {
    yield* requirePersonApproval(createAnyFilter);
    yield* takesAll(createAnyFilter, input);
    return yield* addFilter(input, yield* labelsFor(input, "name"));
  })
);

const readFilter = (account: string | undefined, id: string) =>
  service
    .send({ account, method: "GET", params: { id }, path: `${PATH}/{id}` })
    .pipe(service.as(GmailFilter));

const removeFilter = (
  account: string | undefined,
  id: string,
  filter: GmailFilter
) =>
  service
    .send({
      account,
      method: "DELETE",
      params: { id },
      path: `${PATH}/{id}`,
    })
    .pipe(Effect.as({ before: asListed(filter), id }));

export const deleteFilterLive = implement(deleteFilter, (input) =>
  Effect.gen(function* remove() {
    yield* takesAll(deleteFilter, input);
    const { account, id } = input;
    const filter = yield* readFilter(account, id);
    // A filter always does something: an answer without its action does not say it forwards none.
    yield* leftTo(
      deleteForwardingFilter,
      "forwards",
      filter.action === undefined || filter.action.forward !== undefined
    );
    return yield* removeFilter(account, id, filter);
  })
);

export const deleteForwardingFilterLive = implement(
  deleteForwardingFilter,
  (input) =>
    Effect.gen(function* removeForwarding() {
      yield* requirePersonApproval(deleteForwardingFilter);
      yield* takesAll(deleteForwardingFilter, input);
      const { account, add_labels, criteria, forward, id, remove_labels } =
        input;
      const filter = yield* readFilter(account, id);
      const labels = yield* labelsOf(account);
      const now = asListed(filter);
      const named = (ids: readonly string[]) =>
        ids.map((each) => labels.find((label) => label.id === each)?.name);
      yield* heldTo(
        "other_filter",
        Equal.equals(
          {
            add: named(now.add_label_ids),
            criteria: now.criteria,
            forward: now.forward,
            remove: named(now.remove_label_ids),
          },
          { add: add_labels, criteria, forward, remove: remove_labels }
        )
      );
      return yield* removeFilter(account, id, filter);
    })
);

export const filterFunctions = [
  listFiltersLive,
  createFilterLive,
  createAnyFilterLive,
  describing(describeCreateAnyFilter, createFilterLine),
  deleteFilterLive,
  deleteForwardingFilterLive,
  describing(describeDeleteForwardingFilter, deleteFilterLine),
] as const;
