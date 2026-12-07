import assert from "node:assert/strict";
import { test } from "node:test";

import { readLimits } from "../src/limits.ts";

await test("Claude: utilization is a fraction, reset is Unix seconds, per-model windows are kept", () => {
  const limits = readLimits(
    "claude",
    {
      "Anthropic-Ratelimit-Unified-5h-Reset": "1797000000",
      "Anthropic-Ratelimit-Unified-5h-Status": "allowed",
      "Anthropic-Ratelimit-Unified-5h-Utilization": "0.2",
      "Anthropic-Ratelimit-Unified-7d-Reset": "1798000000",
      "Anthropic-Ratelimit-Unified-7d-Status": "allowed_warning",
      "Anthropic-Ratelimit-Unified-7d-Utilization": "0.85",
      "Anthropic-Ratelimit-Unified-7d_oi-At-Limit": "false",
      "Anthropic-Ratelimit-Unified-7d_oi-Usage-Scope": "0123456789ab",
      "Anthropic-Ratelimit-Unified-7d_oi-Utilization": "0.03",
      "Anthropic-Ratelimit-Unified-Overage-Status": "rejected",
      "Anthropic-Ratelimit-Unified-Status": "allowed_warning",
    },
    "2026-03-14T15:26:40.123456789+02:00"
  );
  assert.equal(limits.observedAt, "2026-03-14T13:26:40.123Z");
  assert.equal(limits.status, "allowed_warning");
  assert.deepEqual(limits.windows, [
    {
      leftPercent: 80,
      name: "5h",
      resetsAt: "2026-12-11T14:40:00.000Z",
      status: "allowed",
      usedPercent: 20,
    },
    {
      leftPercent: 15,
      name: "7d",
      resetsAt: "2026-12-23T04:26:40.000Z",
      status: "allowed_warning",
      usedPercent: 85,
    },
    { leftPercent: 97, limitReached: false, name: "7d_oi", usedPercent: 3 },
  ]);
  // Overall fields stay in the signals, not in a window named "overage".
  assert.equal(
    limits.signals["Anthropic-Ratelimit-Unified-Overage-Status"],
    "rejected"
  );
  assert.equal(
    "Anthropic-Ratelimit-Unified-7d_oi-Usage-Scope" in limits.signals,
    false
  );
});

await test("Codex: used percent, window minutes, absolute reset over relative", () => {
  const limits = readLimits(
    "codex",
    {
      "x-codex-plan-type": "plus",
      "x-codex-primary-reset-after-seconds": "600",
      "x-codex-primary-used-percent": "42",
      "x-codex-primary-window-minutes": "300",
      "x-codex-secondary-reset-after-seconds": "60",
      "x-codex-secondary-reset-at": "1798000000",
      "x-codex-secondary-used-percent": "7.5",
      "x-codex-secondary-window-minutes": "10080",
    },
    "2026-03-14T12:00:00Z"
  );
  assert.deepEqual(limits.windows, [
    {
      leftPercent: 58,
      name: "primary",
      resetsAt: "2026-03-14T12:10:00.000Z",
      usedPercent: 42,
      windowMinutes: 300,
    },
    {
      leftPercent: 92.5,
      name: "secondary",
      resetsAt: "2026-12-23T04:26:40.000Z",
      usedPercent: 7.5,
      windowMinutes: 10_080,
    },
  ]);
  assert.equal(limits.signals["x-codex-plan-type"], "plus");
});

await test("no observation: no windows, no time; a relative reset without a time is left out", () => {
  assert.deepEqual(readLimits("codex", {}, undefined), {
    signals: {},
    windows: [],
  });
  const limits = readLimits(
    "codex",
    { "x-codex-primary-reset-after-seconds": "60" },
    undefined
  );
  assert.deepEqual(limits.windows, [{ name: "primary" }]);
});

await test("other vendors keep their signals and have no windows", () => {
  const limits = readLimits(
    "xai",
    { "Retry-After": "30" },
    "2026-03-14T12:00:00Z"
  );
  assert.deepEqual(limits.windows, []);
  assert.deepEqual(limits.signals, { "Retry-After": "30" });
});
