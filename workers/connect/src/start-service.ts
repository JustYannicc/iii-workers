// A service that cannot be connected yet says so before a start reads an account, asks a
// browser, spends a consent or touches a key. Ordinary reads of the service stay available.
import { Effect } from "effect";

import { findService } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { signInFailed } from "./failures.ts";
import { nameOf, say } from "./said.ts";

/** Also applies when one sign-in would turn on several members of the suite. */
export const canConnect = (service: Service) =>
  service.connecting?.not_yet === undefined;

export const notYet = (service: Service) =>
  canConnect(service)
    ? undefined
    : say("connecting.not-yet", { waiting: nameOf(service) });

export const mayStart = (service: Service) => {
  const reason = notYet(service);
  return reason === undefined
    ? Effect.void
    : Effect.fail(signInFailed("not_set_up", reason));
};

export const findForStart = (id: string) =>
  findService(id).pipe(Effect.tap(mayStart));
