import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import {
  historyStatus,
  usageAccounts,
  usageForecast,
  usageOverview,
  usageSeries,
} from "../src/history-contract.ts";
import { fixtureApi } from "../ui/fixtures/client.ts";
import { fixtureAccounts, fixtureNow } from "../ui/fixtures/usage-rows.ts";
import { accountName } from "../ui/src/account-name.ts";
import { enoughRows } from "../ui/src/pool/enough-accounts.ts";
import { summarize } from "../ui/src/pool/summary-data.ts";
import { total } from "../ui/src/pool/summary-model.ts";
import { summaryRange } from "../ui/src/pool/summary-range.ts";

const bounds = summaryRange({ kind: "days", days: 90 }, fixtureNow);
const range = { from: bounds.from, to: bounds.to };

test("the preview answers all history contracts and accounts add up to the recorded totals", async () => {
  const api = fixtureApi();
  const overview = Schema.decodeUnknownSync(usageOverview.output)(
    await api.usageOverview(range)
  );
  const models = Schema.decodeUnknownSync(usageSeries.output)(
    await api.usageSeries(range)
  );
  const status = Schema.decodeUnknownSync(historyStatus.output)(
    await api.historyStatus()
  );
  const forecast = Schema.decodeUnknownSync(usageForecast.output)(
    await api.usageForecast(range)
  );
  const page = Schema.decodeUnknownSync(usageAccounts.output)(
    await api.usageAccounts(range)
  );
  assert.ok(page.next !== null);
  const remaining = Schema.decodeUnknownSync(usageAccounts.output)(
    await api.usageAccounts({ ...range, cursor: page.next })
  );
  assert.equal(remaining.next, null);
  const groups = [...page.groups, ...remaining.groups];
  assert.equal(groups.length, 8);
  const count = total(overview.daily, "requests").value;
  assert.equal(total(models.groups, "requests").value, count);
  assert.equal(
    total(
      groups.map((group) => ({
        ...group,
        provider: group.key.provider,
        countsOnly: false,
      })),
      "requests"
    ).value,
    count
  );
  assert.equal(status.rows, status.importedRows + status.liveRows);
  assert.ok(status.importedRows > status.liveRows);
  assert.equal(forecast.forecasts.series[0]?.requests.status, "available");
});

test("capacity retains the readings and refusals behind each lab's verdict", async () => {
  const fixture = fixtureApi();
  const state = summarize(
    bounds,
    { ok: true, value: await fixture.historyStatus() },
    { ok: true, value: await fixture.usageOverview(range) },
    { ok: true, value: await fixture.usageForecast(range) },
    null
  );
  assert.ok(state.summary.ok);
  const rows = enoughRows(
    {
      accounts: fixtureAccounts,
      providers: [{ id: "claude", name: "Claude" }],
    },
    state.capacity,
    state.summary.value,
    fixtureNow
  );
  const anthropic = rows.find((row) => row.lab === "claude");
  const openai = rows.find((row) => row.lab === "codex");
  assert.equal(anthropic?.weekly?.of, 2);
  assert.equal(anthropic?.verdict?.chip, "Tight");
  assert.match(anthropic?.verdict?.text ?? "", /Claude hit a limit/u);
  assert.equal(openai?.verdict?.chip, "Covered");
  assert.equal(
    rows.some((row) => row.verdict?.chip === "Learning"),
    false
  );
});

test("a management or drilldown identity uses email before the account's label", () => {
  assert.equal(
    accountName({ email: "member@example.com", label: "fixture-tag" }),
    "member@example.com"
  );
  assert.equal(
    accountName({ email: " ", label: "fixture-tag" }),
    "fixture-tag"
  );
  assert.equal(accountName({ label: "fixture-tag" }), "fixture-tag");
});

test("the Models capacity table warns at 3% left with four of five accounts cooling down and no forecast", () => {
  const [account] = fixtureAccounts;
  assert.ok(account);
  const retryAt = "2026-11-30T07:00:00.000Z";
  const accounts = Array.from({ length: 5 }, (_, i) => ({
    ...account,
    index: `account-${i}`,
    available: i === 0,
    limits: {
      ...account.limits,
      windows: account.limits.windows.map((window) => ({
        ...window,
        leftPercent: 3,
      })),
    },
    cooldowns:
      i === 0
        ? []
        : [
            {
              retryAt,
              remainingSeconds: 60,
              reason: "credential_quota",
              scope: "credential" as const,
            },
          ],
  }));
  const [row] = enoughRows(
    { accounts, providers: [{ id: "claude", name: "Claude" }] },
    { ok: false, message: "No capacity forecast yet" },
    undefined,
    fixtureNow,
    false,
    false,
    { locale: "en-GB", timeZone: "UTC" }
  );
  assert.deepEqual(row?.verdict, {
    chip: "Running low",
    reason: "4 of 5 accounts cooling down",
    tone: "warn",
    title: null,
    text: "3% of the weekly limit left; 4 of 5 accounts cooling down. First back 30.11.2026, 07:00.",
  });
});

test("a failed forecast beside healthy readings shows the readings, not a failed limit read", () => {
  const [account] = fixtureAccounts;
  assert.ok(account);
  const accounts = Array.from({ length: 3 }, (_, i) => ({
    ...account,
    index: `healthy-${i}`,
    available: true,
    cooldowns: [],
    limits: {
      ...account.limits,
      windows: account.limits.windows.map((window) => ({
        ...window,
        leftPercent: 60,
      })),
    },
  }));
  const [row] = enoughRows(
    { accounts, providers: [{ id: "claude", name: "Claude" }] },
    { ok: false, message: "The forecast read failed" },
    undefined,
    fixtureNow
  );
  const verdict = row?.verdict;
  assert.ok(verdict);
  assert.equal(verdict.chip, "Unavailable");
  assert.equal(verdict.title, "60% of the weekly limit left.");
  assert.ok(
    verdict.text.startsWith("The forecast couldn't be worked out just now.")
  );
  assert.ok(!verdict.text.includes("Limits couldn't be read"));
});
