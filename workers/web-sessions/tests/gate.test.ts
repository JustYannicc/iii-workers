// Every way to a site goes through the gate, and the gate asks the account's route first: an
// account set to a route that is not available gets no tab and sends nothing, whichever function
// is called, so a path added later cannot forget the route.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import { call } from "iii-effect";

import {
  check,
  discover,
  download,
  json,
  register,
  run,
  signIn,
} from "../src/contracts.ts";
import { followOffSite, openTab, sendAs } from "../src/gate.ts";
import { saveAccount } from "../src/records.ts";
import { settings } from "../src/settings.ts";
import { fakeBrowser } from "./fake-browser.ts";
import { defaults, harness, sweepNow } from "./harness.ts";
import {
  describeStandIn,
  PASSWORD,
  startStandIn,
  USER,
} from "./stand-in/site.ts";

const SOURCE = new URL("../src/", import.meta.url);

await test("only the gate opens a tab or sends a request to a site", () => {
  // The browser's `open`, the session's HTTP call, the off-site follow, and the HTTP client
  // itself: each is called from the gate (or, for the client, from the calls the gate makes).
  const allowed: Readonly<Record<string, readonly string[]>> = {
    "callAsSession(": ["gate.ts"],
    "plainDownload(": ["gate.ts"],
    ".open(": ["gate.ts"],
    "undiciFetch(": ["http.ts"],
  };
  const files = readdirSync(SOURCE).filter((f) => f.endsWith(".ts"));
  for (const [call_, where] of Object.entries(allowed)) {
    const found = files.filter((f) =>
      readFileSync(new URL(f, SOURCE), "utf-8").includes(call_)
    );
    assert.deepEqual(
      found,
      where,
      `${call_} is called from ${found.join(", ")}`
    );
  }
});

const route = {
  "stand-in/personal": { egress: "home", runs_on: "engine" as const },
};

await test("the gate itself: no tab, no call, no file for an account whose route is not available", async () => {
  const browser = fakeBrowser();
  const env = Layer.mergeAll(
    browser.layer,
    settings.of({ ...defaults, routes: route })
  );
  /** The tag a refusal carries, or ok. */
  const outcome = async <A, E extends { readonly _tag: string }>(
    effect: Effect.Effect<A, E, Layer.Success<typeof env>>
  ) => {
    const r = await Effect.runPromise(
      Effect.result(effect).pipe(Effect.provide(env))
    );
    return r._tag === "Success" ? "ok" : r.failure._tag;
  };
  const described = describeStandIn("https://shop.example.com");
  const tab = await outcome(
    Effect.scoped(
      openTab(described, "personal", { ttlMs: 1000, visible: false })
    )
  );
  const sent = await outcome(
    sendAs(
      described,
      "personal",
      { cookies: [], saved_at: "", storage: {} },
      "GET",
      new URL("https://shop.example.com/api/cart"),
      undefined,
      {}
    )
  );
  const file = await outcome(
    followOffSite(
      described,
      "personal",
      new URL("https://files.example.com/a.pdf"),
      1000
    )
  );
  assert.deepEqual(
    [tab, sent, file],
    ["RouteUnavailable", "RouteUnavailable", "RouteUnavailable"]
  );
  assert.equal(browser.opened.count, 0, "no tab opened");
});

/** The tag of the failure a call ends in. */
const tag = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>
) => Effect.flip(effect).pipe(Effect.map((e) => e._tag));

const site = await startStandIn();
const vault = { SHOP_PW: PASSWORD, SHOP_USER: USER };
const login = { password: "secret://SHOP_PW", username: "secret://SHOP_USER" };

await test("every function that reaches a site refuses an account whose route is not available, with no tab and no request", async () => {
  const h = harness({ settings: { routes: route }, vault });
  const sent = site.requests.length;
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      // A connected account with a stored session: anything that opened it would have something
      // to restore.
      yield* saveAccount({
        account: "personal",
        site: "stand-in",
        state: "connected",
      });
      h.kept.set("stand-in/personal", {
        cookies: [{ name: "sid", value: "s-1" }],
        hosts: [site.origin],
        saved_at: "2026-12-12T00:00:00.000Z",
        storage: {},
      });
      const as = { account: "personal", site: "stand-in" } as const;
      return {
        check: yield* tag(call(check, as)),
        discover: yield* tag(call(discover, as)),
        download: yield* tag(
          call(download, { ...as, path: "/api/tickets/T1.pdf" })
        ),
        json: yield* tag(
          call(json, { ...as, method: "GET", path: "/api/cart" })
        ),
        run: yield* tag(
          call(run, {
            ...as,
            intent: "read",
            steps: [{ do: "go", path: "/cart" }],
          })
        ),
        signInByPerson: yield* tag(call(signIn, as)),
        signInFromVault: yield* tag(call(signIn, { ...as, login })),
        sweep: yield* call(sweepNow, {}),
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    check: "RouteUnavailable",
    discover: "RouteUnavailable",
    download: "RouteUnavailable",
    json: "RouteUnavailable",
    run: "RouteUnavailable",
    signInByPerson: "RouteUnavailable",
    signInFromVault: "RouteUnavailable",
    sweep: { checked: 0, unroutable: 1 },
  });
  assert.equal(h.browser.opened.count, 0, "no tab opened");
  assert.equal(site.requests.length - sent, 0, "nothing reached the site");
});

await site.close();
