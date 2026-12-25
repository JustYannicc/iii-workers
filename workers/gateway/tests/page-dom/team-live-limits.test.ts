// @vitest-environment happy-dom
// @vitest-environment-options {"url":"about:blank"}
import assert from "node:assert/strict";

import type { LimitRow, LiveReport } from "health-contract/live-limits";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { poolMode, teamLiveLimits } from "../../src/contracts.ts";
import { renderModels } from "./models.ts";

const at = Date.UTC(2026, 9, 1);
const minute = 60_000;
const quarter = 15 * minute;
const band = {
  provider: "claude",
  name: "Weekly",
  total: 1,
  measured: 1,
  without: 0,
  cadence: "quarter",
  upper: 50,
} as const;
const session = {
  provider: "claude",
  name: "Session",
  total: 3,
  measured: 2,
  without: 0,
  cadence: "live",
  observedAt: at,
  validUntil: at + 2 * minute,
  nextReset: at + 130 * minute,
  resetTogether: false,
  percent: 62.25,
} as const;
const snapshot = (...rows: LimitRow[]): LiveReport => ({
  asOf: at,
  expiresAt: at + quarter,
  reservePercent: 45,
  rows,
});

const mount = async (answer: () => LiveReport | Promise<LiveReport>) => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(at);
  let calls = 0;
  const host = fakeConsole(async (id) => {
    if (id === poolMode.id) {
      return { mode: "team" };
    }
    if (id === teamLiveLimits.id) {
      calls += 1;
      return await answer();
    }
    throw new Error("Unrelated source offline");
  });
  const container = await renderModels(host);
  const block = () => container.querySelector('[aria-label="Left right now"]');
  return { block, calls: () => calls };
};

/** The heading stays and says when the next balances come, without a figure. */
const noBalances = (panel: Element | null) => {
  const text = panel?.textContent ?? "";
  assert.match(text, /^Left right nowNo balances right now\. .* after /u);
  assert.doesNotMatch(text, /%/u);
};

const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

test("a singleton band across the reserve has no finer label, hover, reset or account detail", async () => {
  const { block, calls } = await mount(() => snapshot(band));
  const panel = block();
  assert.ok(panel);
  assert.match(
    panel.textContent ?? "",
    /Updated every 15 minutes for small teams/u
  );
  assert.match(panel.textContent ?? "", /Weekly40–50% left/u);
  assert.doesNotMatch(panel.innerHTML, /45%|reset|points|Fable/iu);
  assert.equal(panel.querySelector('button, [role="tooltip"]'), null);
  const bar = panel.querySelector('[data-level="reserve"]');
  assert.ok(bar);
  assert.equal(
    bar.querySelector<HTMLElement>(".pool-live-fill")?.style.width,
    "40%"
  );
  assert.ok(bar.querySelector(".pool-live-band"));
  await advance(quarter - 1);
  assert.equal(calls(), 1);
  await advance(1);
  assert.equal(calls(), 2);
  noBalances(block());
});

test("a pooled live row restores points only for a common reset and hides stale rows independently", async () => {
  const { block } = await mount(() =>
    snapshot(
      { ...session, validUntil: at + 4000 },
      {
        ...session,
        provider: "codex",
        name: "Weekly",
        resetTogether: true,
        percent: 0,
      },
      { ...band, name: "Opus", upper: 10, measured: 5, total: 6 }
    )
  );
  const panel = block();
  assert.ok(panel);
  assert.equal(panel.querySelectorAll("h3").length, 2);
  assert.equal(panel.querySelectorAll(".pool-live-pooled").length, 3);
  assert.match(
    panel.textContent ?? "",
    /Session62% left2 of 3 accountsNext reset in 2h 10m/u
  );
  assert.match(panel.textContent ?? "", /Opus0–10% left5 of 6 accounts/u);
  const [first, second] =
    panel.querySelectorAll<HTMLElement>('[role="tooltip"]');
  assert.ok(first && second);
  act(() => {
    panel.querySelector("button")?.click();
  });
  assert.equal(first.hidden, false);
  assert.match(first.textContent ?? "", /62\.25% left/u);
  assert.doesNotMatch(first.textContent ?? "", /points/u);
  assert.match(second.textContent ?? "", /\+100 points/u);
  await advance(4000);
  assert.doesNotMatch(block()?.textContent ?? "", /Session/u);
  assert.match(block()?.textContent ?? "", /Weekly0% left/u);
  assert.match(block()?.textContent ?? "", /Opus0–10% left/u);
});

test("visible rereads do not overlap or retain a failed balance, and resume after a suspended timer", async () => {
  const next = Promise.withResolvers<LiveReport>();
  let first = true;
  const { calls, block } = await mount(async () => {
    if (first) {
      first = false;
      return snapshot({ ...session, nextReset: at + minute });
    }
    return await next.promise;
  });
  assert.ok(block());
  // A suspended tab can return after the deadline before timers run.
  vi.setSystemTime(at + minute);
  assert.equal(calls(), 1);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
  });
  assert.equal(calls(), 2);
  noBalances(block());
  await advance(20_000);
  assert.equal(calls(), 2);
  await act(async () => {
    next.reject(new Error("Offline"));
    await Promise.resolve();
  });
  noBalances(block());
  await advance(minute);
  assert.equal(calls(), 3);
});

test("a balance stays on screen while the next read is on its way, and only until it runs out", async () => {
  const next = Promise.withResolvers<LiveReport>();
  let first = true;
  const { calls, block } = await mount(async () => {
    if (first) {
      first = false;
      return snapshot(session, {
        ...session,
        name: "Weekly",
        validUntil: at + minute + 10_000,
      });
    }
    return await next.promise;
  });
  await advance(minute);
  assert.equal(calls(), 2);
  assert.match(block()?.textContent ?? "", /Session62% left.*Weekly62% left/u);
  await advance(10_000);
  assert.match(block()?.textContent ?? "", /Session62% left/u);
  assert.doesNotMatch(block()?.textContent ?? "", /Weekly/u);
  // The page's read gives up after 25 seconds, and a failed one keeps nothing.
  await advance(15_000);
  noBalances(block());
});

test("Fable shows its own next reset only in a live row", async () => {
  const { block } = await mount(() =>
    snapshot(session, band, {
      ...session,
      name: "Fable",
      percent: 14,
      nextReset: at + 195 * minute,
    })
  );
  const panel = block();
  assert.ok(panel);
  assert.match(
    panel.textContent ?? "",
    /Fable14% left2 of 3 accountsNext reset in 3h 15m/u
  );
  assert.match(
    panel.querySelectorAll('[role="tooltip"]')[1]?.textContent ?? "",
    /Next reset/u
  );
});

test("a row says which subscriptions lack its limit and when no reset is known", async () => {
  const { block } = await mount(() =>
    snapshot(
      { ...session, total: 2, without: 1, nextReset: null },
      { ...band, without: 2 }
    )
  );
  const panel = block();
  assert.ok(panel);
  assert.match(
    panel.textContent ?? "",
    /Session62% left1 without this limitNo reset time yet/u
  );
  assert.match(panel.textContent ?? "", /40–50% left2 without this limit/u);
  assert.doesNotMatch(panel.textContent ?? "", /reset in|2 of 3/iu);
  const tooltip = panel.querySelector('[role="tooltip"]')?.textContent ?? "";
  assert.match(tooltip, /No reset time yet$/u);
});

test("the team's last sliver reads as less than one percent, and nothing left as zero", async () => {
  const sliver = await mount(() => snapshot({ ...session, percent: 0.4 }));
  assert.match(sliver.block()?.textContent ?? "", /Session<1% left/u);
  const empty = await mount(() => snapshot({ ...session, percent: 0 }));
  assert.match(empty.block()?.textContent ?? "", /Session0% left/u);
});
