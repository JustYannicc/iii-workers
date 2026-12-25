// The forecast's words in a lab's row, and what it takes precedence over.
import assert from "node:assert/strict";

import { test } from "vitest";

import { fixtureAccounts, fixtureNow } from "../ui/fixtures/usage-rows.ts";
import { enoughRows } from "../ui/src/pool/enough-accounts.ts";
import type { Outlook } from "../ui/src/pool/outlook-words.ts";

const HOUR = 3_600_000;
const at = (hours: number) => new Date(fixtureNow + hours * HOUR).toISOString();

/** The verdict of three accounts with this much left of their weeks, healthy unless `held`. */
const verdict = (
  outlook: Outlook | undefined,
  leftPercent = 60,
  held?: Partial<(typeof fixtureAccounts)[number]>
) => {
  const [account] = fixtureAccounts;
  assert.ok(account);
  const accounts = Array.from({ length: 3 }, (_, index) => ({
    ...account,
    available: true,
    cooldowns: [],
    index: `healthy-${index}`,
    limits: {
      ...account.limits,
      windows: account.limits.windows.map((window) => ({
        ...window,
        leftPercent,
      })),
    },
    ...held,
  }));
  const [row] = enoughRows(
    {
      accounts,
      providers: [{ id: "claude", name: "Claude" }],
      ...(outlook && { outlooks: new Map([["claude", outlook]]) }),
    },
    { ok: true, value: null },
    undefined,
    fixtureNow,
    false,
    false,
    { locale: "en-GB", timeZone: "UTC" }
  );
  assert.ok(row?.verdict);
  return row.verdict;
};

const base = { paces: [3, 24, 168], unread: 0, validUntil: at(0.3) };

test("all paces agreeing give two full hours, outwards, and the reset after them", () => {
  const said = verdict({
    ...base,
    backAt: at(30),
    from: at(10.4),
    status: "runs-out",
    to: at(20.2),
  });
  assert.equal(said.chip, "Running out");
  assert.equal(said.tone, "warn");
  assert.equal(said.title, "60% of the weekly limit left.");
  assert.match(
    said.text,
    /^Expected to run out between \d{2}\.\d{2}\.\d{4}, \d{2}:00 and \d{2}\.\d{2}\.\d{4}, \d{2}:00\. First reset after that /u
  );
});

test("paces that differ say that it may, and never warn", () => {
  const said = verdict({ ...base, from: at(10), status: "may-run-out" });
  assert.equal(said.chip, "May run out");
  assert.equal(said.tone, "muted");
  assert.match(said.text, /at a calmer one later or not in the next 3 days/u);
});

test("a low week still warns, with what may come beside it, and a sure run-out comes first", () => {
  const low = verdict({ ...base, from: at(10), status: "may-run-out" }, 5);
  assert.equal(low.chip, "Running low");
  assert.match(low.text, /5% of the weekly limit left.*busiest recent pace/u);
  const sure = { ...base, from: at(2), status: "runs-out", to: at(3) } as const;
  assert.equal(verdict(sure, 5).chip, "Running out");
  assert.equal(verdict(sure, 0).chip, "Tight");
});

test("lasting is said for three days only, with the accounts nobody read", () => {
  const said = verdict({ ...base, status: "lasts", unread: 2 });
  assert.equal(said.chip, "Covered");
  assert.equal(
    said.text,
    "Not expected to run out in the next 3 days. 2 accounts have no reading and count as unused."
  );
});

test("a time that is over is no forecast, and without one the row is as before", () => {
  const over = {
    ...base,
    from: at(-1),
    status: "runs-out",
    to: at(2),
  } as const;
  assert.deepEqual(verdict(over), verdict(undefined));
  const old = { ...base, status: "lasts", validUntil: at(-0.1) } as const;
  assert.deepEqual(verdict(old), verdict(undefined));
  assert.equal(verdict(undefined).chip, "No forecast");
});

const resting: Partial<(typeof fixtureAccounts)[number]> = {
  available: false,
  cooldowns: [
    {
      reason: "credential_quota",
      remainingSeconds: 3600,
      retryAt: at(1),
      scope: "credential",
    },
  ],
};

test("where nobody can serve now, that comes first and the days to come beside it", () => {
  const sure = {
    ...base,
    from: at(10),
    status: "runs-out",
    to: at(20),
  } as const;
  const said = verdict(sure, 60, resting);
  const without = verdict(undefined, 60, resting);
  assert.notEqual(said.chip, "Running out");
  assert.equal(said.chip, without.chip);
  assert.equal(said.title, without.title);
  assert.match(said.text, /Expected to run out between/u);
});

test("a single pace says which hours it is from, and that there is no other", () => {
  const said = verdict({
    ...base,
    from: at(10),
    paces: [3],
    status: "may-run-out",
  });
  assert.match(
    said.text,
    /^At the pace of the last 3 hours it runs out around .*Too little was read for more\.$/u
  );
  assert.doesNotMatch(said.text, /calmer|busiest/u);
});
