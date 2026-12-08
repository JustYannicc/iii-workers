/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Filters, as users.settings.filters keeps them.
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.filters
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import { createFilter, deleteFilter, listFilters } from "./filter-contracts.ts";
import { ME } from "./google.ts";
import { labelChanges } from "./modify.ts";
import { service } from "./service.ts";

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.filters#Filter
const GmailFilter = Schema.Struct({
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
type GmailFilter = typeof GmailFilter.Type;

const shaped = (filter: GmailFilter) => {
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

export const listFiltersLive = implement(listFilters, ({ account }) =>
  service.send({ account, method: "GET", path: PATH }).pipe(
    service.as(
      Schema.Struct({ filter: Schema.optionalKey(Schema.Array(GmailFilter)) })
    ),
    Effect.map((list) => ({ filters: (list.filter ?? []).map(shaped) }))
  )
);

export const createFilterLive = implement(createFilter, (input) =>
  Effect.gen(function* create() {
    const log = yield* EvlogLogger;
    const { add, remove } = yield* labelChanges({
      account: input.account,
      add_labels: input.add_labels,
      archive: input.archive,
      read: input.mark_read,
      remove_labels: input.remove_labels,
      starred: input.star,
    });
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
    return shaped(filter);
  })
);

export const deleteFilterLive = implement(deleteFilter, ({ account, id }) =>
  service
    .send({
      account,
      method: "DELETE",
      path: `${PATH}/${encodeURIComponent(id)}`,
    })
    .pipe(Effect.as({ id }))
);
