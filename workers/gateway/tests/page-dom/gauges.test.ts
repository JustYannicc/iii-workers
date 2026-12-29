// @vitest-environment happy-dom
// @vitest-environment-options {"url":"about:blank"}
import assert from "node:assert/strict";

import { Schema } from "effect";
import { constVoid } from "effect/Function";
import { severalRequests } from "health-contract/forecast-view";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { onTestFinished, test, vi } from "vitest";

import { poolMode } from "../../src/pool-contracts.ts";
import {
  GaugeRetry,
  teamForecast,
  teamGauges,
} from "../../src/team/panels-contract.ts";
import { SAMPLE_NOW, sampleList } from "../../ui/fixtures/sample.ts";
import { formatMoment } from "../../ui/src/pool/moments.ts";
import { WeeklyGauges } from "../../ui/src/pool/weekly-gauges.tsx";
import { ProviderGauge } from "../../ui/src/team/gauge-panel.tsx";
import type { PageGauges } from "../../ui/src/team/panels-state.ts";
import { renderModels } from "./models.ts";

const at = Date.UTC(2026, 9, 1);
const estimate = {
  provider: "codex",
  state: "limited",
  weeks: 2,
  observedAt: at,
  expiresAt: at + 8000,
  sparePercent: 37,
  reservePercent: 20,
  relation: "above",
  distancePoints: 17,
  additional: 0,
  additionalAtZero: 0,
  bound: "weekly",
  window: "week",
  bindingAt: null,
} as const;

const mount = async (
  answer: () => PageGauges,
  forecast?: typeof teamForecast.output.Type
) => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(at);
  const host = fakeConsole((id) => {
    switch (id) {
      case poolMode.id: {
        return { mode: "team" };
      }
      case teamGauges.id: {
        return answer();
      }
      case teamForecast.id: {
        return forecast ?? { asOf: null, enrolled: null, stages: [] };
      }
      default: {
        throw new Error("Unrelated source offline");
      }
    }
  });
  const container = await renderModels(host);
  const button = (label: string) => {
    const item = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === label
    );
    assert.ok(item, container.textContent ?? "");
    return item;
  };
  const click = async (label: string) => {
    await act(async () => {
      button(label).click();
      await Promise.resolve();
    });
  };
  const reads = () =>
    host.calls
      .filter(
        ({ functionId }) =>
          functionId === teamGauges.id || functionId === teamForecast.id
      )
      .map(({ functionId }) => functionId);
  const panel = () => {
    const element = container.querySelector('[data-gateway-team="gauges"]');
    assert.ok(element, container.textContent ?? "");
    return element;
  };
  return { click, reads, panel, container, button, host };
};

const changeAddition = async (input: HTMLInputElement, value: number) => {
  await act(async () => {
    Reflect.set(
      window.HTMLInputElement.prototype,
      "value",
      String(value),
      input
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

for (const maxAdded of [8, 20, 35, 50] as const) {
  test(`Plan stays visible and accepts at most ${maxAdded} more people`, async () => {
    const { click, reads, container, button } = await mount(
      () => ({ providers: [estimate] }),
      { asOf: null, enrolled: null, stages: [], maxAdded }
    );
    await click("Show forecast");
    const input = container.querySelector<HTMLInputElement>(
      '[data-gateway-team="forecast"] input'
    );
    assert.ok(input);
    assert.equal(input.placeholder, `1 to ${maxAdded}`);
    assert.ok(
      container.textContent?.includes(`up to ${maxAdded} additional people`)
    );
    await changeAddition(input, maxAdded + 1);
    assert.equal(button("Plan").disabled, true);
    await click("Plan");
    assert.deepEqual(reads(), [teamGauges.id, teamForecast.id]);
    await changeAddition(input, maxAdded);
    assert.equal(button("Plan").disabled, false);
    await click("Plan");
    assert.deepEqual(reads(), [
      teamGauges.id,
      teamForecast.id,
      teamForecast.id,
    ]);
  });
}

test("the forecast opts into minimums and explains the exact and weekly-only limits", async () => {
  const review = {
    provider: "codex",
    paid: 3,
    healthy: 3,
    quality: "review",
    reason: null,
    required: null,
    additional: null,
    monthlyUsd: null,
    baseline: null,
    demand: null,
    weeklyGap: null,
    peakGap: null,
    bindingAt: null,
    exactNotComputed: true,
  } as const;
  const { click, container, host, button } = await mount(
    () => ({ providers: [estimate] }),
    {
      asOf: at,
      enrolled: 5,
      maxAdded: 50,
      maxWithMinimum: 1000,
      stages: [
        {
          headcount: 5,
          monthEndUsd: null,
          incrementalMonthlyUsd: null,
          annualUsd: null,
          providers: [{ ...review, minimumAccounts: 137 }],
        },
        {
          headcount: 1005,
          monthEndUsd: null,
          incrementalMonthlyUsd: null,
          annualUsd: null,
          providers: [review],
        },
      ],
    }
  );
  await click("Show forecast");

  const forecast = container.querySelector('[data-gateway-team="forecast"]');
  assert.ok(forecast);
  const input = forecast.querySelector<HTMLInputElement>("input");
  assert.ok(input);
  assert.equal(input.placeholder, "1 to 1000");
  assert.match(forecast.textContent ?? "", /A full forecast allows up to 50/u);
  assert.match(forecast.textContent ?? "", /requests above 50 and up to 1000/u);
  assert.match(
    forecast.textContent ?? "",
    /Placement and cost are not computed/u
  );
  assert.equal(
    forecast.querySelector(".pool-chip-short")?.textContent,
    "Not enough"
  );
  assert.match(forecast.textContent ?? "", /≥ 137/u);
  assert.match(forecast.textContent ?? "", /at least 137/u);
  assert.match(
    forecast.textContent ?? "",
    /Team too large for a full forecast./u
  );
  assert.doesNotMatch(
    forecast.textContent ?? "",
    /exact count was not computed/u
  );
  assert.doesNotMatch(forecast.textContent ?? "", /\$\d/u);

  await changeAddition(input, 1001);
  assert.equal(button("Plan").disabled, true);
  await changeAddition(input, 1000);
  assert.equal(button("Plan").disabled, false);
  await click("Plan");
  const forecastCalls = host.calls.filter(
    ({ functionId }) => functionId === teamForecast.id
  );
  assert.deepEqual(
    forecastCalls.map(({ payload }) => payload),
    [
      {
        apart: true,
        gaps: true,
        largeRequests: true,
        minimumAccounts: true,
        severalRequests: true,
        singleAddition: true,
        teamSizes: [],
      },
      {
        apart: true,
        gaps: true,
        largeRequests: true,
        minimumAccounts: true,
        severalRequests: true,
        singleAddition: true,
        teamSizes: [1000],
      },
    ]
  );
});

test("the page says about for more people on Claude, and one account more", async () => {
  const row = {
    provider: "claude",
    paid: 3,
    healthy: 3,
    quality: "ready",
    reason: null,
    required: 3,
    additional: 0,
    monthlyUsd: 600,
    baseline: null,
    demand: null,
    weeklyGap: null,
    peakGap: null,
    bindingAt: null,
  } as const;
  const stage = {
    headcount: 5,
    monthEndUsd: 600,
    incrementalMonthlyUsd: 0,
    annualUsd: 7200,
    providers: [row],
  };
  const { click, container } = await mount(() => ({ providers: [estimate] }), {
    asOf: at,
    enrolled: 5,
    maxAdded: 50,
    stages: [
      stage,
      {
        ...stage,
        headcount: 13,
        monthEndUsd: 1800,
        providers: [{ ...row, required: 9, additional: 6 }],
      },
    ],
  });
  await click("Show forecast");
  const forecast = container.querySelector('[data-gateway-team="forecast"]');
  const text = forecast?.textContent ?? "";
  assert.match(text, /Needed now 3 accounts/u);
  assert.match(text, /At 13 people about 9 accounts \(about 6 more\)/u);
  assert.match(
    text,
    /count at least one account more and look again when half of them are there/u
  );
  assert.match(
    text,
    /Now: \$600 a month · At 13 people: about \$1,800 a month/u
  );
  assert.match(text, /Covered/u);
});

test("Models reads gauges once, expires the needle in place and only starts the forecast on request", async () => {
  const { click, reads, panel, container } = await mount(() => ({
    providers: [estimate],
  }));
  assert.deepEqual(reads(), [teamGauges.id]);
  assert.equal(panel().querySelector("meter")?.getAttribute("value"), "37");
  assert.match(panel().textContent ?? "", /2 weeks of limited history/u);
  assert.ok(
    panel().querySelector('a[href="#/configuration/workers/watch/reserve"]')
  );
  assert.equal(panel().querySelectorAll("dt").length, 5);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(8000);
  });
  assert.deepEqual(reads(), [teamGauges.id]);
  assert.equal(panel().querySelector("meter"), null);
  assert.match(panel().textContent ?? "", /Reading expired/u);
  await click("Refresh");
  assert.deepEqual(reads(), [teamGauges.id, teamGauges.id]);
  assert.equal(panel().querySelector("meter"), null);
  const details = panel().querySelector("[popover]");
  assert.ok(details);
  assert.equal(
    panel().querySelector(".pool-gauge-toggle")?.getAttribute("popovertarget"),
    details.id
  );
  await click("View forecast");
  assert.equal(document.activeElement?.id, "forecast-heading");
  await click("Show forecast");
  assert.deepEqual(reads(), [teamGauges.id, teamGauges.id, teamForecast.id]);
  assert.match(container.textContent ?? "", /Plan for more people/u);
  // Once opened, only the forecast keeps its existing refresh on tab return.
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(1);
  });
  assert.deepEqual(reads(), [
    teamGauges.id,
    teamGauges.id,
    teamForecast.id,
    teamForecast.id,
  ]);
});

test("the reason for a reading no account has room for stays on an open page", async () => {
  const { panel } = await mount(() => ({
    providers: [
      {
        provider: "claude",
        state: "unavailable",
        observedAt: Date.now() - 119_000,
        reason: severalRequests,
      },
    ],
  }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300_000);
  });
  const text = panel().textContent ?? "";
  assert.ok(text.includes("Projection unavailable"), text);
  assert.ok(
    text.includes(`${severalRequests}. The usual number is back by itself`),
    text
  );
  assert.doesNotMatch(text, /Reading expired/u);
});

for (const [reason, label] of [
  ["Quota readings are stale", "Quota readings are stale"],
  ["future_reason", "Projection unavailable"],
] as const) {
  test(`a reason alone (${reason}) expires two minutes after observation without another read`, async () => {
    const { panel, reads, click } = await mount(() => ({
      providers: [
        {
          provider: "claude",
          state: "unavailable",
          observedAt: Date.now() - 119_000,
          reason,
        },
        {
          provider: "codex",
          state: "unavailable",
          observedAt: Date.now(),
          accounts: { measured: 1, unknown: 1 },
        },
      ],
    }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    assert.ok(panel().textContent?.includes(label), panel().textContent ?? "");
    assert.doesNotMatch(panel().textContent ?? "", /future_reason/u);
    assert.equal(panel().querySelector("meter"), null);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    assert.match(panel().textContent ?? "", /Reading expired/u);
    assert.ok(!panel().textContent?.includes(label));
    assert.match(panel().textContent ?? "", /1 of 2 accounts not measured/u);
    assert.deepEqual(reads(), [teamGauges.id]);
    await click("Refresh");
    assert.ok(panel().textContent?.includes(label));
    assert.doesNotMatch(panel().textContent ?? "", /Reading expired/u);
  });
}

test("withheld accounts age out on tab return without a replay", async () => {
  const { panel, reads } = await mount(() => ({
    providers: [
      {
        provider: "claude",
        state: "unavailable",
        observedAt: at,
        accounts: { measured: 9, unknown: 1 },
      },
      {
        provider: "other",
        state: "unavailable",
        observedAt: at,
        accounts: { measured: 0, unknown: 0, unsupported: 1 },
      },
      { provider: "codex", state: "learning", observedAt: at },
      { provider: "new", state: "waiting", observedAt: null },
      { provider: "measured", state: "unavailable", observedAt: at },
      { ...estimate, provider: "old", observedAt: at - 160_000 },
      { ...estimate, provider: "future", observedAt: at + 1000 },
    ],
  }));
  assert.equal(panel().querySelector("meter"), null);
  const text = panel().textContent ?? "";
  assert.match(text, /1 of 10 accounts not measured/u);
  assert.match(text, /Not measured/u);
  assert.match(text, /Projection unavailable/u);
  assert.match(text, /Learning/u);
  assert.match(text, /Waiting/u);
  assert.doesNotMatch(text, /%/u);
  vi.setSystemTime(at + 120_000);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
  });
  assert.doesNotMatch(panel().textContent ?? "", /1 of 10/u);
  assert.deepEqual(reads(), [teamGauges.id]);
});

test("a dial whose answer is over two minutes old stays until Watch ends it", async () => {
  const { panel } = await mount(() => ({
    providers: [{ ...estimate, observedAt: at - 150_000 }],
  }));
  assert.notEqual(panel().querySelector("meter"), null);
});

test("a failed refresh clears capacity, then Try again can show a new shortfall", async () => {
  let calls = 0;
  const { panel, click } = await mount(() => {
    calls += 1;
    if (calls === 2) {
      throw new Error("busy");
    }
    if (calls === 1) {
      return { providers: [estimate] };
    }
    return {
      providers: [
        {
          ...estimate,
          sparePercent: 0,
          relation: "below",
          distancePoints: 20,
          additional: 3,
          additionalAtZero: 2,
        },
      ],
    };
  });
  assert.ok(panel().querySelector("meter"));
  await click("Refresh");
  assert.equal(panel().querySelector("meter"), null);
  assert.doesNotMatch(panel().textContent ?? "", /37%/u);
  const retry = panel().querySelector("button");
  assert.equal(retry?.textContent, "Try again");
  await act(async () => {
    retry?.click();
    await Promise.resolve();
  });
  assert.equal(panel().querySelector("meter")?.getAttribute("value"), "0");
  assert.match(
    panel().querySelector("[popover]")?.textContent ?? "",
    /3 more accounts/u
  );
  assert.equal(
    panel().querySelector(".pool-gauge-value")?.textContent,
    "2 more accounts"
  );
});

test("a personal needle expires between ticks of the overview clock", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(SAMPLE_NOW);
  const container = document.createElement("div");
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    vi.useRealTimers();
  });
  const account = sampleList.accounts.find((row) => row.kind === "codex");
  assert.ok(account);
  const windows = account.limits.windows.map((row) => ({
    ...row,
    resetsAt: new Date(SAMPLE_NOW + 7000).toISOString(),
  }));
  await act(async () => {
    root.render(
      createElement(WeeklyGauges, {
        current: true,
        view: {
          accounts: [{ ...account, limits: { ...account.limits, windows } }],
          providers: [{ id: "codex", name: "Codex" }],
        },
        now: SAMPLE_NOW,
        onOpenLab: constVoid,
      })
    );
    await Promise.resolve();
  });
  assert.ok(container.querySelector("meter"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(7000);
  });
  assert.equal(container.querySelector("meter"), null);
});

for (const reason of ["busy", "timeout"] as const) {
  test(`the mounted gauge explains a ${reason} response and recovers on one explicit retry`, async () => {
    const encode = Schema.encodeSync(
      Schema.toCodecJson(teamGauges.error ?? Schema.Never)
    );
    let blocked = true;
    const { panel, reads } = await mount(() => {
      if (blocked) {
        throw typedFailure(teamGauges.id, encode(new GaugeRetry({ reason })));
      }
      return { providers: [{ ...estimate, expiresAt: at + 60_000 }] };
    });
    if (reason === "busy") {
      assert.match(panel().textContent ?? "", /Replaying recent usage/u);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
    }
    const notice = panel().querySelector('[role="alert"]');
    assert.equal(
      notice?.textContent,
      reason === "busy"
        ? "The capacity planner is busy. Try again in a moment."
        : "The capacity check took too long. Try again."
    );
    assert.ok(panel().querySelector("meter") === null);
    const retry = panel().querySelector("button");
    assert.equal(retry?.textContent, "Try again");
    const attempts = reason === "busy" ? 2 : 1;
    assert.deepEqual(
      reads(),
      Array.from({ length: attempts }, () => teamGauges.id)
    );
    blocked = false;
    await act(async () => {
      retry?.click();
      await Promise.resolve();
    });
    assert.equal(panel().querySelector("meter")?.getAttribute("value"), "37");
    assert.equal(reads().length, attempts + 1);
  });
}

test("a disconnected account is named beside a dial without figures", () => {
  const markup = renderToStaticMarkup(
    createElement(ProviderGauge, {
      row: {
        accounts: { measured: 3, disconnected: 1, unknown: 0 },
        observedAt: at,
        provider: "claude",
        state: "unavailable",
      },
      now: at,
    })
  );
  assert.match(markup, /1 of 4 accounts disconnected/u);
  assert.match(markup, /back once all of them are connected/u);
  assert.doesNotMatch(markup, /not measured|<meter|pool-gauge-needle|%/u);
});

test("a bound names missing minutes where nothing was refused", () => {
  const bound = { ...estimate, upperBound: true } as const;
  const render = (row: typeof bound & { gap?: true }) =>
    renderToStaticMarkup(createElement(ProviderGauge, { row, now: at }));
  const gap = render({ ...bound, gap: true });
  assert.match(gap, /At most 37%/u);
  assert.match(gap, /Some minutes of the last four weeks are missing/u);
  assert.match(
    gap,
    /The usual number is back by itself four to five weeks after/u
  );
  assert.doesNotMatch(gap, /refused/u);
  assert.match(render(bound), /requests were refused or may be missing/u);
});

test("an unavailable provider explains the reason without adding a needle", () => {
  const row = {
    provider: "claude",
    state: "unavailable",
    observedAt: at,
    reason: "Quota readings are stale",
  } as const;
  const mixed = { ...row, accounts: { measured: 1, unknown: 1 } };
  const render = (value: typeof row) =>
    renderToStaticMarkup(createElement(ProviderGauge, { row: value, now: at }));
  const markup = render(row);
  assert.match(markup, /Quota readings are stale/u);
  assert.doesNotMatch(
    markup,
    /Projection unavailable|<meter|pool-gauge-needle|%/u
  );
  assert.match(
    render(mixed),
    /1 of 2 accounts not measured · Quota readings are stale/u
  );
});

test("the projected dial names a binding Fable week separately from the common allowance", () => {
  const row = {
    ...estimate,
    provider: "claude",
    bound: "pre_reset",
    window: "fable",
    bindingAt: at,
  } as const;
  const markup = renderToStaticMarkup(
    createElement(ProviderGauge, { row, now: at })
  );
  assert.match(markup, /Fable weekly limit/u);
  assert.doesNotMatch(markup, /Weekly allowance/u);
});

test("a gauge cannot show an estimate alongside an enrollment hold", async () => {
  const { panel } = await mount(() => ({
    enrollment: "unverified",
    providers: [estimate],
  }));
  assert.equal(panel().querySelector("meter"), null);
  assert.equal(panel().querySelector("button")?.textContent, "Try again");
});

test.each([
  {
    enrollment: "unobserved",
    words: "No enrollment data for this period yet.",
  },
  { enrollment: "unverified", words: "pools admin rebaseline-enrollment" },
  { enrollment: "empty", words: "No team members are enrolled yet." },
] as const)(
  "both capacity panels explain $enrollment enrollment without figures",
  async ({ enrollment, words }) => {
    const { panel, click, container } = await mount(
      () => ({ enrollment, providers: [] }),
      { enrollment, enrolled: null, asOf: null, stages: [] }
    );
    await click("Show forecast");
    const forecast = container.querySelector('[data-gateway-team="forecast"]');
    assert.ok(forecast);
    for (const section of [panel(), forecast]) {
      assert.ok(
        section.textContent?.includes(words),
        section.textContent ?? ""
      );
      assert.doesNotMatch(
        section.textContent ?? "",
        /[0-9%$]|Try again|unavailable/iu
      );
      assert.equal(section.querySelector('input, meter, [role="alert"]'), null);
    }
  }
);

test("the enrollment restart explains when learning began in both panels", async () => {
  const { panel, click, container } = await mount(
    () => ({
      learningSince: at,
      providers: [{ provider: "codex", state: "learning", observedAt: at }],
    }),
    { learningSince: at, enrolled: 1, asOf: at, stages: [] }
  );
  await click("Show forecast");
  const forecast = container.querySelector('[data-gateway-team="forecast"]');
  assert.ok(forecast);
  for (const section of [panel(), forecast]) {
    assert.ok(
      section.textContent?.includes(`Learning since ${formatMoment(at)}`)
    );
  }
});

test("team zones follow the replay even when whole percentages coincide", async () => {
  const { panel } = await mount(() => ({
    providers: [
      estimate,
      { ...estimate, provider: "near", sparePercent: 20, distancePoints: 0 },
      {
        ...estimate,
        provider: "at",
        sparePercent: 20,
        relation: "at",
        distancePoints: 0,
      },
      {
        ...estimate,
        provider: "low",
        sparePercent: 5,
        relation: "below",
        distancePoints: 15,
        additional: 1,
      },
      {
        ...estimate,
        provider: "zero",
        sparePercent: 0,
        relation: "below",
        distancePoints: 20,
        additional: 1,
      },
      {
        ...estimate,
        provider: "short",
        sparePercent: 0,
        relation: "below",
        distancePoints: 20,
        additional: 2,
        additionalAtZero: 1,
      },
      { provider: "waiting", state: "waiting", observedAt: null },
    ],
  }));
  const cards = [...panel().querySelectorAll(".pool-gauge")];
  const expected = [
    ["good", "Enough"],
    ["good", "Enough"],
    ["warn", "At reserve"],
    ["warn", "Using the reserve"],
    ["warn", "Using the reserve"],
    ["short", "Not enough"],
  ] as const;
  for (const [index, [tone, words]] of expected.entries()) {
    const card = cards[index];
    assert.ok(card);
    assert.equal(card.querySelector("svg")?.dataset.tone, tone);
    assert.deepEqual(
      [...card.querySelectorAll<SVGPathElement>("[data-zone]")].map(
        (zone) => zone.dataset.zone
      ),
      ["good", "warn", "short"]
    );
    assert.ok(card.querySelector(".pool-gauge-needle"));
    assert.equal(card.querySelector(".pool-gauge-status")?.textContent, words);
    assert.ok(
      card
        .querySelector("meter")
        ?.getAttribute("aria-valuetext")
        ?.includes(words) === true
    );
  }
  const missing = cards.at(-1);
  assert.ok(missing);
  assert.ok(missing.querySelector(".pool-gauge-track"));
  assert.equal(
    missing.querySelector("meter, .pool-gauge-needle, [data-zone]"),
    null
  );
});

test("each red tick counts an account without reserve and the exact count outlives the scale", async () => {
  const counts = [1, 2, 3, 4, 7];
  const { panel } = await mount(() => ({
    providers: counts.map((count) => ({
      ...estimate,
      provider: `lab-${count}`,
      sparePercent: 0,
      relation: "below",
      distancePoints: 20,
      additional: count + 2,
      additionalAtZero: count,
    })),
  }));
  const cards = panel().querySelectorAll(".pool-gauge");
  for (const [index, count] of counts.entries()) {
    const card = cards[index];
    assert.ok(card);
    const ticks = card.querySelectorAll(".pool-gauge-tick");
    assert.equal(ticks.length, 4);
    assert.equal(
      card.querySelector(".pool-gauge-overflow") !== null,
      count > 4
    );
    const tick = ticks[Math.min(count, 4) - 1];
    assert.ok(tick);
    const needle = card.querySelector(".pool-gauge-needle");
    assert.equal(
      needle?.getAttribute("transform"),
      tick.getAttribute("transform")
    );
    const expected = `${count} more ${count === 1 ? "account" : "accounts"}`;
    assert.equal(
      card.querySelector(".pool-gauge-value")?.textContent,
      expected
    );
    assert.equal(
      card.querySelector("meter")?.getAttribute("aria-valuetext"),
      `${expected}. Not enough`
    );
    assert.ok(card.querySelector('[popover="auto"]'));
    assert.ok(
      card
        .querySelector("[popover]")
        ?.textContent?.includes(`${count + 2} more accounts`) === true
    );
  }
});

test("a burst keeps an existing shortfall separate from its empty projection", async () => {
  const { panel } = await mount(() => ({
    providers: [
      {
        ...estimate,
        sparePercent: 0,
        relation: "below",
        distancePoints: 20,
        additional: 3,
        additionalAtZero: 1,
        speed: 3,
      },
    ],
  }));
  assert.equal(panel().querySelector(".pool-gauge-tick"), null);
  assert.equal(
    panel().querySelector(".pool-gauge-status")?.textContent,
    "3× faster than usual"
  );
  const details = panel().querySelector("[popover]")?.textContent ?? "";
  assert.match(details, /Ordinary projection without reserve1 more account/u);
  assert.match(details, /To refill the reserve3 more accounts/u);
  assert.doesNotMatch(details, /A burst alone/u);
});

test("the dial stays with an account missing, and says so", async () => {
  const { panel } = await mount(() => ({
    providers: [
      {
        ...estimate,
        accounts: { measured: 4, unknown: 1 },
        subscriptions: 4,
        upperBound: true,
      },
    ],
  }));
  assert.equal(panel().querySelector("meter")?.getAttribute("value"), "37");
  const line = panel().querySelector<HTMLElement>(".pool-gauge-status");
  assert.equal(line?.textContent, "1 of 5 accounts not measured");
  // The line is grey, while the dial itself keeps its green zone.
  assert.equal(line.dataset.tone, "neutral");
  assert.ok(panel().querySelector('svg[data-tone="good"]'));
  assert.match(
    panel().querySelector("[popover]")?.textContent ?? "",
    /spare quota may be lower and more accounts may be needed/u
  );
});

const largeDial = async (additionalAtZero: number, missedWeek = false) => {
  const { panel } = await mount(() => ({
    providers: [
      {
        ...estimate,
        additional: 1,
        additionalAtZero,
        largeRequests: true,
        relation: "below",
        sparePercent: additionalAtZero === 0 ? 9 : 0,
        ...(missedWeek && { upperBound: true, window: "week", weeks: 3 }),
      },
    ],
  }));
  return panel().textContent;
};

test("the dial of a pool with large requests counts no missing accounts", async () => {
  const low = await largeDial(0);
  assert.match(low, /About 9%/u);
  assert.match(low, /changes with their order/u);
  const empty = await largeDial(1);
  assert.match(empty, /Not enough/u);
  assert.doesNotMatch(`${low}${empty}`, /\d+ more account/u);
  assert.match(low, /errs on the careful side/u);
  // A missing week can only have used more.
  const missed = await largeDial(0, true);
  assert.match(missed, /spare quota may be lower/u);
  assert.match(missed, /changes with their order/u);
  assert.doesNotMatch(missed, /careful side/u);
});

test("the dial says that an account without a weekly limit is kept apart", async () => {
  const { panel } = await mount(() => ({
    providers: [{ ...estimate, apart: 1 }],
  }));
  assert.equal(
    panel().querySelector(".pool-gauge-status")?.textContent,
    "Enough · 1 kept apart"
  );
  assert.match(
    panel().querySelector("[popover]")?.textContent ?? "",
    /1 account kept apart, because it had no weekly limit/u
  );
});

test("a burst replaces the short line and leaves the ordinary projection in Details", async () => {
  let burst = true;
  const { panel, click, reads } = await mount(() => ({
    providers: [72, 60, 37].map((sparePercent, i) => ({
      ...estimate,
      provider: String(i),
      sparePercent,
      subscriptions: 4,
      distancePoints: sparePercent - 20,
      ...(burst && { speed: 2 }),
    })),
  }));
  const values = () =>
    [...panel().querySelectorAll("meter")].map((m) => m.getAttribute("value"));
  assert.deepEqual(values(), ["44", "20", "0"]);
  const lines = [
    ...panel().querySelectorAll<HTMLElement>(".pool-gauge-status"),
  ];
  assert.deepEqual(
    lines.map((label) => label.dataset.tone),
    ["good", "warn", "short"]
  );
  assert.ok(lines.every((line) => line.textContent === "2× faster than usual"));
  assert.equal(panel().querySelector(".pool-gauge-tick"), null);
  assert.equal(panel().querySelectorAll(".pool-gauge-gap").length, 9);
  const details = panel().querySelectorAll("[popover]")[1]?.textContent ?? "";
  assert.match(details, /If this keeps up20% spare/u);
  assert.match(details, /Projected spare60%/u);
  assert.match(details, /No extra accounts/u);
  assert.match(details, /fewer than three/u);
  assert.doesNotMatch(details, /No ticks/u);
  assert.match(
    panel().querySelectorAll("[popover]")[2]?.textContent ?? "",
    /A burst alone is no reason to buy more accounts/u
  );
  burst = false;
  await click("Refresh");
  assert.deepEqual(values(), ["72", "60", "37"]);
  assert.doesNotMatch(panel().textContent ?? "", /faster than usual/u);
  assert.deepEqual(reads(), [teamGauges.id, teamGauges.id]);
});

test("a reusable projection refreshes every minute without opening the forecast", async () => {
  let count = 0;
  const { panel, reads } = await mount(() => {
    count += 1;
    const observedAt = at + (count - 1) * 60_000;
    return {
      projectedAt: at,
      ...(count === 3 && { speedUnavailable: true as const }),
      providers: [
        {
          ...estimate,
          observedAt,
          expiresAt: observedAt + 120_000,
          ...(count === 2 && { speed: 3 }),
        },
      ],
    };
  });
  assert.deepEqual(reads(), [teamGauges.id]);
  const refresh = async (expected: string) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    assert.equal(
      panel().querySelector("meter")?.getAttribute("value"),
      expected
    );
  };
  await refresh("0");
  await refresh("37");
  const details = () => panel().querySelector("[popover]")?.textContent ?? "";
  assert.match(details(), /Live speed unavailable/u);
  assert.doesNotMatch(panel().textContent ?? "", /faster than usual/u);
  assert.match(details(), /Replay age2 min/u);
  await refresh("37");
  assert.doesNotMatch(details(), /Live speed unavailable/u);
  assert.deepEqual(
    reads(),
    Array.from({ length: 4 }, () => teamGauges.id)
  );
});

const advanceMinutes = async (minutes: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(minutes * 60_000);
  });
};

test("a live dial recovers on the next minute after a failed refresh and bounds repeated failures", async () => {
  let offline = false;
  const { panel, reads } = await mount(() => {
    if (offline) {
      throw new Error("No answer");
    }
    const observedAt = Date.now();
    return {
      projectedAt: at,
      providers: [{ ...estimate, observedAt, expiresAt: observedAt + 120_000 }],
    };
  });
  assert.ok(panel().querySelector("meter"));
  offline = true;
  await advanceMinutes(1);
  assert.equal(panel().querySelector("meter"), null);
  assert.equal(panel().querySelector("button")?.textContent, "Try again");
  offline = false;
  await advanceMinutes(1);
  assert.equal(reads().length, 3);
  assert.ok(panel().querySelector("meter"));
  offline = true;
  await advanceMinutes(4);
  assert.equal(reads().length, 5);
  assert.equal(panel().querySelector("meter"), null);
});

test("a failed manual refresh on an older gateway never starts automatic replay", async () => {
  let offline = false;
  const { click, reads, panel } = await mount(() => {
    if (offline) {
      throw new Error("No answer");
    }
    return { providers: [estimate] };
  });
  offline = true;
  await click("Refresh");
  await advanceMinutes(3);
  assert.equal(reads().length, 2);
  assert.equal(panel().querySelector("meter"), null);
});

test("refused work qualifies spare quota, shortages and speed without a coverage verdict", async () => {
  const partial = { ...estimate, upperBound: true as const, sparePercent: 63 };
  const { panel } = await mount(() => ({
    providers: [
      partial,
      {
        ...partial,
        provider: "short",
        sparePercent: 0,
        relation: "below",
        additionalAtZero: 2,
        additional: 3,
      },
      { ...partial, provider: "surge", sparePercent: 80, speed: 3 },
    ],
  }));
  const cards = [...panel().querySelectorAll(".pool-gauge")];
  for (const [i, text, tone, value] of [
    [0, "At most 63%", "good", "63"],
    [1, "At least 2 more accounts", "short", "0"],
    [2, "At most 40%", "good", "40"],
  ] as const) {
    const card = cards[i];
    assert.ok(card);
    assert.equal(card.querySelector(".pool-gauge-value")?.textContent, text);
    assert.equal(card.querySelector("svg")?.dataset.tone, tone);
    assert.equal(card.querySelector("meter")?.getAttribute("value"), value);
    assert.ok(
      card
        .querySelector("meter")
        ?.getAttribute("aria-valuetext")
        ?.startsWith(text) === true
    );
    assert.match(
      card.querySelector("dl")?.textContent ?? "",
      /requests were refused or may be missing from the record.*Growth is excluded.*drop out/u
    );
    assert.doesNotMatch(card.textContent ?? "", /No extra accounts|Enough/u);
  }
  assert.match(cards[1]?.textContent ?? "", /At least 3 more accounts/u);
  assert.match(cards[2]?.textContent ?? "", /3× faster than usual/u);
});

test("the forecast distinguishes a current shortage from a covered minimum after refusals", async () => {
  const row = {
    provider: "claude",
    paid: 1,
    healthy: 1,
    quality: "review",
    reason: "Blocked work is not quantified",
    required: null,
    additional: null,
    monthlyUsd: null,
    baseline: null,
    demand: null,
    weeklyGap: null,
    peakGap: null,
    bindingAt: null,
    exactNotComputed: true,
  } as const;
  const stage = {
    monthEndUsd: null,
    incrementalMonthlyUsd: null,
    annualUsd: null,
  };
  const { click, container } = await mount(() => ({ providers: [estimate] }), {
    asOf: at,
    enrolled: 3,
    stages: [
      {
        ...stage,
        headcount: 3,
        providers: [
          { ...row, minimumAccounts: 3 },
          { ...row, provider: "codex", minimumAccounts: 1 },
        ],
      },
      {
        ...stage,
        headcount: 12,
        providers: [
          { ...row, minimumAccounts: 12 },
          { ...row, provider: "codex", minimumAccounts: 2 },
        ],
      },
    ],
  });
  await click("Show forecast");
  const items = container.querySelectorAll(
    '[data-gateway-team="forecast"] .pool-capacity-row'
  );
  const [short, later] = items;
  assert.ok(short && later);
  const counts = [
    ...short.querySelectorAll(
      '.pool-capacity-columns > span > [aria-hidden="true"]'
    ),
  ];
  assert.deepEqual(
    counts.map((cell) => cell.textContent),
    ["≥ 3", "≥ 12"]
  );
  assert.deepEqual(
    counts.map((cell) => cell.nextElementSibling?.textContent),
    ["at least 3", "at least 12"]
  );
  assert.equal(
    short.querySelector(".pool-chip-short")?.textContent,
    "Not enough"
  );
  assert.equal(
    short.querySelector(".pool-quiet-body")?.textContent,
    "Some requests were refused or may be missing from the record, so this is a minimum."
  );
  assert.match(later.textContent ?? "", /≥ 1.*≥ 2/u);
  assert.equal(later.querySelector(".pool-chip-muted")?.textContent, "Review");
  assert.match(
    later.querySelector(".pool-quiet-body")?.textContent ?? "",
    /refused or may be missing from the record, so this is a minimum/u
  );
  assert.doesNotMatch(later.textContent ?? "", /Not sized yet|Not enough/u);
});
