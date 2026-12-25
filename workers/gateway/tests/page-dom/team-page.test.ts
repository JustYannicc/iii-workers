// @vitest-environment happy-dom
// @vitest-environment-options {"url":"about:blank"}
// The team page as a whole: what comes first, one control that reads everything again, and what a
// pool that is minutes old says instead of figures.
import assert from "node:assert/strict";

import * as Schema from "effect/Schema";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import {
  poolMode,
  teamForecast,
  teamGauges,
  TeamNotConfigured,
} from "../../src/contracts.ts";
import { teamAnswers } from "../../ui/fixtures/team.ts";
import type { TeamScene } from "../../ui/fixtures/team.ts";
import { renderModels } from "./models.ts";

const now = Date.UTC(2026, 11, 24, 13, 36);

const settle = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

const open = async (scene: TeamScene, answer = teamAnswers(scene)) => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(now);
  const host = fakeConsole(answer);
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
    /No current balances\. A new pool’s first ones come when a quarter hour/u
  );
  assert.match(
    text('[data-gateway-team="gauges"]'),
    /needs two complete weeks/u
  );
  assert.match(
    text('[data-gateway-team="health"]'),
    /2 of 2 healthyUnknown.*two quarter hours in a row/u
  );
  assert.match(
    text('[data-gateway-team="usage"]'),
    /first figures come about an hour after its first full day, once three people/u
  );
  assert.match(text('[data-gateway-team="tools"]'), /can come on Tuesdays/u);
});

test("a Refresh asks no panel twice, and leaves a dial replay that is still running alone", async () => {
  const answer = teamAnswers("figures");
  const never = Promise.withResolvers<undefined>();
  let held = false;
  const { controls, host } = await open("figures", async (id, payload) => {
    if (held && id === teamGauges.id) {
      await never.promise;
    }
    return answer(id, payload);
  });
  const reads = (id: string) =>
    host.calls.filter(({ functionId }) => functionId === id).length;
  const refresh = () => {
    act(() => {
      controls("Refresh")[0]?.click();
    });
  };
  held = true;
  refresh();
  refresh();
  refresh();
  await settle();
  assert.equal(host.calls.length, 17);
  refresh();
  await settle();
  // The other seven were read again, the running replay was not.
  assert.equal(host.calls.length, 24);
  assert.equal(reads(teamGauges.id), 2);
});

test("a gateway without a team pool draws nothing, also when a pool goes away", async () => {
  const gone = Schema.encodeSync(Schema.toCodecJson(TeamNotConfigured))(
    new TeamNotConfigured()
  );
  const answer = teamAnswers("figures");
  let configured = false;
  const respond: typeof answer = (id, payload) => {
    if (configured || id === poolMode.id) {
      return answer(id, payload);
    }
    throw typedFailure(id, gone);
  };
  const never = await open("figures", respond);
  assert.equal(never.container.textContent, "");
  configured = true;
  const { container, controls } = await open("figures", respond);
  assert.match(container.textContent, /Health/u);
  configured = false;
  act(() => {
    controls("Refresh")[0]?.click();
  });
  await settle();
  assert.equal(container.textContent, "");
});
