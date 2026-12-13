// Linking a key sends it to the service, at a site the caller may name, so it is the Accounts
// page's alone and takes only a key given to connect alone; and an account's site is judged again
// whenever its credential is used.
import assert from "node:assert/strict";

import { Effect, Exit, Layer } from "effect";
import { call, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { saveAccount, services } from "../src/accounts.ts";
import { linkKey } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { Credentials } from "../src/credentials.ts";
import { link, linkKeyLive } from "../src/keys.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

const notes: Service = {
  api: { base_url: provider.service.api.base_url },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "notes",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Notes",
};

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

/** connect::accounts::link served on the engine stand-in, called by `worker` from outside. */
const linkAs = async (worker: string) => {
  const world = makeWorld({ caller: { worker } });
  const live = serve(linkKeyLive).pipe(Layer.provideMerge(world.layer));
  return await Effect.runPromiseExit(
    call(linkKey, { secret: "secret://NOTES_MAIN_KEY", service: "notes" }).pipe(
      Effect.provide(live)
    )
  );
};

test("an agent's session, or any other worker, is refused a link; the Accounts page is not", async () => {
  // An agent's calls reach functions as the harness worker.
  const agent = failure(await linkAs("harness"));
  assert.equal(agent._tag, "CallFailed");
  assert.ok(agent._tag === "CallFailed" && agent.code === "denied");
  assert.ok(
    failure(await linkAs("gateway"))._tag === "CallFailed",
    "another worker is refused too"
  );
  // The console page passes the caller check: what refuses it then is connect's own answer.
  const page = await linkAs("browser:console-1");
  assert.ok(Exit.isFailure(page));
  const [reason] = page.cause.reasons;
  assert.ok(reason?._tag === "Fail" && reason.error._tag !== "CallFailed");
});

test("a key another worker may read, or any worker may, is refused before anything is sent", async () => {
  provider.keys.set("k-foreign", { email: "ada@example.com", id: "u-1" });
  const world = makeWorld();
  world.secrets.set("SHARED_KEY", "k-foreign");
  world.readersOf.set("SHARED_KEY", ["gateway"]);
  world.secrets.set("OPEN_KEY", "k-foreign");
  world.openSecrets.add("OPEN_KEY");
  const { close, run } = open(world);
  onTestFinished(close);
  const before = provider.headers.length;
  const exit = await run(
    Effect.gen(function* foreign() {
      yield* services.set(notes.id, notes);
      const shared = yield* link({
        secret: "secret://SHARED_KEY",
        service: "notes",
        site: "elsewhere.example.com",
      }).pipe(Effect.exit);
      const anyone = yield* link({
        secret: "secret://OPEN_KEY",
        service: "notes",
      }).pipe(Effect.exit);
      return { anyone, shared };
    })
  );
  assert.ok(Exit.isSuccess(exit));
  for (const refused of [exit.value.shared, exit.value.anyone]) {
    assert.match(failure(refused).message, /not a key given to connect alone/u);
  }
  assert.equal(world.reads, 0, "the key was never read");
  assert.equal(provider.headers.length, before, "the service saw no request");
  assert.deepEqual(world.records("connect.accounts"), []);
});

test("a key given to connect alone links as before", async () => {
  provider.keys.set("k-own", { email: "ada@example.com", id: "u-1" });
  const world = makeWorld();
  world.secrets.set("NOTES_MAIN_KEY", "k-own");
  const { close, run } = open(world);
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* own() {
      yield* services.set(notes.id, notes);
      return yield* link({
        account: "main",
        secret: "secret://NOTES_MAIN_KEY",
        service: "notes",
      });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.identity.name, "ada@example.com");
});

test("an account whose site is connect's own is refused at use, the account left as it was", async () => {
  const server: Service = {
    api: { base_url: "https://{site}" },
    auth: { in: "header", name: "x-api-key", type: "api_key" },
    id: "media",
    name: "Media server",
    site: {
      example: "media.example.com",
      kind: "host",
      name: "Server address",
    },
  };
  // The stand-in harness is at 127.0.0.1:3111: an account kept at that origin, as one linked
  // before this rule, is connect's own address.
  const world = makeWorld();
  world.secrets.set("MEDIA_MAIN_KEY", "k-own");
  const { close, run } = open(world);
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* own() {
      yield* services.set(server.id, server);
      const record = {
        account: "main",
        connected_at: "2026-12-13T00:00:00.000Z",
        identity: { id: "x", name: "main" },
        on: { media: "http://127.0.0.1:3111" },
        scopes: [],
        secret: "secret://MEDIA_MAIN_KEY",
        service: "media",
        site: "127.0.0.1:3111",
        status: "connected" as const,
      };
      yield* saveAccount(record);
      return yield* (yield* Credentials)
        .token(server, record)
        .pipe(Effect.exit);
    })
  );
  assert.ok(Exit.isSuccess(exit));
  assert.equal(failure(exit.value)._tag, "SignInRequired");
  assert.equal(world.reads, 0, "the key was never read");
});
