import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  consoleAdmit,
  consoleRegister,
} from "../src/managed/console-contract.ts";
import { consoleChecks } from "../src/managed/console.ts";
import { startup } from "../src/managed/transport.ts";

// The engine asks as itself, so these calls name no caller.
const engine = serve(...consoleChecks).pipe(
  Layer.provideMerge(testLayer({ name: "gateway" }))
);
const ask = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
  await Effect.runPromise(Effect.result(effect).pipe(Effect.provide(engine)));

test("a session gets the console namespace and none of the engine functions a port always allows", async () => {
  const answer = await ask(
    call(consoleAdmit, { headers: { host: "127.0.0.1:18375" } })
  );
  assert.equal(answer._tag, "Success");
  assert.deepEqual(answer.success.namespaces, { console: [] });
  assert.deepEqual([...answer.success.forbidden_functions].toSorted(), [
    "engine::baggage::get",
    "engine::baggage::get_all",
    "engine::baggage::set",
    "engine::channels::create",
    "engine::log::debug",
    "engine::log::error",
    "engine::log::info",
    "engine::log::trace",
    "engine::log::warn",
  ]);
});

for (const origin of ["https://example.com", "http://127.0.0.1:3113", "null"]) {
  test(`a page of ${origin} that reaches the port through a browser is refused`, async () => {
    const answer = await ask(call(consoleAdmit, { headers: { origin } }));
    assert.equal(answer._tag, "Failure");
  });
}

const register = async (function_id: string, namespace = "console") => {
  const answer = await ask(call(consoleRegister, { function_id, namespace }));
  return answer._tag;
};

for (const id of [
  "ade::ui::asset",
  "ade::status",
  "iii::console::workspace_changed::console-3f2b8a52-7c1d-4e0f-9a6b-5d4c3b2a1908",
  "gateway::live::console-3f2b8a52-7c1d-4e0f-9a6b-5d4c3b2a1908",
  // The tab id of a page served over plain HTTP.
  "gateway::live::console-mbk3x9q2-k2j4h6g8",
]) {
  test(`a console session registers ${id}`, async () => {
    assert.equal(await register(id), "Success");
  });
}

for (const id of [
  "",
  "pools::status",
  "vault::resolve",
  "secrets::resolve",
  "gateway::team::pool",
  "gateway::console::admit",
  "gateway::resets::list",
  "gateway::resets::use",
  "configuration::get",
  "engine::functions::list",
  "ade",
  "adept::status",
  "x-ade::status",
  "iii::consoles::x",
  "gateway::live::console-",
  "gateway::live::console-3f2b8a52::pools::status",
  "gateway::live::console-ABC-1",
  "console-3f2b8a52-7c1d-4e0f-9a6b-5d4c3b2a1908",
]) {
  test(`a console session cannot register "${id}"`, async () => {
    assert.equal(await register(id), "Failure");
  });
}

// The engine puts a session that never announces itself in the pool's own namespace.
for (const namespace of ["default", "", "Console"]) {
  test(`nothing is registered in the namespace "${namespace}"`, async () => {
    assert.equal(await register("ade::ui::asset", namespace), "Failure");
  });
}

test("the checks are plumbing nobody may observe", () => {
  for (const { internal, observable, readOnly } of [
    consoleAdmit,
    consoleRegister,
  ]) {
    assert.equal(internal, true);
    assert.equal(observable, false);
    assert.equal(readOnly, true);
  }
});

test("only the exact managed setting turns the checks on", () => {
  const managed = {
    GATEWAY_MODE: "managed",
    GATEWAY_MANAGED_SOCKET: "/run/example/worker.sock",
    GATEWAY_MANAGED_LOCAL_UID: "120",
    GATEWAY_MANAGED_PEER_UID: "121",
    GATEWAY_MANAGED_PEER_GID: "122",
  };
  const host = {
    uid: () => 120,
    effectiveUid: () => 120,
    gid: () => 122,
    check: () => true,
  };
  const at = (value: string | undefined) => {
    const config = startup(
      { ...managed, GATEWAY_MANAGED_CONSOLE: value },
      host
    );
    return config.page === "team" && config.console;
  };
  assert.equal(at(undefined), false);
  assert.equal(at("1"), true);
  for (const value of ["", "0", "true", "yes", " 1"]) {
    assert.throws(() => at(value), value);
  }
  // The personal and team gateways have no such port, so they refuse the setting.
  for (const GATEWAY_MODE of [undefined, "personal", "team"]) {
    assert.throws(() =>
      startup({ GATEWAY_MODE, GATEWAY_MANAGED_CONSOLE: "1" }, host)
    );
  }
});
