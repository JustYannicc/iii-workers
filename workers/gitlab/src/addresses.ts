// Where a project's address leads. GitLab leads the old address of one that was moved or renamed on to it,
// until another project takes that address, and then never again.
import { Effect, Schema } from "effect";

import { Project, ServiceRefused } from "./contracts.ts";
import { heldTo } from "./held.ts";
import { get, projectAt } from "./requests.ts";
import { API } from "./service.ts";
import { orNull } from "./through-groups.ts";

/** Whether two addresses are one: GitLab tells them apart by their letters alone. */
export const isSameAddress = (one: string, other: string) =>
  one.toLowerCase() === other.toLowerCase();

/**
 * The project an address leads to: one that is there, or one that was moved from it. Undefined where GitLab
 * has nothing, or nothing it shows.
 */
export const leadsTo = (account: string | undefined, address: string) =>
  orNull(
    account,
    projectAt(address),
    Schema.Struct({ path_with_namespace: Schema.String })
  ).pipe(Effect.map((found) => found?.path_with_namespace));

/** The project of exactly this address, not one that was moved from it. */
export const isThere = Effect.fnUntraced(function* isThere(
  account: string,
  address: string
) {
  const found = yield* get(account, projectAt(address), Project);
  yield* heldTo("project", isSameAddress(found.path_with_namespace, address));
  return found;
});

/** Whether a group the account can see has this address: a project cannot have it then. */
export const isGroup = (account: string, address: string) =>
  orNull(
    account,
    { params: { address }, path: `${API}/namespaces/{address}` },
    Schema.Struct({ full_path: Schema.String })
  ).pipe(
    Effect.map(
      (found) => found !== null && isSameAddress(found.full_path, address)
    )
  );

/** Nothing was sent, since something is in the way. */
export const nothingDone = (reason: string) =>
  new ServiceRefused({ reason, service: "GitLab", status: 409 });
