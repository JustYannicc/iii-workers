import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { test } from "vitest";

import type { Panel } from "../ui/src/team/fresh-read.ts";
import type { UsageDays, UsageReport } from "../ui/src/team/panels-state.ts";
import { renderUsage } from "./usage-render.ts";

const { personalMarkup, teamMarkup } = await renderUsage();

// SHA-256 of the complete static markup from the personal summary before team usage.
const baseline = {
  loading: "f0210f9ecf37da29bbed4795fc328658834fb4c5abf798993754a97cbc1781d5",
  failed: "386223b044a8351a20fadc939f86dfc99597f852ad11f2e95c7b20162170722b",
  empty: "c8f169abd2dbf552be1bb25ea60285b035dac8a44cf2a79d41bd76ab0ad26994",
  recorded: "e5aac9abe4a4bb47ac483ad1d697580928ee02f06d50f83ca3f91b81d78c727b",
};

test("the personal usage states render byte for byte as before team usage", () => {
  for (const state of ["loading", "failed", "empty", "recorded"] as const) {
    const markup = personalMarkup(state);
    assert.equal(
      createHash("sha256").update(markup).digest("hex"),
      baseline[state],
      state
    );
  }
});

test("the account note appears only with unattributed ChatGPT WebSocket usage", () => {
  assert.doesNotMatch(
    personalMarkup("recorded"),
    /ChatGPT requests over WebSocket/u
  );
  assert.match(
    personalMarkup("recorded", "2026-02-04T00:00:00Z"),
    /Since .*the gateway counts ChatGPT requests over WebSocket without knowing which account served them/u
  );
});

const period: UsageReport["current"] = {
  from: 0,
  to: 86_400_000,
  state: "complete",
  pool: { tokens: 3456 },
  tokensPerPersonPerDay: 12.5,
  teams: [{ team: "blue", totals: { tokens: 1234 } }],
};
const shown = (current: UsageReport["current"]): Panel<UsageReport> => ({
  kind: "shown",
  value: {
    current,
    previous: {
      ...period,
      pool: { tokens: 888 },
      teams: [{ team: "withheld-team", totals: { tokens: 777 } }],
    },
    zone: "UTC",
    unequalExposure: false,
  },
});

const render = (
  name: string,
  panel: Panel<UsageReport>,
  days: UsageDays = 7
) => {
  const markup = teamMarkup(panel, days);
  assert.doesNotMatch(
    markup,
    /withheld-team|888|777|cost|requests|cache|retries|input|output tokens|by model|by lab|since |[$%]/iu,
    name
  );
  return markup;
};

test.each([1, 7, 30, 90] as const)(
  "the %i-day summary draws only the released figures",
  (days) => {
    const html = render(String(days), shown(period), days);
    assert.match(html, /1 day.*7 days.*30 days.*90 days/u);
    assert.match(html, /Total tokens.*>3\.46k</u);
    assert.match(html, /Tokens per person per day.*12\.5/u);
    assert.match(html, /By team.*blue.*1,234/u);
    assert.match(
      html,
      /<details.*three people.*no earlier than 65 minutes.*restarted/u
    );
  }
);

test("missing, zero, unavailable and an absent average are distinct", () => {
  const missing = render("missing", shown({ ...period, state: "missing" }));
  assert.match(missing, /Missing data/u);
  const zero = render(
    "zero",
    shown({
      ...period,
      pool: { tokens: 0 },
      tokensPerPersonPerDay: 0,
      teams: [],
    })
  );
  assert.equal(zero.split(">0<").length, 3);
  assert.doesNotMatch(zero, /Missing data|Unavailable|By team/u);
  const absent = render(
    "no-average",
    shown({ ...period, tokensPerPersonPerDay: null, teams: [] })
  );
  assert.match(absent, />3\.46k<.*Unavailable/u);
  assert.doesNotMatch(absent, /By team/u);
  const failed = render("failed", { kind: "failed", timedOut: false });
  const late = render("late", { kind: "failed", timedOut: true });
  assert.match(failed, /Usage unavailable.*Try again/u);
  assert.match(late, /took too long.*Try again/u);
  for (const html of [missing, failed, late]) {
    assert.doesNotMatch(html, /By team|blue|pool-kpi-amount/u);
  }
  assert.equal(render("not-configured", { kind: "unavailable" }), "");
  assert.equal(render("reading", { kind: "reading" }), "");
});

test("a report stays labeled with its own full local day across a clock change", () => {
  const panel = shown({
    ...period,
    from: Date.parse("2026-03-29T00:00:00+01:00"),
    to: Date.parse("2026-03-30T00:00:00+02:00"),
  });
  assert.equal(panel.kind, "shown");
  const html = render(
    "short day",
    { kind: "shown", value: { ...panel.value, zone: "Europe/Paris" } },
    1
  );
  assert.match(html, /Mar 29, 2026 · Europe\/Paris/u);
  assert.doesNotMatch(html, /yesterday|Mar 28|Mar 30/iu);
  const invalid = render(
    "unknown zone",
    { kind: "shown", value: { ...panel.value, zone: "invalid" } },
    1
  );
  assert.match(invalid, /Usage unavailable.*Try again/u);
  assert.doesNotMatch(invalid, /pool-kpi-amount|By team/u);
});

test("a young pool explains the missing days without implying zero usage", () => {
  const young = render(
    "early",
    shown({
      ...period,
      enrollment: "unobserved",
      state: "missing",
      pool: null,
      teams: [],
      tokensPerPersonPerDay: null,
    })
  );
  assert.match(
    young,
    /No enrollment data for this period yet\. A new pool’s first figures come about an hour after its first full day/u
  );
  assert.doesNotMatch(young, /Try again|By team|pool-kpi-amount/u);
  const second = render(
    "the day after",
    shown({
      ...period,
      enrollment: "partial",
      state: "missing",
      pool: null,
      teams: [],
      tokensPerPersonPerDay: null,
    })
  );
  assert.match(second, /Missing data for this period\. A new pool’s first/u);
  const partial = render(
    "partial",
    shown({ ...period, enrollment: "partial", tokensPerPersonPerDay: null })
  );
  assert.match(
    partial,
    /No data for days before enrollment tracking began.*>3\.46k<.*Unavailable/u
  );
});
