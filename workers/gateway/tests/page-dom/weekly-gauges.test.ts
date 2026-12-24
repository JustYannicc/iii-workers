import assert from "node:assert/strict";

import { constVoid } from "effect/Function";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "vitest";

import { SAMPLE_NOW, sampleList } from "../../ui/fixtures/sample.ts";
import { Verdict } from "../../ui/src/pool/enough-accounts-view.tsx";
import { enoughRows } from "../../ui/src/pool/enough-accounts.ts";
import { GaugeCard } from "../../ui/src/pool/gauge.tsx";
import { WeeklyGauges } from "../../ui/src/pool/weekly-gauges.tsx";
import type { Account } from "../../ui/src/types.ts";
import { weeklyReservePercent } from "../../ui/src/verdict.ts";

const markup = (accounts: readonly Account[], now = SAMPLE_NOW) =>
  renderToStaticMarkup(
    createElement(WeeklyGauges, {
      current: true,
      view: { accounts, providers: [{ id: "codex", name: "Codex" }] },
      now,
      onOpenLab: constVoid,
    })
  );

test("personal gauges use serving accounts' unexpired weekly readings with the weekly warning threshold", () => {
  const account = sampleList.accounts.find((row) => row.kind === "codex");
  assert.ok(account);
  const shown = markup([account]);
  assert.match(shown, /18%/u);
  assert.match(shown, />Read</u);
  assert.match(shown, /View accounts/u);
  assert.match(shown, /Above reserve/u);
  assert.match(shown, /pool-gauge-notch/u);
  const other = {
    ...account,
    index: "other",
    limits: { signals: {}, windows: [] },
  };
  assert.match(markup([account, { ...other, enabled: false }]), /18%/u);
  const reset = account.limits.windows[0]?.resetsAt;
  assert.ok(reset !== undefined);
  for (const missing of [
    markup([]),
    markup([account, other]),
    markup([account], Date.parse(reset)),
    markup([account], SAMPLE_NOW - 3_600_000),
    markup([{ ...account, limits: { ...account.limits, status: "error" } }]),
  ]) {
    assert.doesNotMatch(missing, /meter|pool-gauge-needle|pool-gauge-zone|%/u);
  }
});

test("a dial's reading from another day says its age, not just a time of day", () => {
  const account = sampleList.accounts.find((row) => row.kind === "codex");
  assert.ok(account);
  const readAt = (ms: number) =>
    markup([
      {
        ...account,
        limits: {
          ...account.limits,
          observedAt: new Date(SAMPLE_NOW - ms).toISOString(),
        },
      },
    ]);
  assert.match(readAt(26 * 3_600_000), /<dt>Read<\/dt><dd>1d 2h ago<\/dd>/u);
  assert.match(readAt(10 * 60_000), /<dt>Read<\/dt><dd>10m ago<\/dd>/u);
  assert.match(readAt(20_000), /<dt>Read<\/dt><dd>just now<\/dd>/u);
});

test("a lab whose limits are never read says so on its dial, not that a reading is missing", () => {
  for (const [id, name] of [
    ["xai", "xAI"],
    ["antigravity", "Antigravity"],
  ] as const) {
    const [account] = sampleList.accounts;
    assert.ok(account);
    const html = renderToStaticMarkup(
      createElement(WeeklyGauges, {
        current: true,
        view: {
          accounts: [
            { ...account, kind: id, limits: { signals: {}, windows: [] } },
          ],
          providers: [{ id, name }],
        },
        now: SAMPLE_NOW,
        onOpenLab: constVoid,
      })
    );
    assert.match(html, /Limits not tracked/u);
    assert.doesNotMatch(
      html,
      /Reading unavailable|No complete weekly reading|%|pool-gauge-needle/u
    );
  }
});

const weeklyAccount = (leftPercent: number) => {
  const account = sampleList.accounts.find((row) => row.kind === "codex");
  assert.ok(account);
  const windows = account.limits.windows.map((window) => ({
    ...window,
    leftPercent,
  }));
  return { ...account, limits: { ...account.limits, windows } };
};

const reserve = weeklyReservePercent({});
test.each([
  [80, "good", "Above reserve"],
  [reserve + 1, "good", "Above reserve"],
  [reserve, "warn", "At reserve"],
  [reserve - 1, "warn", "Using the reserve"],
  [0.2, "warn", "Using the reserve"],
  [0, "short", "Weekly limit used up"],
] as const)(
  "weekly share %s shows all zones and describes the reading",
  (percent, tone, status) => {
    const html = markup([weeklyAccount(percent)]);
    assert.match(html, /data-zone="short"/u);
    assert.match(html, /data-zone="warn"/u);
    assert.match(html, /data-zone="good"/u);
    assert.ok(html.includes(`data-tone="${tone}"`));
    assert.ok(html.includes(`. ${status}"`));
    assert.doesNotMatch(html, /pool-gauge-tick|more accounts/u);
    assert.match(html, /aria-label="Details for Codex">Details/u);
    assert.ok(html.includes(`>${reserve}%`));
    if (percent === 0) {
      assert.match(html, /pool-gauge-needle" transform="rotate\(-45 76 76\)"/u);
      assert.match(html, />Empty</u);
    }
    assert.match(html, /pool-gauge-needle/u);
    if (percent === 0.2) {
      assert.match(html, /&lt;1%/u);
    }
  }
);

test.each([18_000, 604_800, null])(
  "a healthy weekly average keeps the verdict warning for %s",
  (seconds) => {
    const accounts = [
      weeklyAccount(80),
      weeklyAccount(0),
      weeklyAccount(seconds === null ? 0 : 80),
    ].map((account, index) => ({ ...account, index: String(index) }));
    const view = { accounts, providers: [{ id: "codex", name: "Codex" }] };
    const rows = enoughRows(
      view,
      seconds === null
        ? undefined
        : {
            ok: true,
            value: {
              to: SAMPLE_NOW,
              windows: [],
              forecasts: [
                {
                  provider: "codex",
                  windowSeconds: seconds,
                  status: "estimated",
                  history: { completedWeeks: 4 },
                  points: [],
                  reasons: [],
                  runsOutAt: SAMPLE_NOW + 3_600_000,
                },
              ],
            },
          },
      undefined,
      SAMPLE_NOW
    );
    const html = renderToStaticMarkup(
      createElement(WeeklyGauges, {
        current: true,
        view,
        rows,
        now: SAMPLE_NOW,
        onOpenLab: constVoid,
      })
    );
    assert.match(html, /data-tone="good"/u);
    assert.match(
      html,
      /class="pool-gauge-status" data-tone="warn">(?:Running low|Tight)<\/strong>/u
    );
    assert.match(html, /popover="auto"/u);
    assert.match(html, /aria-valuetext="[^"]+\. (?:Running low|Tight)"/u);
    if (seconds === null) {
      assert.match(html, /Running low/u);
      assert.match(html, /2 of 3 accounts used up/u);
    } else {
      assert.match(html, /Tight/u);
      assert.match(
        html,
        seconds === 18_000
          ? /5-hour limit is projected/u
          : /Projected to run out/u
      );
    }
  }
);

test.each([
  [1, 0],
  [3, 2],
  [10, 9],
  [14, 13],
  [24, 23],
  [25, 4],
  [40, 7],
  [121, 12],
] as const)(
  "the weekly arc divides %s serving accounts without moving the reserve or needle",
  (count, gaps) => {
    const account = weeklyAccount(50);
    const html = markup([
      ...Array.from({ length: count }, (_, i) => ({
        ...account,
        index: String(i),
      })),
      { ...account, index: "disabled", enabled: false },
    ]);
    assert.equal(html.match(/pool-gauge-gap/gu)?.length ?? 0, gaps);
    assert.match(html, /pool-gauge-notch" transform="rotate\(-31.5 76 76\)"/u);
    assert.match(html, /pool-gauge-needle" transform="rotate\(22.5 76 76\)"/u);
    assert.ok(
      html.includes(
        `aria-label="Codex quota, ${count} ${count === 1 ? "account" : "accounts"}"`
      )
    );
    if (count === 40) {
      assert.match(html, /40 accounts · 1 section = 5/u);
    }
  }
);

test("a lower bound stays explicit and never moves the reserve to a whole account", () => {
  const html = renderToStaticMarkup(
    createElement(GaugeCard, {
      name: "Codex",
      dial: {
        percent: 0,
        reserve: 20,
        tone: "short",
        additionalAtZero: 2,
        atLeast: true,
        accounts: 14,
      },
      status: "Not enough",
      link: "View accounts",
      onOpen: constVoid,
    })
  );
  assert.match(html, />At least 2 more accounts</u);
  assert.match(html, /aria-valuetext="At least 2 more accounts\. Not enough"/u);
  assert.match(html, /pool-gauge-needle" transform="rotate\(-67.5 76 76\)"/u);
  assert.match(html, /pool-gauge-notch" transform="rotate\(-18 76 76\)"/u);
  assert.equal(html.match(/pool-gauge-gap/gu)?.length, 13);
});

const projectedEmpty = (left: number) =>
  renderToStaticMarkup(
    createElement(WeeklyGauges, {
      current: true,
      now: SAMPLE_NOW,
      onOpenLab: constVoid,
      view: {
        accounts: [weeklyAccount(left)],
        providers: [{ id: "codex", name: "Codex" }],
        speeds: [
          {
            kind: "codex",
            window: "session",
            multiple: 3,
            percent: 0,
            expiresAt: SAMPLE_NOW + 600_000,
            until: SAMPLE_NOW + 3_600_000,
            emptyAt: SAMPLE_NOW + 60_000,
          },
        ],
      },
    })
  );

test("an empty week takes precedence over a projected empty five-hour limit", () => {
  const empty = projectedEmpty(0);
  assert.doesNotMatch(empty, /faster than usual|If this keeps up/u);
  assert.match(empty, /aria-valuetext="Empty\. Weekly limit used up"/u);
  assert.match(
    projectedEmpty(1),
    /aria-valuetext="Empty\. 3× faster than usual"/u
  );
});

test("a verdict without a sentence leaves no empty line", () => {
  const verdict = {
    chip: "No forecast",
    text: "",
    title: "51% of the weekly limit left.",
    tone: "muted",
  } as const;
  assert.doesNotMatch(
    renderToStaticMarkup(createElement(Verdict, { verdict })),
    /<p/u
  );
});
