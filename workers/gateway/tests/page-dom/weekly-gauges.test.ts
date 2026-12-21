import assert from "node:assert/strict";

import { constVoid } from "effect/Function";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "vitest";

import { SAMPLE_NOW, sampleList } from "../../ui/fixtures/sample.ts";
import { WeeklyGauges } from "../../ui/src/pool/weekly-gauges.tsx";
import type { Account } from "../../ui/src/types.ts";

const markup = (accounts: readonly Account[], now = SAMPLE_NOW) =>
  renderToStaticMarkup(
    createElement(WeeklyGauges, {
      current: true,
      view: { accounts, providers: [{ id: "codex", name: "Codex" }] },
      now,
      onOpenLab: constVoid,
    })
  );

test("personal gauges use serving accounts' unexpired weekly readings without a reserve", () => {
  const account = sampleList.accounts.find((row) => row.kind === "codex");
  assert.ok(account);
  const shown = markup([account]);
  assert.match(shown, /18%/u);
  assert.match(shown, /Oldest reading/u);
  assert.match(shown, /View accounts/u);
  assert.doesNotMatch(shown, /reserve|pool-gauge-notch/iu);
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
    assert.doesNotMatch(missing, /meter|pool-gauge-needle|%/u);
  }
});
