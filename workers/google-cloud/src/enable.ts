// Switching APIs on through Service Usage, as services::enable does it on a call and apis::ensure by
// itself: one request for one API, one atomic batchEnable for several, and the operation it starts.
import { Schema } from "effect";

import { OperationFields } from "./contracts.ts";
import { enabling } from "./service.ts";

/** An operation as Google answers it: `done` is left out while it is false. */
export const Operation = Schema.Struct({
  ...OperationFields,
  done: Schema.optionalKey(Schema.Boolean),
});

/** The most APIs one batchEnable takes. */
export const MOST_AT_ONCE = 20;

/** Starts switching on one to twenty APIs in a project, given by its number. */
export const startEnabling = (
  account: string | undefined,
  project: string,
  names: readonly string[]
) =>
  enabling
    .send({
      account,
      method: "POST",
      ...(names.length === 1
        ? {
            path: "/v1/projects/{project}/services/{service}:enable",
            params: { project, service: names[0] },
            body: {},
          }
        : {
            path: "/v1/projects/{project}/services:batchEnable",
            params: { project },
            body: { serviceIds: names },
          }),
    })
    .pipe(enabling.as(Operation));

/** How an operation `startEnabling` started stands. */
export const readEnabling = (account: string | undefined, name: string) =>
  enabling
    .send({ account, method: "GET", params: { name }, path: "/v1/{name*}" })
    .pipe(enabling.as(Operation));
