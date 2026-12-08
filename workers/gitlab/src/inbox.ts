import { given } from "connect/service";
// To-dos, activity and CI/CD variables. A variable's value is never read: connect blanks it in
// every answer, and the output has no place for it.
import { Effect, Schema } from "effect";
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
import { get, pageOf, projectPath, write } from "./requests.ts";
import { API, note, service } from "./service.ts";

export const listTodosLive = implement(
  listTodos,
  ({ account, state, ...paging }) =>
    Effect.gen(function* todos() {
      const page = yield* pageOf(paging);
      const found = yield* get(account, `${API}/todos`, Schema.Array(Todo), {
        state: state ?? "pending",
        ...page,
      });
      yield* note({ found: found.length });
      return { todos: found };
    })
);

export const doneTodoLive = implement(doneTodo, ({ account, id }) =>
  note({ todo: id ?? "all" }).pipe(
    Effect.andThen(
      service.send({
        account,
        method: "POST",
        path:
          id === undefined
            ? `${API}/todos/mark_as_done`
            : `${API}/todos/${id}/mark_as_done`,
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
          ? `${API}/events`
          : `${projectPath(project)}/events`;
      return {
        events: yield* get(account, path, Schema.Array(Event), {
          after,
          ...page,
        }),
      };
    })
);

export const listVariablesLive = implement(
  listVariables,
  ({ account, project, ...paging }) =>
    Effect.gen(function* variables() {
      yield* note({ project });
      const page = yield* pageOf(paging);
      return {
        variables: yield* get(
          account,
          `${projectPath(project)}/variables`,
          Schema.Array(Variable),
          page
        ),
      };
    })
);

const variablePath = (project: string, key: string) =>
  `${projectPath(project)}/variables/${encodeURIComponent(key)}`;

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
      const at = variablePath(project, fields.key);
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
          `${projectPath(project)}/variables`,
          Variable,
          body
        );
      }
      return yield* service
        .send({ account, body, method: "PUT", path: at, query })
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
          path: variablePath(project, key),
          query:
            environment_scope === undefined
              ? undefined
              : { "filter[environment_scope]": environment_scope },
        })
      ),
      Effect.as({ deleted: true })
    )
);
