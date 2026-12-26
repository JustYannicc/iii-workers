// To-dos, activity and CI/CD variables. A variable's value is never read: connect blanks it in
// every answer, and the output has no place for it. Setting and deleting one is in
// variable-changes.ts.
import { Effect } from "effect";
import { implement } from "iii-effect";

import {
  doneTodo,
  Event,
  listEvents,
  listTodos,
  listVariables,
  Todo,
  Variable,
} from "./contracts.ts";
import {
  below,
  change,
  fixedAt,
  getPage,
  pageOf,
  projectAt,
} from "./requests.ts";
import { API, note } from "./service.ts";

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
  note({ todo: id }).pipe(
    Effect.andThen(
      change({
        account,
        method: "POST",
        params: { id },
        path: `${API}/todos/{id}/mark_as_done`,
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
