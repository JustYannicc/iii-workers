import assert from "node:assert/strict";

import { constVoid } from "effect/Function";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "vitest";

import { SAMPLE_NOW, sampleList } from "../../ui/fixtures/sample.ts";
import { enoughRows } from "../../ui/src/pool/enough-accounts.ts";
import { WeeklyGauges } from "../../ui/src/pool/weekly-gauges.tsx";
import type { Account } from "../../ui/src/types.ts";
import { LOW_WEEKLY_SHARE } from "../../ui/src/verdict.ts";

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
  assert.match(shown, /Oldest reading/u);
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

const weeklyAccount = (leftPercent: number) => {
  const account = sampleList.accounts.find((row) => row.kind === "codex");
  assert.ok(account);
  const windows = account.limits.windows.map((window) => ({
    ...window,
    leftPercent,
  }));
  return { ...account, limits: { ...account.limits, windows } };
};

const reserve = LOW_WEEKLY_SHARE * 100;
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
    assert.match(html, /<summary aria-label="Details for Codex">Details/u);
    assert.ok(html.includes(`${reserve}% · ${status}`));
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
    assert.match(html, /<details[^>]*>.*Above reserve/u);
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
