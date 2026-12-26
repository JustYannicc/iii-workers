// CI/CD variables set and deleted, once the person approved exactly this call. GitLab has one call
// to create a variable and another to change it, so it is read first: one that is masked or hidden
// holds a secret, which a function may neither write nor unmask, and whether a value is replaced
// has to be what the person read.
import { given } from "connect/service";
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  deleteVariable,
  MASKED_VALUE,
  NotOffered,
  setVariable,
  Variable,
} from "./contracts.ts";
import { heldTo } from "./held.ts";
import { below, change, get, projectAt, write } from "./requests.ts";
import { note, service } from "./service.ts";

const variableAt = (project: string, key: string) =>
  below(projectAt(project), "/variables/{key}", { key });

/** Fails for a value that would be a secret. */
const isNoSecret = (secret: boolean | undefined) =>
  secret === true ? Effect.fail(new NotOffered(MASKED_VALUE)) : Effect.void;

export const setVariableLive = implement(
  setVariable,
  ({ account, project, replaces, ...fields }) =>
    Effect.gen(function* set() {
      yield* isNoSecret(fields.masked);
      yield* requirePersonApproval(setVariable);
      yield* note({ project, replaces });
      const environment_scope = fields.environment_scope ?? "*";
      const query = { "filter[environment_scope]": environment_scope };
      const at = variableAt(project, fields.key);
      const existing = yield* get(account, at, Variable, query).pipe(
        Effect.catchTag("ServiceRefused", (refused) =>
          refused.status === 404 ? Effect.succeed(null) : Effect.fail(refused)
        )
      );
      yield* isNoSecret(existing?.masked === true || existing?.hidden === true);
      yield* heldTo(
        "variable",
        (existing !== null) === replaces,
        "other_state"
      );
      const body = given({ ...fields, environment_scope });
      if (existing === null) {
        return yield* write(
          account,
          "POST",
          below(projectAt(project), "/variables"),
          Variable,
          body
        );
      }
      const after = yield* change({
        account,
        body,
        method: "PUT",
        ...at,
        query,
      }).pipe(service.as(Variable));
      return { ...after, before: existing };
    })
);

export const deleteVariableLive = implement(
  deleteVariable,
  ({ account, environment_scope = "*", key, project }) =>
    Effect.gen(function* remove() {
      yield* requirePersonApproval(deleteVariable);
      yield* note({ project });
      const at = variableAt(project, key);
      // Always the one the person read: GitLab alone would pick whichever scope the key has.
      const query = { "filter[environment_scope]": environment_scope };
      const before = yield* get(account, at, Variable, query);
      yield* change({ account, method: "DELETE", ...at, query });
      return { before, deleted: true };
    })
);
