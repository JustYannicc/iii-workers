// A client of its own (client_credentials) whose tokens only its service's own worker gets
// (auth.read_by: owner): auth::get_token mints that worker an access token from the stored client,
// renewed once it ends, and answers nothing of the client; every other caller gets null. Taken only
// for a service whoever runs the engine listed, from the worker named like it, and a client the
// service refuses waits for a person.
import assert from "node:assert/strict";

import { Clock, Effect, Exit, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, eventText, serve } from "iii-effect";
import { test } from "vitest";

import { findAccount } from "../src/accounts.ts";
import { authGetTokenLive } from "../src/auth-token.ts";
import { authGetToken, registerService } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { link } from "../src/keys.ts";
import { PinnedOwners } from "../src/service-owners.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { makeWorld } from "./harness.ts";
import {
  as,
  callers,
  CLIENT_ID,
  CLIENT_SECRET,
  fleet,
  holdsClient,
  KEPT,
  provider,
  world,
} from "./owner-client.ts";
import { startProvider } from "./provider.ts";

/** A secret the service does not accept for the client. */
const ROTATED = "fleet-rotated-secret-5555555555";

/** A token endpoint of its own that leaves expires_in out, as RFC 6749 5.1 allows. */
const silent = await startProvider();
silent.omitsLifetime = true;
silent.clients.set(CLIENT_ID, {
  person: { email: "fleet@example.com", id: "u-fleet" },
  secret: CLIENT_SECRET,
});

/** The token endpoint's tokens last an hour here, as the stand-in issues them. */
const LIFETIME_SECONDS = 3600;

/** The real clock, `ahead()` milliseconds later: how a token's end is reached without waiting. */
const aheadOf = (real: Clock.Clock, ahead: () => number): Clock.Clock => ({
  currentTimeMillis: Effect.sync(
    () => real.currentTimeMillisUnsafe() + ahead()
  ),
  currentTimeMillisUnsafe: () => real.currentTimeMillisUnsafe() + ahead(),
  currentTimeNanos: Effect.sync(
    () => real.currentTimeNanosUnsafe() + BigInt(ahead()) * 1_000_000n
  ),
  currentTimeNanosUnsafe: () =>
    real.currentTimeNanosUnsafe() + BigInt(ahead()) * 1_000_000n,
  monotonicTimeNanos: real.monotonicTimeNanos,
  monotonicTimeNanosUnsafe: () => real.monotonicTimeNanosUnsafe(),
  sleep: (duration) => real.sleep(duration),
});

const askedBy = (who: (typeof callers)[keyof typeof callers], name = "fleet") =>
  authGetTokenLive.handler({ provider: name }).pipe(as(who));

test("auth::get_token mints its owner a token, renewed once it ends, holding nothing of the client", async () => {
  const { run } = await world();
  let ahead = 0;
  const exit = await run(
    Effect.gen(function* minted() {
      const clock = aheadOf(yield* Clock.Clock, () => ahead);
      const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.provideService(effect, Clock.Clock, clock);
      const startedAt = Math.floor(clock.currentTimeMillisUnsafe() / 1000);
      const asked = provider.machineTokens;
      const first = yield* timed(askedBy(callers.owner));
      const named = yield* timed(askedBy(callers.owner, "fleet::main"));
      const firstAsked = provider.machineTokens - asked;
      // Past its end: the next answer is a new token.
      ahead = (LIFETIME_SECONDS + 60) * 1000;
      const renewedAt = Math.floor(clock.currentTimeMillisUnsafe() / 1000);
      const second = yield* timed(askedBy(callers.owner));
      return {
        firstAsked,
        first,
        named,
        renewedAsked: provider.machineTokens - asked - firstAsked,
        renewedAt,
        second,
        startedAt,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { first, named, second, startedAt, renewedAt } = exit.value;
  assert.ok(first !== null && second !== null);
  // The whole answer: the access token and its end, and nothing else.
  assert.deepEqual(first, {
    access_token: first.access_token,
    expires_at: first.expires_at,
    type: "oauth",
  });
  assert.deepEqual(second, {
    access_token: second.access_token,
    expires_at: second.expires_at,
    type: "oauth",
  });
  assert.match(first.access_token ?? "", /^access-\d+$/u);
  assert.match(second.access_token ?? "", /^access-\d+$/u);
  assert.notEqual(second.access_token, first.access_token);
  assert.deepEqual(named, first);
  // Linking asked for the first; the owner's two reads used it; its end asked for one more.
  assert.equal(exit.value.firstAsked, 0);
  assert.equal(exit.value.renewedAsked, 1);
  // An hour from when each was asked for (linking was before the first read).
  const firstEnds = first.expires_at ?? 0;
  assert.ok(firstEnds <= startedAt + LIFETIME_SECONDS, String(firstEnds));
  assert.ok(firstEnds > startedAt + LIFETIME_SECONDS - 60, String(firstEnds));
  const secondEnds = second.expires_at ?? 0;
  assert.ok(secondEnds >= renewedAt + LIFETIME_SECONDS, String(secondEnds));
  assert.ok(secondEnds < renewedAt + LIFETIME_SECONDS + 60, String(secondEnds));
  assert.equal(holdsClient(JSON.stringify([first, second])), false);
});

test("auth::get_token renews its owner's token ahead of its end, not only past it", async () => {
  const { run } = await world();
  let ahead = 0;
  const exit = await run(
    Effect.gen(function* early() {
      const clock = aheadOf(yield* Clock.Clock, () => ahead);
      const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.provideService(effect, Clock.Clock, clock);
      const first = yield* timed(askedBy(callers.owner));
      const asked = provider.machineTokens;
      // A minute before its end, inside the two minutes connect renews ahead by.
      ahead = (LIFETIME_SECONDS - 60) * 1000;
      const second = yield* timed(askedBy(callers.owner));
      return { first, renewedAsked: provider.machineTokens - asked, second };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { first, second, renewedAsked } = exit.value;
  assert.ok(first !== null && second !== null);
  assert.equal(renewedAsked, 1);
  assert.notEqual(second.access_token, first.access_token);
});

test("auth::get_token gives no end for a token whose end the service did not say", async () => {
  const at = silent.service.api.base_url;
  const { run } = await world({
    ...fleet,
    api: { ...fleet.api, base_url: at },
    auth: {
      read_by: "owner",
      token_endpoint: `${at}/token`,
      type: "client_credentials",
    },
  });
  const exit = await run(askedBy(callers.owner));
  assert.ok(Exit.isSuccess(exit), String(exit));
  const answer = exit.value;
  assert.ok(answer !== null);
  // The token and nothing else: no end connect made up.
  assert.deepEqual(answer, {
    access_token: answer.access_token,
    type: "oauth",
  });
  assert.match(answer.access_token ?? "", /^access-\d+$/u);
});

test("auth::get_token answers null to every caller but its owner", async () => {
  const { run } = await world();
  const exit = await run(
    Effect.gen(function* others() {
      const seen: Record<
        string,
        Effect.Success<ReturnType<typeof askedBy>>
      > = {};
      for (const [name, who] of Object.entries(callers)) {
        if (name !== "owner") {
          seen[name] = yield* askedBy(who);
          seen[`${name}, by account`] = yield* askedBy(who, "fleet::main");
        }
      }
      // Names that only look like the owner's.
      for (const name of [
        "fleet-x",
        "fleets",
        "Fleet",
        " fleet",
        "fleet ",
        "flee",
      ]) {
        seen[name] = yield* askedBy({
          function: undefined,
          invocation: undefined,
          worker: name,
        });
      }
      return seen;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Object.keys(exit.value).length >= 20);
  for (const [name, answer] of Object.entries(exit.value)) {
    assert.equal(answer, null, name);
  }
});

/** The service at an address of its own on the web: registration checks it without calling it. */
const onWeb: Service = {
  ...fleet,
  api: { base_url: "https://fleet.example.com" },
  auth: {
    read_by: "owner",
    token_endpoint: "https://fleet.example.com/oauth/token",
    type: "client_credentials",
  },
};

const register = (
  service: Service,
  who: (typeof callers)[keyof typeof callers]
) => registerServiceLive.handler(service).pipe(as(who), Effect.exit);

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

test("a client whose tokens only its own worker gets is taken only when listed, from the worker named like it or pinned for it, in a suite of its own", async () => {
  const unlisted = makeWorld({ owner_reads: [] });
  const listed = makeWorld({ owner_reads: ["fleet"] });
  const refusedUnlisted = await Effect.runPromise(
    register(onWeb, callers.owner).pipe(Effect.provide(unlisted.layer))
  );
  const seen = await Effect.runPromise(
    Effect.gen(function* registrations() {
      const stranger = yield* register(onWeb, callers.other);
      const lookAlike = yield* register(onWeb, callers["look-alike"]);
      const suited = yield* register(
        { ...onWeb, suite: { id: "fleets", name: "Fleets" } },
        callers.owner
      );
      const pinned = yield* register(onWeb, callers.other).pipe(
        Effect.provideService(PinnedOwners, { fleet: "gateway" })
      );
      return { lookAlike, pinned, stranger, suited };
    }).pipe(Effect.provide(listed.layer))
  );
  assert.match(failure(refusedUnlisted).message, /CONNECT_OWNER_READS/u);
  for (const refused of [seen.stranger, seen.lookAlike]) {
    assert.match(
      failure(refused).message,
      /only the worker named like its id \(or the one CONNECT_SERVICE_OWNERS names for it\) may register/u
    );
  }
  assert.match(failure(seen.suited).message, /a suite of its own/u);
  assert.ok(Exit.isSuccess(seen.pinned), String(seen.pinned));
});

test("connect::services::list lists the client fields and the worker that gets its tokens together", async () => {
  const { run } = await world();
  const exit = await run(
    listServicesLive
      .handler({})
      .pipe(as(callers.page))
      .pipe(
        Effect.map(({ services }) => services.find(({ id }) => id === "fleet"))
      )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value?.read_by_owner, "fleet");
  assert.deepEqual(exit.value?.key_labels, {
    user: "Client ID",
    key: "Client secret",
  });
});

/** A field of the JSON Schema that takes some words only, as Effect writes a literal. */
const Words = Schema.Struct({ enum: Schema.Array(Schema.String) });

/** One kind of sign-in in the request schema, read only as far as this test needs. */
const AuthKind = Schema.Struct({
  properties: Schema.Struct({
    read_by: Schema.optionalKey(Words),
    type: Words,
  }),
  required: Schema.Array(Schema.String),
});

/** The request schema of connect::services::register: a description's kinds of sign-in. */
const RegisterFormat = Schema.Struct({
  schema: Schema.Struct({
    anyOf: Schema.Array(
      Schema.Struct({
        properties: Schema.optionalKey(
          Schema.Struct({
            auth: Schema.optionalKey(
              Schema.Struct({
                anyOf: Schema.optionalKey(Schema.Array(AuthKind)),
              })
            ),
          })
        ),
      })
    ),
  }),
});

test("connect::services::register's request schema takes read_by on a client of its own", () => {
  const format = Schema.decodeUnknownSync(RegisterFormat)(
    Schema.toJsonSchemaDocument(registerService.input)
  );
  const clients = format.schema.anyOf
    .flatMap((each) => each.properties?.auth?.anyOf ?? [])
    .filter((kind) => kind.properties.type.enum.includes("client_credentials"));
  assert.equal(clients.length, 1);
  const [client] = clients;
  assert.ok(client !== undefined);
  assert.deepEqual(client.properties.read_by?.enum, ["owner"]);
  assert.equal(client.required.includes("read_by"), false);
});

test("a client the service refuses waits for a new key, and neither answer nor wide event holds the client", async () => {
  const events: WideEvent[] = [];
  const made = makeWorld({
    caller: { worker: "fleet" },
    deliver_to: { fleet: ["slack"] },
    onEvent: (event) => {
      events.push(event);
    },
    owner_reads: ["fleet"],
  });
  made.secrets.set("FLEET_MAIN_KEY", CLIENT_SECRET);
  const live = serve(authGetTokenLive).pipe(Layer.provideMerge(made.layer));
  const ask = call(authGetToken, { provider: "fleet" });
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* refused() {
      yield* registerServiceLive.handler(fleet).pipe(as(callers.owner));
      yield* link({ secret: KEPT, service: "fleet", user: CLIENT_ID }).pipe(
        as(callers.owner)
      );
      const working = yield* ask;
      // The client's secret in the store is replaced with one the service does not accept.
      made.secrets.set("FLEET_MAIN_KEY", ROTATED);
      const afterRefusal = yield* ask;
      const account = yield* findAccount("fleet", "main");
      return { account, afterRefusal, working };
    }).pipe(Effect.provide(live))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.working?.type, "oauth");
  assert.equal(exit.value.afterRefusal, null);
  assert.equal(exit.value.account.status, "needs_sign_in");
  // In connect's words: the service refused the client, which a new key fixes.
  assert.equal(exit.value.account.reason?.id, "credentials.client-refused");
  const logged = eventText(events);
  assert.ok(events.length >= 2);
  assert.match(logged, /minted token, to its owner/u);
  assert.equal(holdsClient(logged), false);
  assert.equal(logged.includes(ROTATED), false);
  assert.equal(logged.includes(exit.value.working?.access_token ?? "?"), false);
});
