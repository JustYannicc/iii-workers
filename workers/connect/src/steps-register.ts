// Registering a service whose worker signs its accounts in itself, step by step (`auth.type:
// "worker_steps"`). The description holds its id, its name and that auth, and nothing else: no API
// connect would send to, no address a person would be sent to, no identity, site, suite, delivery
// or input, so it cannot hand connect anything to hold. Its steps are the registering worker's own,
// built from that worker's name when connect calls them. Only a worker named for the id (or the one
// whoever runs the engine pins for it) may register one, the id is that worker's for good
// (`claim`), and an id is either this kind or one connect signs in, never both.
import { Effect, Option, Schema } from "effect";
import { callerName, CurrentInvocation } from "iii-effect";

import { membersOf, publicUrl, services, signInUrl } from "./accounts.ts";
import type { StepsDescription } from "./contracts.ts";
import { serviceRejected } from "./failures.ts";
import { takesOwn } from "./own-services.ts";
import { NAME_PATTERN } from "./said-spec.ts";
import { knowService, nameOf, say } from "./said.ts";
import type { Said } from "./said.ts";
import { claim, namedFor, PinnedOwners } from "./service-owners.ts";
import { stepServices } from "./steps-records.ts";

/** The keys a worker_steps description may hold, and the keys its auth may hold. */
const DESCRIPTION_KEYS: ReadonlySet<string> = new Set(["auth", "id", "name"]);
const AUTH_KEYS: ReadonlySet<string> = new Set(["accounts", "kept", "type"]);

/** What the engine itself puts beside what a worker sent, such as `_caller_worker_id`. */
const fromEngine = (key: string) => key.startsWith("_caller_");

/** What was sent, read as an object of anything: only its keys are looked at. */
const keyed = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Unknown)
);

/** The keys a description was sent with, at its top and in its auth. */
interface SentKeys {
  readonly top: readonly string[];
  readonly auth: readonly string[];
}

/**
 * Why a worker_steps description cannot be taken, judged on the keys it was sent with (as the
 * call arrived, before decoding dropped anything): anything beyond the id, the name and
 * `{ type, kept, accounts }` is refused rather than dropped, so a worker learns at once that connect holds
 * none of it.
 */
export const whyNotSteps = (
  given: StepsDescription,
  sent: SentKeys
): Said | undefined => {
  if (!NAME_PATTERN.test(given.name)) {
    return say("services.bad-name");
  }
  if (takesOwn(given)) {
    return say("services.own");
  }
  if (sent.top.some((key) => !DESCRIPTION_KEYS.has(key) && !fromEngine(key))) {
    return say("steps.description-only");
  }
  return sent.auth.some((key) => !AUTH_KEYS.has(key))
    ? say("steps.auth-only")
    : undefined;
};

/** Registers a worker_steps service for the calling worker. */
export const registerSteps = (given: StepsDescription) =>
  Effect.gen(function* registerStepsService() {
    const invocation = yield* CurrentInvocation;
    // As sent, where the engine handed it over; else as decoded, which holds every key it kept.
    const sent = Option.getOrUndefined(keyed(invocation?.payload));
    const sentAuth = Option.getOrUndefined(keyed(sent?.auth));
    const why = whyNotSteps(given, {
      auth: Object.keys(sentAuth ?? given.auth),
      top: Object.keys(sent ?? given),
    });
    if (why !== undefined) {
      return yield* serviceRejected(why);
    }
    const caller = yield* callerName;
    if (caller === undefined) {
      return yield* serviceRejected(say("steps.no-worker"));
    }
    const pinned = (yield* PinnedOwners)[given.id];
    if (
      pinned === undefined ? !namedFor(caller, given.id) : pinned !== caller
    ) {
      return yield* serviceRejected(
        say("steps.worker-named", { service: nameOf(given) })
      );
    }
    // A suite can have members without a service at its id. A steps service
    // registered before that suite formed can still renew its registration.
    if (
      Option.isSome(yield* services.get(given.id)) ||
      (Option.isNone(yield* stepServices.get(given.id)) &&
        (yield* membersOf(given.id)).length > 0)
    ) {
      return yield* serviceRejected(
        say("steps.kind-taken", { service: nameOf(given) })
      );
    }
    yield* claim(given.id, nameOf(given));
    yield* stepServices.set(given.id, {
      accounts: given.auth.accounts ?? "several",
      id: given.id,
      kept: "on_machine",
      name: given.name,
      worker: caller,
    });
    knowService(given);
    return {
      service: given.id,
      sign_in_url: signInUrl(yield* publicUrl, given.id),
    };
  });

/** Why a service connect signs in cannot take this id: its worker's steps sign it in already. */
export const whyStepsHold = (id: string) =>
  stepServices
    .get(id)
    .pipe(
      Effect.map((found) =>
        Option.isSome(found)
          ? Option.some(
              say("steps.kind-steps", { service: nameOf(found.value) })
            )
          : Option.none<Said>()
      )
    );
