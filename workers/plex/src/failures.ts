// Connect's failures in the watching layer's words, so a viewer over every service reads one
// shape: who must act (a sign-in link), what was refused, what could not be reached.
import { Effect } from "effect";
import { providerFailures, ServiceFailed } from "watching/backend";

/** Every failure of a provider handler as the layer reads it: connect's mapped to ServiceFailed. */
export const watchingFailures = providerFailures("plex");

/** Plex ids are digits on a server and 24 hex digits on plex.tv; anything else never reaches a path. */
export const plexId = (id: string) =>
  /^[A-Za-z0-9]{1,64}$/u.test(id)
    ? Effect.succeed(id)
    : Effect.fail(
        new ServiceFailed({
          code: "refused",
          reason: `${JSON.stringify(id)} is not a Plex id.`,
          service: "plex",
        })
      );
