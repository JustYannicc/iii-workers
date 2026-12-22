import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { check, register, run } from "../src/contracts.ts";
import { saveAccount } from "../src/records.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness, until } from "./harness.ts";

const app = "https://shop.example.com";
const provider = "https://login.example.com";
const who = { account: "personal", site: "stand-in" };
const key = "stand-in/personal";
const site = {
  id: who.site,
  name: "Shop",
  endpoints: [],
  pages: ["/", "/orders"],
  signed_in: { css: "main", path: "/" },
};

const movingPage = async (
  mode: "run" | "check",
  movement: "once" | "always" | "away"
) => {
  let reads = 0;
  let moves = 0;
  const visits: string[] = [];
  const browser = fakeBrowser({
    beforeCookies: () => {
      reads += 1;
    },
    beforeProbe: async (url) => {
      await Promise.resolve();
      if (reads === moves || (moves > 0 && movement !== "always")) {
        return;
      }
      moves += 1;
      if (movement === "away") {
        return `${provider}/done`;
      }
      return url.pathname === "/done" ? `${app}/orders` : `${app}/done`;
    },
    send: async (url) => {
      visits.push(url.href);
      return await Promise.resolve(
        new Response("<main>Member</main>", {
          headers: {
            "set-cookie": `page=${url.pathname === "/done" ? "rotated" : "stale"}; Path=/`,
          },
        })
      );
    },
  });
  const initial = { cookies: [], saved_at: "", storage: {} };
  const h = harness({ browser, testClock: true });
  const result = await h.run(
    Effect.gen(function* exercise() {
      yield* call(register, {
        ...site,
        origins: movement === "away" ? [app, provider] : [app],
      });
      yield* saveAccount({ ...who, state: "connected" });
      h.kept.set(key, initial);
      const action =
        mode === "check"
          ? call(check, who).pipe(Effect.asVoid)
          : call(run, {
              ...who,
              intent: "read",
              steps: [{ do: "go", path: "/orders" }],
            }).pipe(Effect.asVoid);
      const task = yield* Effect.forkChild(action);
      yield* until(
        "the snapshot",
        TestClock.adjust(250).pipe(Effect.map(() => task.pollUnsafe())),
        (exit) => exit !== undefined
      );
      yield* Fiber.join(task);
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return {
    reads,
    visits,
    initial,
    saved: h.kept.get(key),
    event: h.events.find(
      (e) => e.action === (mode === "check" ? check.id : run.id)
    ),
  };
};

for (const mode of ["run", "check"] as const) {
  test(`a ${mode} reads the rotated cookie again after a path change`, async () => {
    const r = await movingPage(mode, "once");
    assert.equal(r.saved?.cookies[0]?.value, "rotated");
    assert.equal(r.reads, 2);
    assert.deepEqual(r.visits, [
      mode === "check" ? `${app}/` : `${app}/orders`,
      `${app}/done`,
    ]);
  });

  for (const movement of ["always", "away"] as const) {
    test(`a ${mode} keeps the saved session when the page keeps moving (${movement})`, async () => {
      const r = await movingPage(mode, movement);
      assert.equal(r.saved, r.initial);
      assert.equal(r.reads, movement === "away" ? 1 : 3);
      assert.partialDeepStrictEqual(r.event, {
        web: { unread_origins: [app] },
      });
    });
  }
}
