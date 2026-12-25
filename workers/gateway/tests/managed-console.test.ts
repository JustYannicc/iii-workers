import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  consoleAdmit,
  consoleObserve,
  consoleRegister,
} from "../src/managed/console-contract.ts";
import { consoleChecks } from "../src/managed/console.ts";
import { startup } from "../src/managed/transport.ts";
import { managedFunctions } from "../src/served.ts";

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

const TAB = "console-3f2b8a52-7c1d-4e0f-9a6b-5d4c3b2a1908";

type Registration = typeof consoleRegister.input.Type;
const registerWith = async (changes: Partial<Registration>) => {
  const answer = await ask(
    call(consoleRegister, {
      function_id: "ade::ui::asset",
      namespace: "console",
      ...changes,
    })
  );
  return answer._tag;
};
const long = "x".repeat(20_000);

test("a console session registers with the usual details, or none", async () => {
  const usual = {
    args_format: { properties: { path: { type: "string" } }, type: "object" },
    description: "Serves the console's assets.",
    metadata: { internal: true },
  };
  assert.equal(await registerWith(usual), "Success");
  assert.equal(
    await registerWith({ description: null, metadata: null }),
    "Success"
  );
});

for (const [what, changes] of [
  ["description", { description: long }],
  ["metadata", { metadata: { note: long } }],
  ["args format", { args_format: { title: long } }],
  ["id", { function_id: `${long}::live::${TAB}` }],
] as const) {
  test(`a console session cannot register a very long ${what}`, async () => {
    assert.equal(await registerWith(changes), "Failure");
  });
}

const observe = async (changes: Partial<typeof consoleObserve.input.Type>) => {
  const answer = await ask(
    call(consoleObserve, {
      function_id: "engine::on-workers-changed",
      namespace: "default",
      observer_id: "8d0c2f1e-4b7a-4c39-9f55-0a1b2c3d4e5f",
      target_function_id: `gateway::live::${TAB}`,
      target_namespace: "console",
      ...changes,
    })
  );
  return answer._tag;
};

for (const target_function_id of [
  `gateway::live::${TAB}`,
  "ade::ui-content",
  "iii::console::ui-content",
]) {
  test(`no session offers the administrator's tab a script through ${target_function_id}`, async () => {
    assert.equal(
      await observe({
        function_id: "ade::ui::asset",
        namespace: "console",
        target_function_id,
      }),
      "Failure"
    );
  });
}

test("a console session observes the engine's worker changes", async () => {
  assert.equal(await observe({}), "Success");
});

for (const function_id of [
  "ade::ui::on-assets-changed",
  "ade::workspace::on-changed",
  `gateway::live::${TAB}`,
]) {
  test(`a console session observes ${function_id} of the console`, async () => {
    assert.equal(
      await observe({ function_id, namespace: "console" }),
      "Success"
    );
  });
}

for (const function_id of [
  "engine::workers::list",
  "engine::functions::list",
  "engine::workers::register",
  "engine::on-functions-changed",
  "gateway::team::pool",
  "gateway::pool::mode",
  "gateway::resets::use",
  "secrets::get",
  "observability::on-log",
  "ade::ui::on-assets-changed",
]) {
  test(`a console session cannot observe ${function_id} of the pool`, async () => {
    assert.equal(await observe({ function_id }), "Failure");
  });
}

for (const [why, changes] of [
  ["reports to the pool", { target_namespace: "default" }],
  [
    "reports to the engine",
    { target_function_id: "engine::workers::register" },
  ],
  ["reports to a pool function", { target_function_id: "pools::status" }],
  ["is named like a worker", { observer_id: "events" }],
  ["is named like a schedule", { observer_id: "nightly@cron::on-tick" }],
  ["has no name", { observer_id: "" }],
] as const) {
  test(`an observer is refused when it ${why}`, async () => {
    assert.equal(await observe(changes), "Failure");
  });
}

test("the console port lists every team panel a managed gateway serves, and no other", async () => {
  // A panel missing there is refused on the port, and the supervisor does not wait for it.
  const source = await readFile(
    path.resolve(
      import.meta.dirname,
      "../../../examples/pool-runtime/managed/console_port.py"
    ),
    "utf-8"
  );
  const listed = /^PANELS = \((?<names>[^)]+)\)$/mu.exec(source)?.groups?.names;
  assert.ok(listed !== undefined);
  const names = [...listed.matchAll(/"(?<name>[^"]+)"/gu)].map(
    ({ groups }) => `gateway::team::${groups?.name}`
  );
  const served = managedFunctions()
    .map(({ spec }) => spec.id)
    .filter((id) => id.startsWith("gateway::team::"));
  assert.deepEqual(names.toSorted(), served.toSorted());
});

test("the checks are plumbing nobody may observe", () => {
  for (const { internal, observable, readOnly } of [
    consoleAdmit,
    consoleRegister,
    consoleObserve,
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
