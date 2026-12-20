import { given } from "connect/service";
// To-dos, activity and CI/CD variables. A variable's value is never read: connect blanks it in
// every answer, and the output has no place for it.
import { Effect } from "effect";
import { implement } from "iii-effect";

import {
  deleteVariable,
  doneTodo,
  Event,
  listEvents,
  listTodos,
  listVariables,
  MASKED_VALUE,
  NotOffered,
  setVariable,
  Todo,
  Variable,
} from "./contracts.ts";
import {
  below,
  fixedAt,
  get,
  getPage,
  pageOf,
  projectAt,
  write,
} from "./requests.ts";
import { API, note, service } from "./service.ts";

export const listTodosLive = implement(
  listTodos,
  ({ account, state, ...paging }) =>
    Effect.gen(function* todos() {
      const page = yield* pageOf(paging);
      const found = yield* getPage(account, fixedAt(`${API}/todos`), Todo, {
        state: state ?? "pending",
        ...page,
      });
      yield* note({ found: found.items.length });
      return { next_page: found.next_page, todos: found.items };
    })
);

export const doneTodoLive = implement(doneTodo, ({ account, id }) =>
  note({ todo: id ?? "all" }).pipe(
    Effect.andThen(
      service.send({
        account,
        method: "POST",
        ...(id === undefined
          ? fixedAt(`${API}/todos/mark_as_done`)
          : { params: { id }, path: `${API}/todos/{id}/mark_as_done` }),
      })
    ),
    Effect.as({ done: true })
  )
);

export const listEventsLive = implement(
  listEvents,
  ({ account, after, project, ...paging }) =>
    Effect.gen(function* events() {
      yield* note({ project });
      const page = yield* pageOf(paging);
      const path =
        project === undefined
          ? fixedAt(`${API}/events`)
          : below(projectAt(project), "/events");
      const found = yield* getPage(account, path, Event, {
        after,
        ...page,
      });
      return { events: found.items, next_page: found.next_page };
    })
);

export const listVariablesLive = implement(
  listVariables,
  ({ account, project, ...paging }) =>
    Effect.gen(function* variables() {
      yield* note({ project });
      const page = yield* pageOf(paging);
      const found = yield* getPage(
        account,
        below(projectAt(project), "/variables"),
        Variable,
        page
      );
      return { next_page: found.next_page, variables: found.items };
    })
);

const variableAt = (project: string, key: string) =>
  below(projectAt(project), "/variables/{key}", { key });

// GitLab has one call to create and another to change. The variable is read first: one that is
// masked or hidden holds a secret, which a function may neither write nor unmask.
export const setVariableLive = implement(
  setVariable,
  ({ account, project, ...fields }) =>
    Effect.gen(function* set() {
      yield* note({ key: fields.key, project });
      if (fields.masked === true) {
        return yield* new NotOffered(MASKED_VALUE);
      }
      const environment_scope = fields.environment_scope ?? "*";
      const query = { "filter[environment_scope]": environment_scope };
      const at = variableAt(project, fields.key);
      const existing = yield* get(account, at, Variable, query).pipe(
        Effect.map((found) => found as typeof Variable.Type | undefined),
        Effect.catchTag("ServiceRefused", (refused) =>
          refused.status === 404
            ? Effect.succeed(undefined)
            : Effect.fail(refused)
        )
      );
      if (existing?.masked === true || existing?.hidden === true) {
        return yield* new NotOffered(MASKED_VALUE);
      }
      const body = given({ ...fields, environment_scope });
      if (existing === undefined) {
        return yield* write(
          account,
          "POST",
          below(projectAt(project), "/variables"),
          Variable,
          body
        );
      }
      return yield* service
        .send({ account, body, method: "PUT", ...at, query })
        .pipe(service.as(Variable));
    })
);

export const deleteVariableLive = implement(
  deleteVariable,
  ({ account, environment_scope, key, project }) =>
    note({ key, project }).pipe(
      Effect.andThen(
        service.send({
          account,
          method: "DELETE",
          ...variableAt(project, key),
          query:
            environment_scope === undefined
              ? undefined
              : { "filter[environment_scope]": environment_scope },
        })
      ),
      Effect.as({ deleted: true })
    )
);
