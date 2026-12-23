// A service whoever runs the engine declared with deliver_on_allow is used only through the copy
// the person allows for its reader: no door of connect's sends with its accounts' credentials or
// hands them out (connect::request, connect::request-secret, auth::get_token, a delivery), for any
// caller, its reader included. So is GitHub signed in to with gh: its token acts as the person
// everywhere, and only its declared copy and the socket whoever runs the engine set up
// (github-socket.ts) hand it on. Connect itself still checks and renews the accounts. The whole
// suite is held so: its accounts are one sign-in, whichever of its services a caller names.
import { Effect } from "effect";

import { suiteOf } from "./accounts.ts";
import { isGitHubCli } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { Declared, declaredOwners } from "./declared-entries.ts";
import { requestRefused } from "./failures.ts";
import { nameOf, say } from "./said.ts";

/** A suite shares a sign-in. Naming another member must give the same answer. */
export const usedOnlyThroughCopy = Effect.fnUntraced(
  function* usedOnlyThroughCopy(service: Service) {
    const suite = suiteOf(service);
    const { entries, file, outcomes } = yield* Declared;
    if (
      entries.some(
        ({ entry }) =>
          entry !== undefined &&
          (entry.deliver_on_allow !== undefined ||
            isGitHubCli(entry.description)) &&
          (entry.description.id === service.id ||
            suiteOf(entry.description) === suite)
      )
    ) {
      return true;
    }
    // A clean file decides without another state read on every request. A missing file or a
    // refused entry keeps the last accepted restriction until its declaration is released.
    if (
      file === "read" &&
      entries.every(
        ({ index }) =>
          outcomes.has(index) && outcomes.get(index)?.reason === undefined
      )
    ) {
      return false;
    }
    return (yield* declaredOwners.list).some(
      (owner) =>
        owner.copy_only !== undefined &&
        (owner.service === service.id || owner.copy_only === suite)
    );
  }
);

export const copyOnlyRefusal = (service: Service) =>
  requestRefused(say("declared.copy-only", { service: nameOf(service) }));
