// The last discovery as read by the site's worker, with iii's state in memory.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { stateList, stateSet } from "iii-effect/state";
import { test } from "vitest";

import { discoveries, register } from "../src/contracts.ts";
import { harness } from "./harness.ts";
import { describeStandIn } from "./stand-in/site.ts";

const site = "stand-in";
const registered = call(register, describeStandIn("https://shop.example.com"));
const scope = "web-sessions.discoveries";
const key = "stand-in/personal";
const saved = {
  at: "2026-01-15T13:00:00Z",
  dropped: 2,
  seen: [
    {
      count: 1,
      method: "GET",
      origin: "https://shop.example.com",
      path: "/orders/*",
      statuses: [200],
    },
  ],
};
const empty = { dropped: 0, problems: [], seen: [] };

test("a missing discovery, an unreadable one and a saved one have different answers", async () => {
  const h = harness();
  const result = await h.run(
    Effect.gen(function* reading() {
      yield* registered;
      const read = call(discoveries, { account: "personal", site });
      const absent = yield* read;
      yield* call(stateSet, { key, scope, value: { ...saved, seen: [null] } });
      const unreadable = yield* read;
      yield* call(stateSet, { key, scope, value: saved });
      const found = yield* read;
      return { absent, found, unreadable };
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    absent: empty,
    found: { ...saved, problems: [] },
    unreadable: { ...empty, problems: ["discovery_unreadable"] },
  });
});

test("when accounts cannot be listed a named account and the visitor can still be read", async () => {
  let down = false;
  const h = harness({
    down: ({ functionId }) => down && functionId === stateList.id,
  });
  const result = await h.run(
    Effect.gen(function* reading() {
      yield* registered;
      yield* call(stateSet, { key, scope, value: saved });
      down = true;
      const unknown = yield* call(discoveries, { site });
      const named = yield* call(discoveries, { account: "personal", site });
      const visitor = yield* call(discoveries, { guest: true, site });
      return { named, unknown, visitor };
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    named: { ...saved, problems: [] },
    unknown: { ...empty, problems: ["accounts_unavailable"] },
    visitor: empty,
  });
});

const account = (name: string) =>
  call(stateSet, {
    key: `${site}/${name}`,
    scope: "web-sessions.accounts",
    value: { account: name, site, state: "connected" },
  });

test("only a single account can be chosen without its name", async () => {
  const h = harness();
  const result = await h.run(
    Effect.gen(function* reading() {
      yield* registered;
      yield* call(stateSet, { key, scope, value: saved });
      const read = call(discoveries, { site });
      const none = yield* read;
      yield* account("personal");
      const only = yield* read;
      yield* account("work");
      const several = yield* read;
      return { none, only, several };
    })
  );
  assert.ok(result._tag === "Success");
  const required = { ...empty, problems: ["account_required"] };
  assert.deepEqual(result.success, {
    none: required,
    only: { ...saved, problems: [] },
    several: required,
  });
});
