// @vitest-environment happy-dom
// @vitest-environment-options {"url":"about:blank"}
// The team page as a whole: what comes first, one control that reads everything again, and what a
// pool that is minutes old says instead of figures.
import assert from "node:assert/strict";

import { act } from "react";
import { test, vi } from "vitest";

import { poolMode, teamForecast } from "../../src/contracts.ts";
import { teamConsole } from "../../ui/fixtures/team.ts";
import type { TeamScene } from "../../ui/fixtures/team.ts";
import { renderModels } from "./models.ts";

const now = Date.UTC(2026, 11, 24, 13, 36);

const settle = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

const open = async (scene: TeamScene) => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(now);
  const host = teamConsole(scene);
  const container = await renderModels(host);
  await settle();
  const headings = () =>
    [...container.querySelectorAll("h1, h2")].map((item) => item.textContent);
  const controls = (label: string) =>
    [...container.querySelectorAll("button")].filter(
      ({ textContent }) => textContent === label
    );
  const text = (panel: string) =>
    container.querySelector(panel)?.textContent ?? "";
  return { container, controls, headings, host, text };
};

const HEADINGS = [
  "Left right now",
  "Projected spare quota",
  "Health",
  "Latest Claude limits",
  "How much are we using?",
  "By team",
  "Weekly tool usage",
  "Do we have enough accounts?",
];

test("balances come first, then the dials, and the planning advice follows the forecast", async () => {
  const { container, headings } = await open("warning");
  assert.deepEqual(headings(), HEADINGS);
  const last = [...container.querySelectorAll("[data-gateway-team]")].at(-1);
  assert.match(last?.textContent ?? "", /21 s of Watch/u);
});

test("one Refresh reads every panel again but the forecast, and no heading leaves meanwhile", async () => {
  const { controls, headings, host, text } = await open("figures");
  assert.equal(text('[data-gateway-team="planning"]'), "");
  const [refresh, ...others] = controls("Refresh");
  assert.ok(refresh !== undefined);
  assert.equal(others.length, 0);
  assert.equal(controls("Try again").length, 0);
  const first = host.calls
    .map(({ functionId }) => functionId)
    .filter((id) => id !== poolMode.id);
  assert.equal(first.length, 8);
  act(() => {
    refresh.click();
  });
  const meanwhile = HEADINGS.filter((name) => name !== "By team");
  assert.deepEqual(headings(), meanwhile);
  await settle();
  const again = host.calls.slice(-8).map(({ functionId }) => functionId);
  assert.equal(host.calls.length, 17);
  assert.deepEqual(again.toSorted(), first.toSorted());
  assert.ok(!again.includes(teamForecast.id));
  assert.deepEqual(headings(), HEADINGS);
});

test("each failed panel offers Try again, and the pool line leaves that to Refresh", async () => {
  const { controls, text } = await open("failed");
  assert.equal(controls("Refresh").length, 1);
  assert.match(text(".gateway-ui-team-line"), /unavailableRefresh$/u);
  // The dials, Health, Claude limits, usage, tools and the planning time.
  assert.equal(controls("Try again").length, 6);
});

test("a pool that is minutes old keeps its headings and says when figures come", async () => {
  const { headings, text } = await open("young");
  assert.deepEqual(
    headings(),
    HEADINGS.filter((name) => name !== "By team")
  );
  assert.match(
    text('[aria-label="Left right now"]'),
    /No balances right now\. The next are due after .*45/u
  );
  assert.match(
    text('[data-gateway-team="gauges"]'),
    /needs two complete weeks/u
  );
  assert.match(
    text('[data-gateway-team="health"]'),
    /2 of 2 healthyNot known yet.*two quarter hours in a row/u
  );
  assert.match(
    text('[data-gateway-team="usage"]'),
    /first figures come about an hour after the first full day/u
  );
  assert.match(text('[data-gateway-team="tools"]'), /can come on Tuesdays/u);
});
