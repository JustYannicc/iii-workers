// Who may act on a site: the worker named like it (or pinned to it by whoever runs the engine),
// connect for the account functions, nobody else. Run against the checks themselves, since the
// test layer names every caller by its own name.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  authorise,
  Operator,
  parseHandOver,
  parseOwners,
  registerAs,
} from "../src/owners.ts";
import { fakeSecrets } from "../src/testing/secrets.ts";
import { asWorker } from "./harness.ts";
import { describeStandIn } from "./stand-in/site.ts";

const operator = { handOver: {}, managers: ["connect"], owners: {} };

const shopNamed = (id: string) => ({
  ...describeStandIn("https://shop.example.com"),
  id,
});

const register = (id: string) => registerAs(shopNamed(id), () => Effect.void);

/** What a check answers when `worker` calls it (no worker named when undefined). */
const as = (
  worker: string | undefined,
  check: Effect.Effect<unknown, { readonly _tag: string }, IIIWorker>,
  op: {
    handOver: Readonly<Record<string, readonly string[]>>;
    managers: string[];
    owners: Record<string, string>;
  } = operator
) =>
  Effect.result(
    (worker === undefined ? check : asWorker(check, worker)).pipe(
      Effect.provideService(Operator, op)
    )
  ).pipe(Effect.map((r) => (r._tag === "Success" ? "ok" : r.failure._tag)));

/** Runs `flow` on one in-memory engine, its secrets in `vault`. */
const onEngine = async <A>(
  flow: Effect.Effect<A, unknown, IIIWorker>,
  vault = new Map<string, string>()
) =>
  await Effect.runPromise(
    flow.pipe(
      Effect.provide(
        testLayer({ intercept: fakeSecrets(vault), name: "web-sessions" })
      ),
      Effect.orDie
    )
  );

test("a site id is its worker's own name; nobody else registers or acts on it", async () => {
  const results = await onEngine(
    Effect.all({
      // In order: the registrations above decide the answers below.
      squat: as("thief", register("shop")),
      first: as("shop", register("shop")),
      again: as("shop", register("shop")),
      other: as("thief", register("shop")),
      nobody: as(undefined, register("fresh")),
      runByOwner: as("shop", authorise("shop", "site")),
      runByOther: as("thief", authorise("shop", "site")),
      runByConnect: as("connect", authorise("shop", "site")),
      signInByConnect: as("connect", authorise("shop", "account")),
      signInByOther: as("thief", authorise("shop", "account")),
      unnamed: as(undefined, authorise("shop", "account")),
    })
  );
  assert.deepEqual(results, {
    again: "ok",
    first: "ok",
    nobody: "NotAllowed",
    other: "NotAllowed",
    runByConnect: "NotAllowed",
    runByOther: "NotAllowed",
    runByOwner: "ok",
    signInByConnect: "ok",
    signInByOther: "NotAllowed",
    squat: "NotAllowed",
    unnamed: "NotAllowed",
  });
});

test("whoever runs the engine gives a site id to a worker of another name, or moves it", async () => {
  const pinned = { ...operator, owners: { "shop-de": "shop", shop: "shop-2" } };
  const results = await onEngine(
    Effect.all({
      store: as("shop", register("shop-de"), pinned),
      storeUnpinned: as("shop", register("shop-uk")),
      first: as("shop", register("shop")),
      oldOwner: as("shop", authorise("shop", "site"), pinned),
      newOwner: as("shop-2", authorise("shop", "site"), pinned),
    })
  );
  assert.deepEqual(results, {
    first: "ok",
    newOwner: "ok",
    oldOwner: "NotAllowed",
    store: "ok",
    storeUnpinned: "NotAllowed",
  });
});

test("the description and its owner are kept in secrets, not in state", async () => {
  const vault = new Map<string, string>();
  await onEngine(as("shop", register("shop")), vault);
  const kept = vault.get("web-sessions-sites.shop");
  assert.ok(kept !== undefined, "kept in secrets");
  assert.match(kept, /"owner":"shop"/u);
});

test("the operator's owners are JSON by site id; anything else pins nobody", () => {
  assert.deepEqual(parseOwners('{"shop":"shop-2","x":3,"y":""}'), {
    shop: "shop-2",
  });
  assert.deepEqual(parseOwners("not json"), {});
  assert.deepEqual(parseOwners('["shop"]'), {});
  assert.deepEqual(parseOwners(undefined), {});
});

test("the hand-over allowlist accepts HTTPS and literal loopback HTTP origins", () => {
  assert.deepEqual(
    parseHandOver(
      '{"messages-bridges":["https://bridge.example.com:8443","http://127.0.0.1:29327","http://[::1]:29327","http://localhost:29327"]}'
    ),
    {
      "messages-bridges": [
        "https://bridge.example.com:8443",
        "http://127.0.0.1:29327",
        "http://[::1]:29327",
        "http://localhost:29327",
      ],
    }
  );
  assert.deepEqual(parseHandOver('["https://bridge.example.com"]'), {});
  assert.deepEqual(parseHandOver("not json"), {});
  assert.deepEqual(parseHandOver(undefined), {});
});

test("a non-loopback HTTP bridge is refused by index without echoing its value", () => {
  const unsafe = "http://example.com:29327";
  let message: string | undefined;
  try {
    parseHandOver(JSON.stringify({ shop: ["https://example.com", unsafe] }));
  } catch (error) {
    assert.ok(error instanceof Error);
    const { message: captured } = error;
    message = captured;
  }
  assert.equal(
    message,
    "WEB_SESSIONS_HAND_OVER entry 0 origin 1 must be HTTPS or HTTP on a loopback host"
  );
  assert.equal(message?.includes(unsafe), false);
});
