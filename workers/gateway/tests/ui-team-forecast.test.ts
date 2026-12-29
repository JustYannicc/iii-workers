import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Effect, Option, Schema, Stream } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  ForecastAdditionLimit,
  largeRequests,
  missingMinutes,
  missingNow,
  severalRequests,
} from "health-contract/forecast-view";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { onTestFinished, test } from "vitest";

import {
  TeamNotConfigured,
  teamForecast,
} from "../src/team/panels-contract.ts";
import type {
  ForecastProviderView,
  ForecastView,
} from "../src/team/panels-contract.ts";
import {
  addedPeople,
  forecastModel,
  forecastVerdict,
} from "../ui/src/team/forecast-words.ts";
import { forecastFor } from "../ui/src/team/panels-state.ts";

// Distinctive usage-derived figures: none may reach what the panel draws.
const exact = {
  baseline: 4321.5,
  demand: 8765.25,
  weeklyGap: -97,
  peakGap: 13.75,
  bindingAt: 1_797_000_060_000,
};

const provider = (
  name: string,
  quality: ForecastProviderView["quality"],
  required: number | null,
  additional: number | null
): ForecastProviderView => ({
  provider: name,
  paid: 3,
  healthy: 2,
  quality,
  reason:
    quality === "ready"
      ? null
      : "Fewer than two complete comparable periods are available",
  required,
  additional,
  monthlyUsd: required === null ? null : required * 25,
  ...exact,
});

const view: ForecastView = {
  asOf: 1_797_000_000_000,
  enrolled: 5,
  stages: [
    {
      headcount: 5,
      monthEndUsd: 175,
      incrementalMonthlyUsd: 0,
      annualUsd: 2100,
      providers: [
        provider("codex", "ready", 3, 0),
        provider("claude", "ready", 5, 2),
        provider("xai", "learning", null, null),
      ],
    },
    {
      headcount: 13,
      monthEndUsd: 300,
      incrementalMonthlyUsd: 125,
      annualUsd: 3600,
      providers: [
        provider("codex", "ready", 6, 3),
        // As Watch counts it: from the 5 that today's team needs.
        provider("claude", "ready", 9, 4),
        provider("xai", "learning", null, null),
      ],
    },
  ],
};

test("a Fable shortage names the limiting week without showing the measured gap", () => {
  const [stage] = view.stages;
  assert.ok(stage);
  const row = provider("claude", "ready", 5, 2);
  const model = forecastModel({
    ...view,
    stages: [{ ...stage, providers: [{ ...row, limitingWeek: "fable" }] }],
  });
  assert.match(model.rows[0]?.name ?? "", /Fable weekly limit/u);
  assert.doesNotMatch(JSON.stringify(model), /13\.75|8765/u);
});

test("each provider's verdict for current enrolment uses the Enough section's chips", () => {
  assert.deepEqual(forecastVerdict(provider("codex", "ready", 3, 0)), {
    chip: "Covered",
    text: "3 accounts cover current enrolment.",
    title: null,
    tone: "ok",
  });
  assert.deepEqual(forecastVerdict(provider("claude", "ready", 5, 2)), {
    chip: "Tight",
    text: "Current enrolment needs 5 accounts; the pool pays for 3.",
    title: "Needs 2 more accounts",
    tone: "warn",
  });
  const learning = forecastVerdict(provider("xai", "learning", null, null));
  assert.equal(learning.chip, "Learning");
  assert.equal(
    learning.text,
    "Fewer than two complete comparable periods are available"
  );
  assert.equal(
    forecastVerdict({ ...provider("xai", "review", null, null), reason: null })
      .chip,
    "Unavailable"
  );
});

const months = (rows: readonly ForecastProviderView[]) => {
  const { monthNow, monthAdded } = forecastModel({
    ...view,
    stages: view.stages.map((stage) => ({
      ...stage,
      monthEndUsd: null,
      incrementalMonthlyUsd: null,
      annualUsd: null,
      providers: rows.map((row) => ({ ...row, monthlyUsd: null })),
    })),
  });
  return [monthNow, monthAdded];
};

const gapRow = (minimumAccounts?: number): ForecastProviderView => ({
  ...provider(
    "claude",
    minimumAccounts === undefined ? "learning" : "review",
    null,
    null
  ),
  healthy: 3,
  reason: missingMinutes,
  ...(minimumAccounts !== undefined && {
    exactNotComputed: true,
    minimumAccounts,
  }),
});
const saidOf = (now: ForecastProviderView, added: ForecastProviderView) => {
  const [first, second] = view.stages;
  assert.ok(first && second);
  const [row] = forecastModel({
    ...view,
    stages: [
      { ...first, providers: [now] },
      { ...second, providers: [added] },
    ],
  }).rows;
  return [row?.now, row?.review?.reason];
};

test("missing minutes say that they end by themselves, and speak of no refusal", () => {
  const ends =
    "The usual number is back by itself four to five weeks after the last missing minute.";
  assert.deepEqual(saidOf(gapRow(3), gapRow(5)), [
    { minimum: "3" },
    `${missingMinutes}, so this is a minimum. ${ends}`,
  ]);
  // An account that isn't healthy can just wait after a refusal. Only Watch knows.
  assert.deepEqual(saidOf({ ...gapRow(3), healthy: 2 }, gapRow(5)), [
    { minimum: "3" },
    `${missingMinutes}, so this is a minimum. ${ends}`,
  ]);
  assert.deepEqual(saidOf({ ...gapRow(3), reason: missingNow }, gapRow(5)), [
    { minimum: "3" },
    `${missingNow}, so this is a minimum. Once every account can be read again, the usual number is back after four to five weeks.`,
  ]);
  assert.deepEqual(saidOf(gapRow(), gapRow(5)), [
    null,
    `${missingMinutes}. Only the larger team has a proven minimum. ${ends}`,
  ]);
  assert.deepEqual(saidOf(gapRow(), gapRow()), [
    null,
    `${missingMinutes}. The measured use does not establish a minimum. ${ends}`,
  ]);
});

const late = (least?: number) => ({
  ...gapRow(least),
  quality: "review" as const,
  reason: severalRequests,
});
const cellsOf = (now: ForecastProviderView, added: ForecastProviderView) => {
  const [first, second] = view.stages;
  assert.ok(first && second);
  const [row] = forecastModel({
    ...view,
    stages: [
      { ...first, providers: [now] },
      { ...second, providers: [added] },
    ],
  }).rows;
  return [row?.now, row?.added, row?.review?.short];
};

// The pool pays for three accounts.
test("a reading no account has room for says why, and names a least only above the accounts there are", () => {
  const ends =
    "The usual number is back by itself four to five weeks after the last such reading.";
  const covered =
    "The accounts you have cover what the week needs, but that says nothing about the five hours.";
  for (const [now, added, cells, said] of [
    [1, 3, [null, null, false], `. ${covered} ${ends}`],
    [
      4,
      8,
      [{ minimum: "4" }, { minimum: "8" }, true],
      `, so this is a minimum. ${ends}`,
    ],
    [
      1,
      4,
      [null, { minimum: "4" }, false],
      `. ${covered.replace("the week needs", "today's team needs for the week")} The number for the larger team is a minimum. ${ends}`,
    ],
    [
      undefined,
      undefined,
      [null, null, false],
      `. The measured use does not establish a minimum. ${ends}`,
    ],
  ] as const) {
    assert.deepEqual(cellsOf(late(now), late(added)), cells);
    assert.equal(
      saidOf(late(now), late(added))[1],
      `${severalRequests}${said}`
    );
  }
  // A team that shrank can have a number today and none for more people.
  const today = provider("claude", "ready", 3, 0);
  assert.deepEqual(cellsOf(today, late(3)).slice(0, 2), [
    { text: "3 accounts" },
    null,
  ]);
  for (const [least, words] of [
    [3, `. ${covered}`],
    [4, ", so this is a minimum."],
  ] as const) {
    assert.equal(
      saidOf(today, late(least))[1],
      `For the larger team: ${severalRequests}${words} ${ends}`
    );
  }
  // Beside an account kept apart only today's team is sized.
  const apart: ForecastProviderView = {
    ...late(),
    apart: 1,
    reason: "Quota readings are stale",
  };
  assert.equal(
    saidOf(late(1), apart)[1],
    `${severalRequests}. ${covered} ${ends}`
  );
});

test("a missing monthly cost is named only when every account count is known", () => {
  const sized = provider("codex", "ready", 3, 0);
  assert.deepEqual(months([sized]), [
    "monthly cost unknown",
    "monthly cost unknown",
  ]);
  const learning = provider("xai", "learning", null, null);
  assert.deepEqual(months([sized, learning]), [null, null]);
  assert.deepEqual(months([]), [null, null]);
});

test("the panel's model draws no figure derived from measured usage, whatever the view carries", () => {
  const model = forecastModel(view);
  const text = JSON.stringify(model);
  for (const figure of Object.values(exact)) {
    assert.ok(!text.includes(String(figure)), String(figure));
  }
  assert.deepEqual(
    model.rows.map((row) => [row.name, row.now, row.added]),
    [
      ["Codex", { text: "3 accounts" }, { text: "6 accounts (3 more)" }],
      [
        "Claude",
        { text: "5 accounts (2 more)" },
        { text: "about 9 accounts (about 6 more)" },
      ],
      ["xAI", { text: "Not sized yet" }, { text: "Not sized yet" }],
    ]
  );
  assert.equal(model.addedHeadcount, 13);
  assert.equal(model.enrolled, "5 people enrolled");
  assert.equal(model.monthNow, "$175 a month");
  assert.equal(model.monthAdded, "about $300 a month");
  const now = forecastModel({ ...view, stages: view.stages.slice(0, 1) });
  assert.equal(now.addedHeadcount, null);
  assert.deepEqual(
    now.rows.map((row) => row.added),
    [null, null, null]
  );
});

const estimate =
  "The number for more people is an estimate, so count at least one account more and look again when half of them are there.";

const pair = (
  now: ForecastProviderView,
  later: ForecastProviderView,
  ...others: readonly ForecastProviderView[]
) => {
  const [currentStage, addedStage] = view.stages;
  assert.ok(currentStage);
  assert.ok(addedStage);
  return forecastModel({
    ...view,
    stages: [
      { ...currentStage, providers: [now, ...others] },
      { ...addedStage, providers: [later, ...others] },
    ],
  });
};

test("Claude's number for more people is an estimate, and today's stays exact", () => {
  const model = pair(
    provider("claude", "ready", 3, 0),
    provider("claude", "ready", 3, 0)
  );
  const [row] = model.rows;
  assert.deepEqual(row?.now, { text: "3 accounts" });
  assert.deepEqual(row.added, { text: "about 3 accounts" });
  assert.equal(row.note, estimate);
  assert.equal(row.verdict.text, "3 accounts cover current enrolment.");
  assert.equal(model.monthNow, "$175 a month");
  assert.equal(model.monthAdded, "about $300 a month");
  // Without added people nothing is an estimate.
  const alone = forecastModel({ ...view, stages: view.stages.slice(0, 1) });
  assert.doesNotMatch(JSON.stringify(alone), /about|estimate/u);
});

test("ChatGPT with a weekly limit only keeps its exact number and cost for more people", () => {
  const model = pair(
    provider("codex", "ready", 3, 0),
    provider("codex", "ready", 6, 3)
  );
  assert.deepEqual(model.rows[0]?.added, { text: "6 accounts (3 more)" });
  assert.equal(model.rows[0].note, null);
  assert.equal(model.monthAdded, "$300 a month");
});

const cells = (
  name: string,
  paid: number,
  today: number,
  later: number
): readonly unknown[] => {
  // `additional` as Watch sends it: each stage counts from the one before.
  const [row] = pair(
    { ...provider(name, "ready", today, today - paid), paid },
    { ...provider(name, "ready", later, later - today), paid }
  ).rows;
  return [row?.now, row?.added];
};

test("the accounts to buy for more people count from the paid ones", () => {
  assert.deepEqual(cells("codex", 3, 5, 9), [
    { text: "5 accounts (2 more)" },
    { text: "9 accounts (6 more)" },
  ]);
  // The larger team fits into what today's already needs, and that isn't paid for yet.
  assert.deepEqual(cells("claude", 3, 5, 5), [
    { text: "5 accounts (2 more)" },
    { text: "about 5 accounts (about 2 more)" },
  ]);
  // The paid accounts are enough for both teams.
  assert.deepEqual(cells("claude", 9, 9, 9), [
    { text: "9 accounts" },
    { text: "about 9 accounts" },
  ]);
  assert.deepEqual(cells("codex", 1, 1, 1), [
    { text: "1 account" },
    { text: "1 account" },
  ]);
  assert.deepEqual(cells("codex", 1, 1, 2), [
    { text: "1 account" },
    { text: "2 accounts (1 more)" },
  ]);
});

test("a minimum or a missing number for more people is never about", () => {
  const least = {
    ...provider("claude", "review", null, null),
    exactNotComputed: true as const,
    minimumAccounts: 7,
    reason: "Blocked work is not quantified" as const,
  };
  const now = provider("claude", "ready", 3, 0);
  for (const [later, cell] of [
    [least, { minimum: "7" }],
    [provider("claude", "learning", null, null), { text: "Not sized yet" }],
    [provider("claude", "review", null, null), { text: "Not sized yet" }],
  ] as const) {
    const model = pair(now, later);
    assert.deepEqual(model.rows[0]?.added, cell);
    assert.doesNotMatch(JSON.stringify(model), /about|estimate/u);
  }
  // Beside ChatGPT's minimum, Claude's own number keeps its word, and there is no cost.
  const mixed = pair(now, provider("claude", "ready", 9, 6), {
    ...least,
    provider: "codex",
    reason: largeRequests,
  });
  assert.deepEqual(
    mixed.rows.map((row) => row.added),
    [{ text: "about 9 accounts (about 6 more)" }, { minimum: "7" }]
  );
  assert.equal(mixed.rows[1]?.note, null);
  assert.equal(mixed.monthAdded, null);
});

test("an account without a weekly limit is named beside the count it is not in", () => {
  const [currentStage, addedStage] = view.stages;
  assert.ok(currentStage);
  assert.ok(addedStage);
  const now = { ...provider("claude", "ready", 3, 0), apart: 1, healthy: 3 };
  const reason =
    "A larger team cannot be sized beside an account without a weekly limit";
  const later: ForecastProviderView = {
    ...provider("claude", "review", null, null),
    apart: 1,
    reason,
  };
  const model = forecastModel({
    ...view,
    stages: [
      { ...currentStage, monthEndUsd: null, providers: [now] },
      { ...addedStage, monthEndUsd: null, providers: [later] },
    ],
  });
  const [row] = model.rows;
  assert.equal(row?.accounts, "3 healthy · 3 paid · 1 kept apart");
  assert.deepEqual(row.now, { text: "3 accounts" });
  assert.deepEqual(row.added, { text: "Not sized yet" });
  assert.equal(row.review, null);
  assert.equal(row.verdict.chip, "Covered");
  assert.equal(
    row.note,
    `1 account kept apart, because it had no weekly limit at some time in the last 36 days. The figures leave out its quota and use, and hold while it goes on doing its share. ${reason}.`
  );
  assert.equal(model.monthNow, "monthly cost unknown");
  assert.equal(forecastModel(view).rows[0]?.note, null);
});

test("an exact-not-computed review shows only its provider's weekly minimum", () => {
  const current = {
    ...provider("codex", "review", null, null),
    exactNotComputed: true as const,
    minimumAccounts: 137,
    reason: null,
  };
  const added = {
    ...provider("codex", "review", null, null),
    exactNotComputed: true as const,
  };
  const [currentStage, addedStage] = view.stages;
  assert.ok(currentStage);
  assert.ok(addedStage);
  const model = forecastModel({
    ...view,
    maxWithMinimum: 1000,
    stages: [
      { ...currentStage, providers: [current] },
      { ...addedStage, providers: [added] },
    ],
  });
  assert.deepEqual(
    model.rows[0] && [
      model.rows[0].now,
      model.rows[0].added,
      model.rows[0].review,
    ],
    [
      { minimum: "137" },
      null,
      {
        chip: "Review",
        reason: "Team too large for a full forecast.",
        short: true,
      },
    ]
  );
  assert.equal(model.monthNow, null);
  assert.equal(model.monthAdded, null);
});

test("a pool with large requests names the least, why, and what to watch", () => {
  const [stage] = view.stages;
  assert.ok(stage);
  const rowFor = (minimumAccounts?: number) => {
    const own = {
      ...provider("codex", "review", null, null),
      exactNotComputed: true as const,
      paid: 8,
      reason: largeRequests,
      ...(minimumAccounts !== undefined && { minimumAccounts }),
    };
    return forecastModel({ ...view, stages: [{ ...stage, providers: [own] }] })
      .rows[0];
  };
  const [covered, short, small] = [rowFor(5), rowFor(9), rowFor()];
  assert.deepEqual(covered?.now, { minimum: "5" });
  assert.deepEqual(covered.review, {
    chip: "Watch the dial",
    reason:
      "This is what the week alone needs. Large requests within five hours can need more accounts, so watch the dial.",
    short: false,
  });
  assert.equal(short?.review?.short, true);
  // Nobody can tell what a team of one or two needs from a number that is missing.
  assert.equal(small?.now, null);
  assert.match(small.review?.reason ?? "", /watch the dial/u);
  assert.doesNotMatch(JSON.stringify([covered, short, small]), /more\)/u);
});

test("learning evidence never draws an exact-not-computed minimum", () => {
  const learning = {
    ...provider("xai", "learning", null, null),
    exactNotComputed: true as const,
  };
  const [currentStage] = view.stages;
  assert.ok(currentStage);
  const model = forecastModel({
    ...view,
    maxWithMinimum: 1000,
    stages: [{ ...currentStage, providers: [learning] }],
  });
  assert.deepEqual(model.rows[0]?.now, { text: "Not sized yet" });
  assert.equal(model.rows[0]?.review, null);
});

test("a whole addition must fit the maximum returned by Watch", () => {
  assert.equal(addedPeople("8", 8), 8);
  assert.equal(addedPeople(" 20 ", 20), 20);
  assert.equal(addedPeople("21", 20), null);
  for (const text of ["", "0", "9", "7.5", "-3", "eight", "1e2x"]) {
    assert.equal(addedPeople(text, 8), null, text);
  }
});

// The shown table reuses the Enough section's Verdict chip, whose module loads the console's own
// components, which only the console provides; so its source is held instead of a render.
test("the shown table draws only the model, with the Enough section's chip", () => {
  const table = readFileSync(
    new URL("../ui/src/team/forecast-table.tsx", import.meta.url),
    "utf-8"
  );
  assert.match(table, /from "\.\.\/pool\/enough-accounts-view\.tsx"/u);
  assert.match(table, /<Verdict verdict=\{row\.verdict\} \/>/u);
  assert.match(table, /row\.review/u);
  assert.doesNotMatch(
    table,
    /panel\.value|baseline|demand|weeklyGap|peakGap|bindingAt|<progress|<meter/u
  );
});

test("the panel's component reads the answer only through its model", () => {
  const panel = readFileSync(
    new URL("../ui/src/team/forecast-panel.tsx", import.meta.url),
    "utf-8"
  );
  assert.equal(panel.split("panel.value").length - 1, 1);
  assert.match(panel, /forecastModel\(view\)/u);
  assert.match(panel, /view\?\.maxWithMinimum \?\? view\?\.maxAdded/u);
  assert.doesNotMatch(
    panel,
    /baseline|demand|weeklyGap|peakGap|bindingAt|<progress|<meter/u
  );
});

const initial = () => view;
const tab = (added: number) => {
  let answer: () => ForecastView | Promise<ForecastView> = initial;
  const host = fakeConsole(async (id) => {
    assert.equal(id, teamForecast.id);
    return await answer();
  });
  const registry = host.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  const read = registry.get(forecastFor(added));
  registry.mount(read.panel);
  return {
    host,
    refresh: (next: typeof answer) => {
      answer = next;
      registry.set(read.retry, undefined);
    },
    settled: async () =>
      Option.getOrThrow(
        await Effect.runPromise(
          AtomRegistry.toStream(registry, read.panel).pipe(
            Stream.filter((panel) => panel.kind !== "reading"),
            Stream.runHead
          )
        )
      ),
  };
};

test("the panel asks for current enrolment alone, or with the people added", async () => {
  const none = tab(0);
  await none.settled();
  const eight = tab(8);
  await eight.settled();
  assert.deepEqual(
    [...none.host.calls, ...eight.host.calls].map((entry) => entry.payload),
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
        teamSizes: [8],
      },
    ]
  );
});

test("a smaller pool limit replaces the previous forecast without retrying", async () => {
  const { refresh, settled, host } = tab(20);
  await settled();
  refresh(() => {
    throw typedFailure(
      teamForecast.id,
      Schema.encodeSync(Schema.toCodecJson(teamForecast.error ?? Schema.Never))(
        new ForecastAdditionLimit({
          maxAdded: 8,
          message: "The addition exceeds this pool's forecast limit",
        })
      )
    );
  });
  assert.deepEqual(await settled(), {
    kind: "failed",
    timedOut: false,
    maxAdded: 8,
  });
  assert.equal(host.calls.length, 2);
});

test("a failed or busy read clears the forecast, Try again reads afresh, and not configured hides it", async () => {
  const { refresh, settled, host } = tab(0);
  assert.deepEqual(await settled(), { kind: "shown", value: view });
  refresh(() => {
    throw new Error("busy");
  });
  assert.deepEqual(await settled(), { kind: "failed", timedOut: false });
  refresh(() => view);
  assert.deepEqual(await settled(), { kind: "shown", value: view });
  refresh(() => {
    throw typedFailure(
      teamForecast.id,
      Schema.encodeSync(Schema.toCodecJson(teamForecast.error ?? Schema.Never))(
        new TeamNotConfigured()
      )
    );
  });
  assert.deepEqual(await settled(), { kind: "unavailable" });
  assert.equal(host.calls.length, 4);
});
