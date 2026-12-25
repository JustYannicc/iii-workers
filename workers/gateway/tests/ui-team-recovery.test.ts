// A pool that is replaced closes every tab's connection. The panels of a tab that stays open read
// again by themselves once it is back, and go on until the new pool answers.
import assert from "node:assert/strict";

import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { ForecastAdditionLimit } from "health-contract/forecast-view";
import { consoleClient } from "iii-effect-ui";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { onTestFinished, test, vi } from "vitest";

import {
  teamForecast,
  teamGauges,
  teamHealth,
} from "../src/team/panels-contract.ts";
import {
  RECOVERY_MOST_MS,
  RECOVERY_MS,
  SETTLED_MS,
} from "../ui/src/team/fresh-read.ts";
import type { Panel } from "../ui/src/team/fresh-read.ts";
import { forecastFor, gauges, health } from "../ui/src/team/panels-state.ts";

const answers = new Map<string, unknown>([
  [teamGauges.id, { from: "nobody" }],
  [
    teamHealth.id,
    { asOf: Date.UTC(2026, 11, 14, 12, 0), incidents: [], providers: [] },
  ],
]);

const encodeForecast = Schema.encodeSync(
  Schema.toCodecJson(teamForecast.error ?? Schema.Never)
);

const wait = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
};

/** How long a page keeps an atom nothing uses, as `@effect/atom-react` sets it. */
const UNUSED_MS = 400;

const pause = async (ms: number) => {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  setTimeout(resolve, ms, undefined);
  await promise;
};

const open = async <A>(
  {
    panel,
    retry: again,
  }: {
    readonly panel: Atom.Atom<Panel<A>>;
    readonly retry: Atom.Writable<unknown, undefined>;
  },
  { failsAfter = 0, up: started = true } = {}
) => {
  vi.useFakeTimers({
    toFake: ["Date", "performance", "setTimeout", "clearTimeout"],
  });
  let up = started;
  const console = fakeConsole(async (id) => {
    if (!up) {
      if (failsAfter > 0) {
        await pause(failsAfter);
      }
      throw new Error("starting");
    }
    if (id === teamForecast.id) {
      throw typedFailure(
        id,
        encodeForecast(
          new ForecastAdditionLimit({
            maxAdded: 8,
            message: "The addition exceeds this pool's forecast limit",
          })
        )
      );
    }
    return answers.get(id);
  });
  const registry = AtomRegistry.make({
    defaultIdleTTL: UNUSED_MS,
    initialValues: [[consoleClient, console.iii]],
  });
  registry.mount(panel);
  onTestFinished(() => {
    registry.dispose();
    vi.useRealTimers();
  });
  await wait(0);
  return {
    calls: () => console.calls.length,
    kind: () => registry.get(panel).kind,
    lose: () => {
      up = false;
    },
    retry: () => {
      registry.set(again, undefined);
    },
    replace: async () => {
      up = false;
      console.connection("reconnecting");
      console.connection("connected");
      await wait(0);
    },
    start: () => {
      up = true;
    },
  };
};

test("a panel reads again after a reconnect and until the new pool answers, then rests", async () => {
  const tab = await open(health);
  assert.equal(tab.kind(), "shown");
  await tab.replace();
  await wait(SETTLED_MS);
  assert.equal(tab.kind(), "failed");
  await wait(RECOVERY_MS);
  assert.equal(tab.kind(), "failed");
  assert.equal(tab.calls(), 3);
  tab.start();
  await wait(2 * RECOVERY_MS);
  assert.equal(tab.kind(), "shown");
  assert.equal(tab.calls(), 4);
  await wait(RECOVERY_MOST_MS);
  assert.equal(tab.calls(), 4);
  // The next replacement is no different.
  await tab.replace();
  tab.start();
  await wait(SETTLED_MS);
  assert.equal(tab.kind(), "shown");
  assert.equal(tab.calls(), 5);
});

test("a pool that stays away is asked less and less often", async () => {
  const tab = await open(health);
  await tab.replace();
  await wait(SETTLED_MS + 10 * RECOVERY_MOST_MS);
  assert.equal(tab.kind(), "failed");
  assert.ok(tab.calls() < 18, `${tab.calls()} reads in fifty minutes`);
  tab.start();
  await wait(RECOVERY_MOST_MS);
  assert.equal(tab.kind(), "shown");
});

test("connections the console drops at once start no read", async () => {
  const tab = await open(health);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one attempt after the other, as the SDK makes them.
    await tab.replace();
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await wait(SETTLED_MS / 2);
  }
  assert.equal(tab.calls(), 1);
  assert.equal(tab.kind(), "shown");
  await wait(SETTLED_MS);
  assert.equal(tab.calls(), 2);
});

test("a panel that reads only when asked also reads after a reconnect", async () => {
  const tab = await open(gauges);
  const before = tab.calls();
  await tab.replace();
  await wait(SETTLED_MS);
  assert.ok(tab.calls() > before);
});

test("a refusal of what was asked is not asked again", async () => {
  const tab = await open(AtomRegistry.make().get(forecastFor(1000)));
  assert.equal(tab.kind(), "failed");
  await tab.replace();
  tab.start();
  await wait(SETTLED_MS);
  const settled = tab.calls();
  await wait(RECOVERY_MOST_MS);
  assert.equal(tab.calls(), settled);
});

for (const failsAfter of [1000, 5000, 25_000]) {
  test(`reads that fail after ${failsAfter} ms are also made less and less often`, async () => {
    const tab = await open(health, { failsAfter });
    await tab.replace();
    await wait(20 * 60_000);
    assert.ok(tab.calls() <= 9, `${tab.calls()} reads in twenty minutes`);
  });

  test(`once the new pool answered, a later read that fails after ${failsAfter} ms is not made again`, async () => {
    const tab = await open(health, { failsAfter });
    await tab.replace();
    tab.start();
    await wait(5 * RECOVERY_MS);
    assert.equal(tab.kind(), "shown");
    tab.lose();
    tab.retry();
    const before = tab.calls();
    await wait(20 * 60_000);
    assert.equal(tab.kind(), "failed");
    assert.equal(tab.calls(), before);
  });
}

test("each reconnect starts with the short wait again", async () => {
  const tab = await open(health, { failsAfter: 1000 });
  await tab.replace();
  await wait(20 * 60_000);
  await tab.replace();
  await wait(SETTLED_MS + 1000);
  const before = tab.calls();
  await wait(RECOVERY_MS);
  assert.equal(tab.calls(), before + 1);
});

test("a first read that fails without a reconnect is not made again", async () => {
  const tab = await open(health, { failsAfter: 1000, up: false });
  await wait(20 * 60_000);
  assert.equal(tab.kind(), "failed");
  assert.equal(tab.calls(), 1);
});

test("a retry by hand takes the place of the one that was waiting", async () => {
  const tab = await open(health, { failsAfter: 1000 });
  await tab.replace();
  await wait(SETTLED_MS + 1000 + RECOVERY_MS / 2);
  assert.equal(tab.kind(), "failed");
  tab.retry();
  const before = tab.calls();
  await wait(RECOVERY_MS / 2 + 1);
  // The old timer would have fired by now.
  assert.equal(tab.calls(), before);
  tab.start();
  await wait(2 * RECOVERY_MS + 1000);
  assert.equal(tab.kind(), "shown");
  assert.equal(tab.calls(), before + 1);
});

test("the answer from before a reconnect does not count as the new pool's", async () => {
  const tab = await open(health);
  assert.equal(tab.kind(), "shown");
  await tab.replace();
  await wait(SETTLED_MS);
  const failed = tab.calls();
  await wait(RECOVERY_MS);
  assert.equal(tab.calls(), failed + 1);
});
