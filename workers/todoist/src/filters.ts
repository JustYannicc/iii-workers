// Saved filters. Todoist reads and writes them on its sync endpoint alone (only a deletion has a
// path of its own): a write is a command with an id of ours, and the answer, always a 200, says
// under that id whether Todoist did it.
import { randomUUID } from "node:crypto";

import {
  given,
  ServiceRefused,
  statusMeant,
  UnexpectedAnswer,
} from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription } from "person-approval";

import { heldTo, was } from "./approved.ts";
import {
  createFilter,
  deleteFilter,
  describeDeleteFilter,
  Filter,
  listFilters,
  updateFilter,
} from "./contracts.ts";
import { NotWhatWasApproved } from "./fields.ts";
import { todoist } from "./service.ts";
import { fitted, quoted } from "./words.ts";

const FiltersAnswer = Schema.Struct({
  filters: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        ...Filter.fields,
        is_deleted: Schema.optionalKey(Schema.Boolean),
      })
    )
  ),
});

const CommandAnswer = Schema.Struct({
  sync_status: Schema.Record(
    Schema.String,
    Schema.Union([
      Schema.Literal("ok"),
      Schema.Struct({ http_code: Schema.optionalKey(Schema.Int) }),
    ])
  ),
  temp_id_mapping: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.String)
  ),
});

/** A command Todoist refused without saying the status it stands for: the request was wrong. */
const BAD_REQUEST = 400;

const unread = (reason: string) =>
  new UnexpectedAnswer({ reason, service: "Todoist" });

type Fields = Omit<typeof updateFilter.input.Type, "account" | "id">;

/** A filter made or changed, as the sync endpoint takes it. */
type FilterCommand =
  | {
      readonly args: Fields;
      readonly temp_id: string;
      readonly type: "filter_add";
    }
  | {
      readonly args: Fields & { readonly id: string };
      readonly type: "filter_update";
    };

/** Sends one command and hands back the ids Todoist gave what it made, or its refusal. */
const command = Effect.fnUntraced(function* command(
  account: string | undefined,
  one: FilterCommand
) {
  const uuid = randomUUID();
  const answer = yield* todoist
    .send({
      account,
      body: { commands: [{ ...one, uuid }] },
      method: "POST",
      path: "/api/v1/sync",
    })
    .pipe(todoist.as(CommandAnswer));
  const status = answer.sync_status[uuid];
  if (status === undefined) {
    return yield* unread("Todoist did not say what became of the command.");
  }
  if (status !== "ok") {
    const code = status.http_code ?? BAD_REQUEST;
    return yield* new ServiceRefused({
      reason: statusMeant(code),
      service: "Todoist",
      status: code,
    });
  }
  return answer.temp_id_mapping ?? {};
});

/** Every saved filter: Todoist reads none by itself. */
const readFilters = (account: string | undefined) =>
  todoist
    .send({
      account,
      body: { resource_types: ["filters"], sync_token: "*" },
      method: "POST",
      path: "/api/v1/sync",
      reads: true,
    })
    .pipe(
      todoist.as(FiltersAnswer),
      Effect.map(({ filters = [] }) =>
        filters.flatMap(({ is_deleted, ...filter }) =>
          is_deleted === true ? [] : [filter]
        )
      )
    );

/** One saved filter; without it there, nothing is changed. */
const filterAt = Effect.fnUntraced(function* filterAt(
  account: string | undefined,
  id: string
) {
  const filters = yield* readFilters(account);
  return (
    filters.find((filter) => filter.id === id) ??
    (yield* new NotWhatWasApproved({ id, reason: "not_there", what: "filter" }))
  );
});

export const listFiltersLive = implement(listFilters, ({ account }) =>
  readFilters(account).pipe(Effect.map((filters) => ({ filters })))
);

export const createFilterLive = implement(
  createFilter,
  ({ account, ...fields }) =>
    Effect.gen(function* creating() {
      const log = yield* EvlogLogger;
      const temporary = randomUUID();
      const made = yield* command(account, {
        args: fields,
        temp_id: temporary,
        type: "filter_add",
      });
      const id = made[temporary];
      if (id === undefined) {
        return yield* unread("Todoist did not say which filter it made.");
      }
      log.set({ todoist: { filter: id } });
      return { id };
    })
);

export const updateFilterLive = implement(
  updateFilter,
  ({ account, id, ...fields }) =>
    Effect.gen(function* updating() {
      const now = yield* filterAt(account, id);
      yield* command(account, {
        args: { ...fields, id },
        type: "filter_update",
      });
      return {
        before: given({
          color: was(fields, "color", now.color),
          description: was(fields, "description", now.description ?? ""),
          is_favorite: was(fields, "is_favorite", now.is_favorite),
          name: was(fields, "name", now.name),
          query: was(fields, "query", now.query),
        }),
        id,
      };
    })
);

export const deleteFilterLive = implement(
  deleteFilter,
  ({ account, id, name_now }) =>
    Effect.gen(function* deleting() {
      const { name } = yield* filterAt(account, id);
      yield* heldTo("filter", id, name === name_now);
      yield* todoist.send({
        account,
        method: "DELETE",
        params: { filter: id },
        path: "/api/v1/filters/{filter}",
      });
      return { id };
    })
);

/** What the person reads where the deployment asks before a deletion. */
export const describeDeleteFilterLive = implementDescription(
  describeDeleteFilter,
  ({ account, id, name_now }: typeof deleteFilter.input.Type) =>
    fitted(
      (most) =>
        `Delete your saved Todoist filter ${quoted(name_now, most)} for good; the tasks it showed stay`,
      account,
      id
    )
);

export const filtersLive = [
  listFiltersLive,
  createFilterLive,
  updateFilterLive,
  deleteFilterLive,
  describeDeleteFilterLive,
] as const;
