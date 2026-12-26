// A project under a new address, in the same place. Moving it to another group is not this.
import { UnexpectedAnswer } from "connect/service";
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { isSameAddress, isThere, leadsTo, nothingDone } from "./addresses.ts";
import { changeAddress, Project } from "./contracts.ts";
import { heldTo } from "./held.ts";
import { projectAt, reworded, write } from "./requests.ts";
import { note, service } from "./service.ts";

const NOT_MOVED =
  "GitLab did not change the address. It does not where the project's container images keep it from being renamed (a person deletes their tags first), or where GitLab keeps that name for itself.";
/** What GitLab answers a change with that it does not make. */
const INVALID = new Set([400, 422]);

export const changeAddressLive = implement(
  changeAddress,
  ({ leads_to_now, path, project, ...input }) =>
    Effect.gen(function* move() {
      yield* requirePersonApproval(changeAddress);
      yield* note({ project });
      // By its name from here on: the default account can be another one a moment later.
      const { account } = yield* service.find(input.account);
      const found = yield* isThere(account, project);
      const address = found.path_with_namespace.replace(/[^/]+$/u, path);
      const there = yield* leadsTo(account, address);
      // Its own old address leads to itself, and it can have that back.
      const other =
        there === undefined || isSameAddress(there, project)
          ? undefined
          : there;
      if (other !== undefined && isSameAddress(other, address)) {
        return yield* nothingDone(
          `${address} is another project already, and nothing was changed. Take another path.`
        );
      }
      yield* heldTo("project", other === leads_to_now, "other_state");
      // By its number: the address can be another project's a moment later, and is after this.
      const after = yield* write(
        account,
        "PUT",
        projectAt(String(found.id)),
        Project,
        { path }
      ).pipe(
        Effect.catchTag("ServiceRefused", (refused) =>
          Effect.fail(
            INVALID.has(refused.status) ? reworded(refused, NOT_MOVED) : refused
          )
        )
      );
      if (after.path_with_namespace !== address) {
        return yield* new UnexpectedAnswer({
          reason: `GitLab took the call, and shows the project at ${after.path_with_namespace}, not at ${address}: look at it before anything else`,
          service: "GitLab",
        });
      }
      return { ...after, address_before: found.path_with_namespace };
    })
);
