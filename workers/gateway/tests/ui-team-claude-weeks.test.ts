import assert from "node:assert/strict";

import { Effect, Option, Stream } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { WeekReport } from "health-contract/claude-weeks";
import { fakeConsole } from "iii-effect-ui/testing";
import { createElement } from "react";
import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { onTestFinished, test, vi } from "vitest";

import { teamClaudeWeeks } from "../src/contracts.ts";
import type { DisplayFormat } from "../ui/src/pool/moments.ts";
import type { Panel } from "../ui/src/team/fresh-read.ts";
import { claudeWeeks } from "../ui/src/team/panels-state.ts";

const { WeeksSummary } = await vi.importActual<{
  WeeksSummary: ComponentType<{
    panel: Panel<WeekReport>;
    onRetry: () => void;
    display: DisplayFormat;
  }>;
}>("../ui/src/team/claude-weeks.tsx");
const draw = (panel: Panel<WeekReport>) =>
  renderToStaticMarkup(
    createElement(WeeksSummary, {
      panel,
      onRetry: () => assert.fail(),
      display: { locale: "en-GB", timeZone: "UTC" },
    })
  );
const now = Date.UTC(2026, 11, 14, 8);
const report: WeekReport = {
  expiresAt: now + 60_000,
  incomplete: false,
  groups: [{ accounts: 2, blocked: "opus", alternative: "sonnet" }],
  resets: [
    { accounts: 1, family: "opus", at: now + 3_600_000 },
    { accounts: 1, family: "opus", at: null },
  ],
};

test("separate reset groups include an explicit unknown and no unconfigured panel", () => {
  const html = draw({ kind: "shown", value: report });
  assert.match(
    html,
    /2 accounts are out of Opus for the week\. Sonnet may still work as a last resort\./u
  );
  assert.match(html, /Opus resets Mon 09:00 for 1 account\./u);
  assert.match(html, /Opus reset time is unknown for 1 account\./u);
  assert.equal(draw({ kind: "unavailable" }), "");
  assert.equal(draw({ kind: "reading" }), "");
});

test("the page calls only Gateway and clears stale or failed results independently of Health", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(now);
  let failed = false;
  const client = fakeConsole(async () => {
    if (failed) {
      throw new Error("planted");
    }
    return await Promise.resolve(report);
  });
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
    vi.useRealTimers();
  });
  registry.mount(claudeWeeks.panel);
  const settled = async () =>
    Option.getOrThrow(
      await Effect.runPromise(
        AtomRegistry.toStream(registry, claudeWeeks.panel).pipe(
          Stream.filter((read) => read.kind !== "reading"),
          Stream.runHead
        )
      )
    );
  assert.deepEqual(await settled(), { kind: "shown", value: report });
  assert.deepEqual(client.calls, [
    { functionId: teamClaudeWeeks.id, payload: {} },
  ]);
  await vi.advanceTimersByTimeAsync(60_000);
  assert.match(
    draw(registry.get(claudeWeeks.panel)),
    /Reset times are unknown/u
  );
  failed = true;
  registry.set(claudeWeeks.retry, undefined);
  assert.doesNotMatch(draw(await settled()), /09:00|planted/u);
});

test("Fable keeps its own reset alongside other exhausted weeks", () => {
  const html = draw({
    kind: "shown",
    value: {
      ...report,
      groups: [{ accounts: 2, blocked: "opus_fable", alternative: "sonnet" }],
      resets: [
        ...report.resets,
        { accounts: 2, family: "fable", at: now + 7_200_000 },
      ],
    },
  });
  assert.match(html, /out of Opus and Fable for the week/u);
  assert.match(html, /Fable resets Mon 10:00 for 2 accounts/u);
});
