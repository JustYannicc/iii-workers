// A project under a new address, in the same place. Moving it to another group is not this.
import { given, UnexpectedAnswer } from "connect/service";
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { isGroup, isSameAddress, leadsTo, nothingDone } from "./addresses.ts";
import { changeAddress, Project } from "./contracts.ts";
import { heldTo } from "./held.ts";
import { get, projectAt, reworded, write } from "./requests.ts";
import { note, service } from "./service.ts";
import { orLook } from "./unsure.ts";

const NOT_MOVED =
  "GitLab did not change the address. Most likely something this account cannot see has it, such as another project or a group: try another path. GitLab also refuses a name it keeps for itself, and a project whose container images it cannot rename. A person sees which it is in GitLab, under Settings, General, Advanced.";
/** What GitLab answers a change with that it does not make. */
const INVALID = new Set([400, 422]);
const HALF =
  "GitLab did not say that it finished. It renames the project first and its container images after, so look whether those are there under the new address.";

export const changeAddressLive = implement(
  changeAddress,
  ({ leads_to_now, path, project, ...input }) =>
    Effect.gen(function* move() {
      yield* requirePersonApproval(changeAddress);
      yield* note({ project });
      // By its name from here on: the default account can be another one a moment later.
      const { account } = yield* service.find(input.account);
      const found = yield* get(account, projectAt(project), Project);
      const address = found.path_with_namespace.replace(/[^/]+$/u, path);
      if (found.path_with_namespace === address) {
        return yield* nothingDone(
          `The project is at ${address} already, and nothing was sent now.`
        );
      }
      yield* heldTo(
        "project",
        isSameAddress(found.path_with_namespace, project)
      );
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
      if (yield* isGroup(account, address)) {
        return yield* nothingDone(
          `${address} is a group, and nothing was changed. Take another path.`
        );
      }
      yield* heldTo("project", other === leads_to_now, "other_state");
      // By its number: the address can be another project's a moment later, and is after this.
      const at = projectAt(String(found.id));
      const { has: after, isAnswered } = yield* orLook(
        write(account, "PUT", at, Project, { path }).pipe(
          Effect.catchTag("ServiceRefused", (refused) =>
            Effect.fail(
              INVALID.has(refused.status)
                ? reworded(refused, NOT_MOVED)
                : refused
            )
          )
        ),
        get(account, at, Project),
        `the address of project ${found.id}`
      );
      if (after.path_with_namespace !== address) {
        return yield* new UnexpectedAnswer({
          reason: `GitLab shows the project at ${after.path_with_namespace}, not at ${address}${isAnswered ? "" : ", and may still be at it"}: look at it before anything else`,
          service: "GitLab",
        });
      }
      return {
        ...after,
        address_before: found.path_with_namespace,
        ...given({ look_at: isAnswered ? undefined : HALF }),
      };
    })
);
