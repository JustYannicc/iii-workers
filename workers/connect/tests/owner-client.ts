// A client of its own (client_credentials) whose tokens only its service's own worker gets
// (auth.read_by: owner), at the stand-in service on this machine: the description, its owner and
// the other callers, and a world with its client linked as main by its owner.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { CurrentInvocation } from "iii-effect";
import type { Invocation } from "iii-effect";
import { onTestFinished } from "vitest";

import { services } from "../src/accounts.ts";
import type { Service } from "../src/contracts.ts";
import { link } from "../src/keys.ts";
import { claim } from "../src/service-owners.ts";
import { makeWorld, open } from "./harness.ts";
import type { WorldOptions } from "./harness.ts";
import { startProvider } from "./provider.ts";

export const provider = await startProvider();
const base = provider.service.api.base_url;

/** The client's id and secret: neither may appear in anything its owner or anyone else gets. */
export const CLIENT_ID = "fleet-client-0123456789";
export const CLIENT_SECRET = "fleet-client-secret-9876543210";
provider.clients.set(CLIENT_ID, {
  person: { email: "fleet@example.com", id: "u-fleet" },
  secret: CLIENT_SECRET,
});

/** Where the stand-in answers with key material, sent only through connect::request-secret. */
export const SECRET_PATH = "/api/secret";

/** A client service whose tokens only its own worker gets, named like the worker fleet. */
export const fleet: Service = {
  api: { base_url: base, secret_answers: [SECRET_PATH] },
  auth: {
    read_by: "owner",
    token_endpoint: `${base}/token`,
    type: "client_credentials",
  },
  deliver: { secret: "FLEET_TOKEN", worker: "slack" },
  id: "fleet",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Fleet",
};

/** The same service without read_by: any caller, as before. */
export const sharedFleet: Service = {
  ...fleet,
  auth: { token_endpoint: `${base}/token`, type: "client_credentials" },
};

export const worker = (name: string | undefined): Invocation["caller"] => ({
  function: undefined,
  invocation: undefined,
  worker: name,
});

/** Who asks: its owner, and every caller that is not it. */
export const callers = {
  blank: worker(""),
  "look-alike": worker("fleet-x"),
  "no caller": undefined,
  "no worker name": worker(undefined),
  other: worker("gateway"),
  outside: "outside",
  owner: worker("fleet"),
  page: worker("browser:console"),
} satisfies Record<string, Invocation["caller"] | "outside">;

export const as =
  (who: Invocation["caller"] | "outside") =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    who === "outside"
      ? effect
      : Effect.provideService(effect, CurrentInvocation, {
          caller: who,
          functionId: "test",
          invocationId: "test",
          recognised: Effect.succeed("recognised" as const),
          within: undefined,
        });

/** The tag a call failed with, or "ok". */
export const outcome = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>
) =>
  Effect.match(effect, {
    onFailure: (failed) => failed._tag,
    onSuccess: () => "ok",
  });

/** Each caller's outcome of one door. */
export const byCaller = <A, E extends { readonly _tag: string }, R>(
  door: () => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* each() {
    const seen: Record<string, string> = {};
    for (const [name, who] of Object.entries(callers)) {
      seen[name] = yield* outcome(door().pipe(as(who)));
    }
    return seen;
  });

/** Every caller but the owner refused with `tag`, the owner let through. */
export const onlyOwner = (tag: string) =>
  Object.fromEntries(
    Object.keys(callers).map((name) => [name, name === "owner" ? "ok" : tag])
  );

/** The client's secret, as the page's key form keeps one before connect kept keys itself. */
export const KEPT = "secret://FLEET_MAIN_KEY";

/**
 * A world with `service` described, owned by the worker fleet, and its client linked as main
 * unless `linked` is false.
 */
export const world = async (
  service: Service = fleet,
  options: WorldOptions = {},
  linked = true
) => {
  const made = makeWorld({
    deliver_to: { fleet: ["slack"] },
    owner_reads: ["fleet"],
    ...options,
  });
  made.secrets.set("FLEET_MAIN_KEY", CLIENT_SECRET);
  const opened = open(made);
  onTestFinished(opened.close);
  const ready = await opened.run(
    Effect.gen(function* describe() {
      yield* services.set(service.id, service);
      yield* claim(service.id).pipe(as(callers.owner));
      if (!linked) {
        return;
      }
      yield* link({
        secret: KEPT,
        service: service.id,
        user: CLIENT_ID,
      }).pipe(as(callers.owner));
    })
  );
  assert.ok(Exit.isSuccess(ready), String(ready));
  return { made, run: opened.run };
};

/** Whether `text` holds anything of the client: its id or its secret. */
export const holdsClient = (text: string) =>
  text.includes(CLIENT_ID) || text.includes(CLIENT_SECRET);
