// What the Health panel draws, and where it is mounted. It draws the level, the account counts,
// the next reset and health incidents in fixed words, and no capacity figure, whatever the view
// carries; only a gateway reporting team mode mounts it, never the personal page.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import * as AsyncResult from "effect/reactivity/AsyncResult";
import { test } from "vitest";

import type { StatusView } from "../src/team/panels-contract.ts";
import {
  healthModel,
  incidentText,
  levelOf,
  providerLines,
} from "../ui/src/team/health-words.ts";
import { pageFor, teamPanelsFor } from "../ui/src/team/mount.ts";

const AT = Date.UTC(2026, 11, 14, 12, 0);
const UTC = { locale: "en-GB", timeZone: "UTC" };

test("a limited provider explains the exception without naming a family", () => {
  assert.deepEqual(levelOf("limited"), {
    label: "Limited",
    tone: "warn",
    detail: "Some Claude models may still work as a last resort.",
  });
  assert.deepEqual(levelOf("constructor"), levelOf("unknown"));
  assert.deepEqual(levelOf("future"), levelOf("unknown"));
});

test("Health distinguishes missing readings from current or imminent exhaustion", () => {
  assert.match(
    levelOf("exhausted").detail ?? "",
    /no capacity left or projected it would run out within a minute/u
  );
  assert.match(
    levelOf("unknown").detail ?? "",
    /no confirmed capacity reading/u
  );
  assert.equal(
    incidentText({
      kind: "readings",
      severity: "warning",
      provider: "claude",
      openedAt: null,
      updatedAt: null,
    }),
    "Quota readings unavailable · Claude"
  );
});

const view: StatusView = {
  asOf: AT,
  incidents: [
    {
      kind: "heartbeat",
      openedAt: null,
      provider: "claude",
      severity: "warning",
      updatedAt: null,
    },
    {
      kind: "heartbeat",
      openedAt: null,
      provider: "claude",
      severity: "critical",
      updatedAt: null,
    },
  ],
  providers: [
    {
      deficit: null,
      exactAt: null,
      exhaustionAt: null,
      healthy: 2,
      level: "tight",
      nextResetAt: AT,
      paid: 3,
      provider: "claude",
      unit: null,
    },
  ],
};

test("a provider shows its level, its account counts and its next reset, and nothing else", () => {
  const [lines] = healthModel(view, UTC).providers;
  assert.deepEqual(lines, {
    key: "claude",
    level: { label: "Tight", tone: "warn" },
    line: "2 of 3 healthy, next reset Mon 12:00",
    name: "Claude",
  });
  const unknown = providerLines(
    { healthy: 0, level: "unknown", nextResetAt: null, paid: 0, provider: "x" },
    UTC
  );
  // Windows that start on first use publish no reset: nothing is drawn in its place.
  assert.equal(unknown.line, "0 of 0 healthy");
  const drawn = healthModel(
    {
      incidents: [],
      providers: [
        {
          healthy: 0,
          level: "unknown",
          nextResetAt: null,
          paid: 0,
          provider: "x",
        },
      ],
    },
    UTC
  );
  const [only] = drawn.providers;
  assert.equal(only?.line, "0 of 0 healthy");
  // Every word the model holds, as JSON: no placeholder stands where the reset would be.
  const text = JSON.stringify(drawn);
  for (const placeholder of ["", "Unavailable", "—", "–", "-", "n/a"]) {
    assert.ok(
      !text.includes(JSON.stringify(placeholder)),
      `drew ${JSON.stringify(placeholder)} in ${text}`
    );
  }
});

test("no capacity figure reaches what the panel draws, even from a view that carries one", () => {
  // As a source might send them, though the gateway refuses such an answer: digits that occur
  // nowhere else in the view.
  const carrying = {
    ...view,
    providers: view.providers.map((provider) => ({
      ...provider,
      deficit: 987_654.5,
      exactAt: Date.UTC(2026, 11, 14, 4, 29),
      exhaustionAt: Date.UTC(2026, 11, 14, 3, 17),
      unit: "tokens",
    })),
  };
  const drawn = healthModel(carrying, UTC);
  assert.deepEqual(drawn, healthModel(view, UTC));
  const [lines] = drawn.providers;
  assert.deepEqual(Object.keys(lines ?? {}).toSorted(), [
    "key",
    "level",
    "line",
    "name",
  ]);
  const text = JSON.stringify(drawn);
  for (const figure of ["987", "654", "04:29", "03:17", "tokens"]) {
    assert.ok(!text.includes(figure), `${figure} in ${text}`);
  }
});

test("an incident names what and where in fixed words, with no time, and each has its own key", () => {
  const [first, second] = view.incidents;
  assert.ok(first && second);
  assert.equal(incidentText(first), "No heartbeat · Claude");
  const keys = healthModel(view, UTC).incidents.map((incident) => incident.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.doesNotMatch(
    JSON.stringify(healthModel(view, UTC).incidents),
    /\d{2}:\d{2}/u
  );
});

/** Why `page`'s source could draw a team panel outside the team branch, or none of that. */
const teamPanelsProblems = (page: string): string[] => {
  const uses = page.split("<TeamPanels").length - 1;
  if (uses !== 1) {
    return [`<TeamPanels appears ${uses} times, not once`];
  }
  return /page === "team" \? \(\s*<TeamPanels page=\{page\} \/>/u.test(page)
    ? []
    : ["<TeamPanels is not behind the team branch's guard"];
};

test("only a gateway reporting team mode mounts a team panel", () => {
  const personal = pageFor(AsyncResult.success({ mode: "personal" } as const));
  const team = pageFor(AsyncResult.success({ mode: "team" } as const));
  assert.equal(personal, "personal");
  assert.equal(team, "team");
  assert.deepEqual(teamPanelsFor(personal), []);
  assert.deepEqual(teamPanelsFor(team), [
    "pool",
    "limits",
    "gauges",
    "health",
    "weeks",
    "usage",
    "tools",
    "forecast",
    "planning",
  ]);
  assert.deepEqual(teamPanelsFor(pageFor(AsyncResult.initial(true))), []);
  assert.deepEqual(
    teamPanelsFor(pageFor(AsyncResult.fail(new Error("unread")))),
    []
  );
});

test("the personal page's own source names no team panel", () => {
  // The personal page is the component from `const PersonalPage` to the routing below it; a
  // team panel rendered anywhere in it would be named there.
  const page = readFileSync(
    new URL("../ui/src/page.tsx", import.meta.url),
    "utf-8"
  );
  const start = page.indexOf("const PersonalPage");
  const end = page.indexOf("export const GatewayPage");
  assert.ok(start !== -1 && end > start, "the page's layout changed");
  const personal = page.slice(start, end);
  for (const name of [
    "PlanningPanel",
    "TeamLimits",
    "GaugePanel",
    "HealthPanel",
    "PoolStatus",
    "UsagePanel",
    "ToolsPanel",
    "ForecastPanel",
    "WeeksPanel",
    "TeamPanels",
    "team/",
  ]) {
    // A string, not a set: `split` counts occurrences of the whole name.
    assert.equal(
      personal.split(name).length,
      1,
      `the personal page names ${name}`
    );
  }
  assert.deepEqual(teamPanelsProblems(page), []);
});

test("the Health panel's component draws only its model: no label and no capacity slot", () => {
  // Rendered text comes from `healthModel`, which carries no capacity figure; the component adds
  // no label of its own, so no slot can tell a viewer that a number exists.
  const panel = readFileSync(
    new URL("../ui/src/team/health-panel.tsx", import.meta.url),
    "utf-8"
  );
  assert.doesNotMatch(panel, /<dt|<th|<label/u);
  assert.equal(panel.split("panel.value").length - 1, 1);
  // With no fresh capture the source answers no providers: the panel says so in fixed words
  // instead of drawing an empty section.
  assert.match(panel, /model\.providers\.length === 0/u);
  assert.match(panel, /No current reading of the pool\./u);
  assert.match(panel, /healthModel\(panel\.value\)/u);
  assert.doesNotMatch(
    panel,
    /deficit|exhaust|exactAt|remaining|percent|\bunit\b|<progress|<meter/iu
  );
});

test("the page draws the team panels exactly once, behind the team branch's guard", () => {
  const page = readFileSync(
    new URL("../ui/src/page.tsx", import.meta.url),
    "utf-8"
  );
  assert.deepEqual(teamPanelsProblems(page), []);
  // The change this guard is for: the panels drawn in the personal branch of the routing.
  const personal = page.replace(
    "return <PersonalPage {...props} />;",
    "return (<><PersonalPage {...props} /><TeamPanels page={page} /></>);"
  );
  assert.notEqual(personal, page, "the personal branch moved");
  assert.notDeepEqual(teamPanelsProblems(personal), []);
  // And moved there from behind their guard.
  const moved = personal.replace("            <TeamPanels page={page} />", "");
  assert.notDeepEqual(teamPanelsProblems(moved), []);
});

test("a provider that lost an account on purpose says so, without naming or counting it", () => {
  const [provider] = view.providers;
  assert.ok(provider);
  const [lines] = healthModel(
    { ...view, providers: [{ ...provider, adminDisconnected: true }] },
    UTC
  ).providers;
  assert.equal(
    lines?.line,
    "2 of 3 healthy, next reset Mon 12:00 · Disconnected by an administrator"
  );
  const [both] = healthModel(
    {
      ...view,
      providers: [{ ...provider, adminDisconnected: true, paidUsage: true }],
    },
    UTC
  ).providers;
  assert.equal(
    both?.line,
    "2 of 3 healthy, next reset Mon 12:00 · Disconnected by an administrator · Left out, since use beyond the plan would be paid"
  );
});
