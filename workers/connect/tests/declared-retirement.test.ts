// Restart Connect with the same state and a new descriptions file each time.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Exit, Layer } from "effect";
import { CurrentInvocation, implement, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { saveAccount, services } from "../src/accounts.ts";
import { workersList } from "../src/callees.ts";
import type { Service } from "../src/contracts.ts";
import { Declared, loadDeclarations } from "../src/declared-entries.ts";
import { declaredStatusLive, registerDeclared } from "../src/declared.ts";
import { PinnedOwners } from "../src/service-owners.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { suitesOf } from "../ui/src/suites.ts";
import { makeWorld, open } from "./harness.ts";

const join: Service = {
  api: { base_url: "https://network.example.com" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://network.example.com/keys" } },
  id: "network-join",
  name: "Network join",
};

const entry = {
  description: join,
  kind: "one_time",
  owner: "router",
  store_as: { readers: ["router"], secret: "JOIN_COPY" },
};

const retired = { retired: [join.id], services: [] };

const running = serve(
  implement(workersList, () =>
    Effect.succeed({ workers: [{ name: "network", status: "connected" }] })
  )
);

const register = (service: Service, worker = "network") =>
  registerServiceLive.handler(service).pipe(
    Effect.provideService(CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::services::register",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    })
  );

interface Descriptions {
  readonly retired?: readonly string[];
  readonly services: readonly (typeof entry)[];
}

const engine = () => {
  const folder = mkdtempSync(path.join(tmpdir(), "connect-retired-"));
  onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  const file = path.join(folder, "services.json");
  const made = makeWorld();
  const start = async (
    contents: Descriptions,
    setup: Effect.Effect<
      unknown,
      unknown,
      Layer.Success<typeof made.layer>
    > = Effect.void,
    workers = true,
    pins: Readonly<Record<string, string>> = {}
  ) => {
    writeFileSync(file, JSON.stringify(contents));
    const declarations = loadDeclarations({ CONNECT_DESCRIPTIONS_FILE: file });
    const runtime = open(made);
    try {
      const exit = await runtime.run(
        Effect.gen(function* restarted() {
          yield* registerDeclared;
          yield* setup;
          const status = yield* declaredStatusLive.handler({});
          const list = yield* listServicesLive.handler({});
          return { list, status };
        }).pipe(
          Effect.provideService(Declared, declarations),
          Effect.provideService(PinnedOwners, pins),
          Effect.provide(workers ? running : Layer.empty)
        )
      );
      assert.ok(Exit.isSuccess(exit), String(exit));
      return exit.value;
    } finally {
      await runtime.close();
    }
  };
  return { made, start };
};

test("a running worker's name cannot revive a retired one-time prompt, even after an earlier release", async () => {
  const { made, start } = engine();
  const before = await start({ services: [entry] });
  assert.equal(before.status.services[0]?.outcome, "accepted");
  assert.equal(before.list.services[0]?.id, join.id);
  const stored = made.records("connect.services");
  // An older Connect already released both owner records. Only the description remains.
  const released = await start({ services: [] });
  assert.deepEqual(released.status, { file: "read", services: [] });
  assert.equal(released.list.services[0]?.id, join.id);
  const [row] = suitesOf(released.list.services, []);
  assert.equal(row?.keyHere?.keyFrom?.url, join.connecting?.key_from?.url);

  for (const result of [await start(retired), await start(retired)]) {
    assert.deepEqual(result.status, { file: "read", services: [] });
    assert.deepEqual(result.list.services, []);
    assert.equal(result.list.unserved, undefined);
    assert.deepEqual(suitesOf(result.list.services, []), []);
  }
  assert.deepEqual(made.records("connect.services"), stored);
  assert.equal(made.writes, 0);
});

test("a declaration overrides a prior registration, then a fresh registration can serve the retired id", async () => {
  const { start } = engine();
  const current = { ...join, name: "Network access" };
  const previous = await start({ services: [] }, register(current));
  assert.equal(previous.list.services[0]?.owner, "network");
  const declared = await start({ ...retired, services: [entry] });
  assert.equal(declared.list.services[0]?.name, join.name);
  assert.equal(declared.status.services[0]?.outcome, "accepted");
  const removed = await start(retired);
  assert.deepEqual(removed.list.services, []);
  const registered = await start(retired, register(current));
  assert.deepEqual(registered.list.services, previous.list.services);
  const restarted = await start(retired);
  assert.deepEqual(restarted.list.services, previous.list.services);
});

test("retirement leaves other prefix matches and linked accounts alone", async () => {
  const { made, start } = engine();
  const feed = { ...join, id: "network-feed", name: "Network feed" };
  await start({ services: [entry] }, services.set(feed.id, feed));
  const linked = await start(
    { services: [] },
    saveAccount({
      account: "main",
      connected_at: "2026-12-01T00:00:00.000Z",
      identity: { id: "someone", name: "someone" },
      on: { [join.id]: join.api.base_url },
      scopes: [],
      service: join.id,
      status: "connected",
    })
  );
  const accounts = made.records("connect.accounts");
  const result = await start(retired);
  assert.deepEqual(
    result.list.services.map((row) => row.id),
    [feed.id, join.id]
  );
  assert.deepEqual(result.list.services[1]?.accounts, ["main"]);
  assert.deepEqual(result.list, linked.list);
  assert.deepEqual(made.records("connect.accounts"), accounts);
});

test("an unavailable worker list cannot bring back a retired description", async () => {
  const { start } = engine();
  const feed = { ...join, id: "other-feed", name: "Other feed" };
  await start({ services: [entry] }, services.set(feed.id, feed));
  const stopped = await start(retired);
  assert.deepEqual(
    stopped.list.unserved?.map((row) => row.id),
    [feed.id]
  );
  const unknown = await start(retired, Effect.void, false);
  assert.deepEqual(
    unknown.list.services.map((row) => row.id),
    [feed.id]
  );
  assert.equal(unknown.list.unserved, undefined);
});

test("a malformed retirement list cannot release a declaration", async () => {
  const { start } = engine();
  await start({ services: [entry] });
  const held = await start({ retired: ["*"], services: [] });
  assert.equal(held.status.file, "unreadable");
  assert.equal(held.status.services[0]?.reason, "file_unreadable");
  assert.equal(held.list.services[0]?.id, join.id);
});

test("retiring a stopped worker hides only its named, unused description across restarts", async () => {
  const { made, start } = engine();
  const feed = { ...join, id: "network-join-feed", name: "Other feed" };
  const fresh = await start(retired);
  assert.deepEqual(fresh.list.services, []);
  assert.equal(fresh.list.unserved, undefined);

  const previous = await start(
    { services: [] },
    register(join, "old-backend").pipe(
      Effect.andThen(register(feed, "old-backend"))
    )
  );
  assert.deepEqual(
    previous.list.unserved?.map(({ id }) => id),
    [join.id, feed.id]
  );
  const stored = made.records("connect.services");
  const after = await start(retired);
  assert.deepEqual(after.list.services, []);
  assert.deepEqual(
    after.list.unserved?.map(({ id }) => id),
    [feed.id]
  );
  assert.deepEqual(made.records("connect.services"), stored);
  const restored = await start({ services: [] });
  assert.deepEqual(restored.list, previous.list);
  const pinned = await start(retired, Effect.void, true, {
    [join.id]: "pinned",
  });
  assert.deepEqual(pinned.list, previous.list);
  const unknown = await start(retired, Effect.void, false);
  assert.equal(
    unknown.list.services.find(({ id }) => id === join.id)?.owner,
    "old-backend"
  );

  assert.equal(made.writes, 0);
});

test.each([join.id, "former-suite"])(
  "retirement preserves a stopped service linked to an account in %s",
  async (suite) => {
    const { made, start } = engine();
    const previous = await start(
      { services: [] },
      register(join, "old-backend")
    );
    const linked = await start(
      retired,
      saveAccount({
        account: "main",
        connected_at: "2026-12-01T00:00:00.000Z",
        identity: { id: "someone", name: "someone" },
        on: { [join.id]: join.api.base_url },
        scopes: [],
        service: suite,
        status: "connected",
      })
    );
    assert.deepEqual(
      linked.list.unserved?.map(({ id }) => id),
      [join.id]
    );
    assert.deepEqual(linked.list, previous.list);
    assert.equal(made.records("connect.accounts").length, 1);
    assert.equal(made.writes, 0);
  }
);
