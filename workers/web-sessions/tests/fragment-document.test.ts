// Run the stock adapter's scripts on a page that still shows the old view while navigating.
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";

import { Effect, Fiber, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { execute, navigate, start, stop } from "../src/browser-contracts.ts";
import { stockBrowser } from "../src/browser-stock.ts";
import { Browser, STEP_MS } from "../src/browser.ts";
import { Pace } from "../src/pace.ts";
import { empty } from "../src/saved.ts";
import { runSteps } from "../src/steps.ts";
import { until } from "./harness.ts";

const origin = "https://shop.example.com";
const site = {
  endpoints: [],
  fragments: ["home/*"],
  id: "shop",
  name: "Shop",
  origins: [origin],
  pages: ["/", "/*/app"],
  signed_in: { css: ".member", path: "/" },
};
const steps = [
  { do: "fragment", fragment: "home/dashboard" },
  { as: "page", do: "read", fields: { heading: { css: "h1" } } },
] as const;

const exercise = async (timing: "slow" | "stuck" | "timed_out") => {
  const location = new URL("/shop/app?language=de#previous", origin);
  const reads: string[] = [];
  const visits: string[] = [];
  let looks = 0;
  let turns = 0;
  let timeOrigin = 1;
  const document = {
    get readyState() {
      if (visits.length === 2 && location.href !== "about:blank") {
        looks += 1;
      }
      return "complete";
    },
    querySelectorAll: () => [],
    querySelector: () => {
      const textContent = timeOrigin === 3 ? "New" : "Old";
      reads.push(textContent);
      return {
        tagName: "H1",
        cloneNode: () => ({ querySelectorAll: () => [], textContent }),
      };
    },
  };
  Object.assign(location, {
    replace: (address: string) => {
      assert.equal(address, "about:blank");
      location.href = address;
      timeOrigin = 2;
    },
  });
  const worker = serve(
    implement(start, () => Effect.succeed({ session_id: "tab" })),
    implement(stop, () => Effect.succeed({ ok: true })),
    implement(navigate, ({ url }) => {
      visits.push(url);
      if (visits.length === 2) {
        assert.equal(location.href, "about:blank");
        location.href = url;
        timeOrigin = 1;
      }
      return Effect.succeed({
        ok: true,
        url: location.href,
        timed_out: timing === "timed_out" && visits.length === 2,
      });
    }),
    implement(execute, ({ code }) =>
      Effect.promise(async () => {
        if (looks >= 3 && timing === "slow") {
          timeOrigin = 3;
        }
        const answer: unknown = await runInNewContext(
          `(async () => { ${code} })()`,
          {
            URL,
            document,
            location,
            performance: { timeOrigin },
          }
        );
        return {
          ok: true,
          result: Schema.decodeUnknownSync(Schema.Json)(
            structuredClone(answer)
          ),
        };
      })
    )
  ).pipe(Layer.provideMerge(testLayer({ name: "web-sessions" })));
  const result = await Effect.runPromise(
    Effect.gen(function* run() {
      const tab = yield* (yield* Browser).open({
        visible: false,
        ttlMs: 10_000,
      });
      const task = yield* Effect.forkChild(
        Effect.result(
          runSteps(
            tab,
            site,
            "personal",
            steps,
            { gapMs: 0, mostWaitMs: 1000 },
            empty
          )
        )
      );
      yield* until(
        "the fragment's document or its deadline",
        TestClock.adjust(timing === "stuck" ? STEP_MS : 250).pipe(
          Effect.map(() => task.pollUnsafe())
        ),
        (exit) => exit !== undefined
      );
      return yield* Fiber.join(task);
    }).pipe(
      Effect.scoped,
      Effect.provideService(Pace, {
        turn: () =>
          Effect.sync(() => {
            turns += 1;
          }),
      }),
      Effect.provide(
        Layer.merge(stockBrowser.pipe(Layer.provide(worker)), TestClock.layer())
      )
    )
  );
  assert.equal(turns, 2);
  assert.deepEqual(visits, [
    `${origin}/`,
    `${origin}/shop/app?language=de#home/dashboard`,
  ]);
  return { result, reads, looks, address: location.href };
};

test("a slow view takes several looks and only the new document is read", async () => {
  const { result, reads, looks } = await exercise("slow");
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(looks >= 4);
  assert.deepEqual(reads, ["New"]);
  assert.deepEqual(result.success.results.page, { heading: "New" });
});

test("a view that never leaves the old document expires within the step budget", async () => {
  const { result, reads, looks } = await exercise("stuck");
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "BrowserFailed",
    JSON.stringify(result)
  );
  assert.ok(looks <= STEP_MS / 100 + 1);
  assert.deepEqual(reads, []);
});

test("a navigation timeout leaves an empty tab and no read", async () => {
  const { result, reads, address } = await exercise("timed_out");
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "BrowserFailed",
    JSON.stringify(result)
  );
  assert.equal(address, "about:blank");
  assert.deepEqual(reads, []);
});
