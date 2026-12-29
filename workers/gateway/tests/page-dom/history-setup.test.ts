// @vitest-environment happy-dom
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Redacted } from "effect";
import { fakeConsole } from "iii-effect-ui/testing";
import { onTestFinished, test, vi } from "vitest";

import { accountsList, poolMode } from "../../src/contracts.ts";
import {
  historyStatus,
  usageForecast,
  usageOverview,
} from "../../src/history-contract.ts";
import {
  adoptZone,
  markAttempt,
  openHistory,
  savePage,
} from "../../src/usage/history-db.ts";
import { historyReads } from "../../src/usage/history-read.ts";
import { SAMPLE_NOW, sampleList } from "../../ui/fixtures/sample.ts";
import { renderModels } from "./models.ts";

const day = 86_400_000;

/** What the page asked the usage for. */
const asked: unknown[] = [];

/** A history with a request on every one of 100 days up to `end`. */
const requestsUntil = (end: number) => {
  const key = Redacted.make(Buffer.alloc(32, 1));
  const db = openHistory(DatabaseSync, ":memory:", key);
  onTestFinished(() => {
    db.close();
  });
  markAttempt(db, "source", end);
  adoptZone(db, "source", "UTC");
  const events = Array.from({ length: 100 }, (_, index) => {
    const at = end - 1 - index * day;
    return {
      account: "account",
      at,
      failed: false,
      hour: Math.floor(at / 3_600_000) * 3_600_000,
      id: `event-${index}`,
      known: 1,
      lab: "claude",
      model: "fixture-model",
      status: null,
      tokens: [100, 20, 0, 0, 0, 120] as const,
    };
  });
  const run = { from: end - 100 * day, position: null, to: end };
  savePage(db, "source", run, events, null, end);
  return db;
};

/** The page over what the gateway itself answers for a source without a row, "" being none set up. */
const open = async (
  source: string,
  endedAt?: string,
  db: DatabaseSync | null = null
) => {
  const range = {
    from: (endedAt === undefined ? SAMPLE_NOW : Date.parse(endedAt)) - 89 * day,
    to: endedAt === undefined ? SAMPLE_NOW : Date.parse(endedAt),
  };
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(SAMPLE_NOW);
  const input = { source, timeZone: "UTC", pricesUrl: "" };
  const host = fakeConsole((id, payload) => {
    switch (id) {
      case poolMode.id: {
        return { mode: "personal" };
      }
      case accountsList.id: {
        return sampleList;
      }
      case historyStatus.id: {
        return {
          ...historyReads.status(db, input),
          ...(endedAt !== undefined && { endedAt }),
        };
      }
      case usageOverview.id: {
        asked.push(payload);
        return historyReads.overview(db, input, range);
      }
      case usageForecast.id: {
        return historyReads.forecast(db, input, range);
      }
      default: {
        throw new Error(`No answer for ${id}`);
      }
    }
  });
  const container = await renderModels(host);
  await vi.waitFor(() => {
    assert.match(container.textContent ?? "", /history/u);
  });
  return container;
};

const FAILED =
  /No history imported yet|may be missing requests|couldn.t be (?:read|worked out)|history is incomplete|your history/u;

test("without a history source the page says so once and how to set one up", async () => {
  const container = await open("");
  const text = container.textContent ?? "";
  assert.equal(text.match(/No usage history is set up/gu)?.length, 1);
  assert.match(
    container.querySelector('a[href*="README.md#usage-history"]')
      ?.textContent ?? "",
    /Connect CPA Manager Plus/u
  );
  assert.doesNotMatch(text, FAILED);
  assert.equal(container.querySelector(".pool-kpi-tile"), null);
  assert.ok(container.querySelector('[aria-label="Left right now"]'));
  assert.ok(container.querySelector("#enough-heading"));
});

test("a history source that is set up but still empty keeps the usage view", async () => {
  const container = await open("manager");
  const text = container.textContent ?? "";
  assert.match(text, /No history imported yet/u);
  assert.doesNotMatch(text, /No usage history is set up/u);
  assert.ok(container.querySelector(".pool-kpi-tile"));
});

test("a history that could not be read still says so, and is not called missing", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(SAMPLE_NOW);
  const container = await renderModels(
    fakeConsole((id) => {
      if (id === poolMode.id) {
        return { mode: "personal" };
      }
      if (id === accountsList.id) {
        return sampleList;
      }
      throw new Error("The history database is locked");
    })
  );
  await vi.waitFor(() => {
    assert.match(
      container.querySelector(".pool-read-error")?.textContent ?? "",
      /The history database is locked/u
    );
  });
  assert.doesNotMatch(
    container.textContent ?? "",
    /No usage history is set up/u
  );
});

test("the line under the dials keeps its distance from their cards", async () => {
  const style = document.createElement("style");
  style.textContent = await readFile(
    path.join(import.meta.dirname, "../../ui/src/pool/overview.css"),
    "utf-8"
  );
  document.head.append(style);
  onTestFinished(() => {
    style.remove();
  });
  const container = await open("manager");
  container.dataset.iiiUi = "gateway";
  const usage = container.querySelector("[data-summary-as-of]");
  assert.ok(usage);
  assert.equal(getComputedStyle(usage).paddingTop, "16px");
});

test("a history that is no longer fetched is read up to its end, and the page says until when", async () => {
  asked.length = 0;
  const endedAt = new Date(SAMPLE_NOW - 40 * day).toISOString();
  const container = await open(
    "source",
    endedAt,
    requestsUntil(Date.parse(endedAt))
  );
  await vi.waitFor(() => {
    assert.ok(container.querySelector(".pool-breakdown-table"));
  });
  const text = container.textContent ?? "";
  assert.equal(
    text.match(
      /Usage up to .+?, when it was last fetched\. Newer requests are not in these figures\./gu
    )?.length,
    1
  );
  // The limits below have forecasts of their own, which do not come from this history.
  assert.doesNotMatch(
    container.querySelector("[data-summary-as-of]")?.textContent ?? "",
    /last \d+ (?:days|weeks)|This week|Next week|Forecast/iu
  );
  assert.ok(asked.length > 0);
  assert.ok(
    asked.every((input) => JSON.stringify(input).includes(`"to":"${endedAt}"`))
  );
});

test("a history that is still fetched says nothing of an end, and looks ahead", async () => {
  const container = await open("source", undefined, requestsUntil(SAMPLE_NOW));
  await vi.waitFor(() => {
    assert.ok(container.querySelector(".pool-breakdown-table"));
  });
  const text = container.textContent ?? "";
  assert.doesNotMatch(text, /when it was last fetched/u);
  assert.match(text, /last 90 days/u);
  assert.match(text, /Forecast/u);
});
