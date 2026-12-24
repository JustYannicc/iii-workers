import assert from "node:assert/strict";

import { test } from "vitest";

import {
  changesAt,
  limitLines,
  firstStop,
  silentWords,
} from "../ui/src/limit-words.ts";

const now = Date.UTC(2026, 0, 5, 12);
const MINUTE = 60_000;
const base = { account: "main", readings: [], service: "code", suite: "code" };
const requests = {
  limit: 5000,
  name: "core",
  observed_at: now,
  remaining: 4812,
  resets_at: now + 40 * MINUTE,
  unit: "requests",
} as const;
const texts = (entry: Parameters<typeof limitLines>[0], at = now) =>
  limitLines(entry, 10, at).map(({ text }) => text);

test("what is left, of how much, and when it renews", () => {
  const [text] = texts({ ...base, readings: [requests] });
  assert.match(
    text ?? "",
    /^4.812 of 5.000 requests left · Renews .+ · Checked /u
  );
  // Over: the count is nobody's any more, the limit still is.
  assert.deepEqual(
    texts(
      { ...base, readings: [{ ...requests, every_seconds: 3600 }] },
      now + 41 * MINUTE
    ).map((line) => line.replace(/\D000/u, ",000")),
    ["5,000 requests an hour"]
  );
});

test("a balance of a plan does not claim to renew, nor extra credits a whole", () => {
  const credits = {
    included: 3000,
    name: "credits",
    observed_at: now,
    period_end: now + 90 * 86_400_000,
    remaining: 420,
    unit: "credits",
  } as const;
  const [text = ""] = texts({ ...base, readings: [credits] });
  assert.match(text, /^420 of 3.000 credits left · Period ends /u);
  assert.doesNotMatch(text, /renews/iu);
  const [extra = ""] = texts({
    ...base,
    readings: [{ ...credits, remaining: 4000 }],
  });
  assert.match(extra, /^4.000 credits left/u);
});

test("bytes are said in gigabytes", () => {
  const [text = ""] = texts({
    ...base,
    readings: [
      {
        limit: 16_106_127_360,
        name: "storage",
        observed_at: now,
        remaining: 2_684_354_560,
        unit: "bytes",
      },
    ],
  });
  assert.match(text, /^2.5 of 15 GB left/u);
});

test("a count without a cap, and a cap without a count", () => {
  const aliases = { observed_at: now, unit: "aliases" } as const;
  const [used, cap] = texts({
    ...base,
    readings: [
      { ...aliases, name: "aliases", used: 312 },
      { ...aliases, limit: 10, name: "plan" },
    ],
  });
  assert.match(used ?? "", /^312 aliases used · Checked /u);
  assert.equal(cap, "10 aliases at most");
});

test("a limit that is not the account's own says whose it is", () => {
  const points = {
    ...requests,
    counts: "all_accounts",
    unit: "points",
  } as const;
  assert.match(
    texts({ ...base, readings: [points] })[0] ?? "",
    /points left · shared by every account · Renews/u
  );
  const kind = { ...requests, counts: "one_kind" } as const;
  assert.match(
    texts({ ...base, readings: [kind] })[0] ?? "",
    /requests left · for one kind of request · /u
  );
});

test("a refusal comes first, then what is nearly used up", () => {
  const low = { ...requests, name: "search", remaining: 3, limit: 30 };
  const entry = {
    ...base,
    readings: [requests, low],
    refused_at: now,
    retry_at: now + MINUTE,
  };
  const lines = limitLines(entry, 10, now);
  assert.deepEqual(
    lines.map((line) => [line.key, line.low]),
    [
      ["refused", true],
      ["search", true],
      ["core", false],
    ]
  );
  assert.match(lines[0]?.text ?? "", /^Too many requests\. Try again after /u);
  assert.equal(limitLines(entry, 10, now + MINUTE).length, 2);
  assert.match(
    texts({ ...base, refused_at: now })[0] ?? "",
    /Retry time unknown/u
  );
  assert.deepEqual(
    changesAt(entry).toSorted((a, b) => a - b),
    [now + MINUTE, requests.resets_at, requests.resets_at]
  );
});

test("a service that never says what is left says so", () => {
  assert.equal(
    silentWords("Plex", { published: null, service: "plex" }),
    "Plex publishes no limit."
  );
  assert.equal(
    silentWords("Todoist", {
      published: "allows 1,000 requests every 15 minutes.",
      service: "todoist",
    }),
    "Todoist allows 1,000 requests every 15 minutes. It never says how much is left."
  );
});

test("the row says one thing, and only while there is something to say", () => {
  const row = (entry: Parameters<typeof firstStop>[0], at = now) =>
    firstStop({ ...base, ...entry }, 10, at)?.text;
  const few = { ...requests, remaining: 90 };
  const fewer = { ...requests, name: "search", limit: 30, remaining: 0 };
  assert.equal(row({ ...base, readings: [requests] }), undefined);
  assert.match(
    row({ ...base, readings: [requests, few, fewer] }) ?? "",
    /^0 of 30 requests left · Renews /u
  );
  const credits = {
    included: 3000,
    name: "credits",
    observed_at: now,
    period_end: now + 90 * 86_400_000,
    remaining: 90,
    unit: "credits",
  } as const;
  assert.match(
    row({ ...base, readings: [credits] }) ?? "",
    /^90 of 3.000 credits left · Period ends .*\.$/u
  );
  const held = { ...base, readings: [few], refused_at: now };
  assert.match(
    row({ ...held, retry_at: now + 10 * MINUTE }) ?? "",
    /^Too many requests/u
  );
  // Over before anybody reads it: what is left is the news.
  assert.match(row({ ...held, retry_at: now + MINUTE }) ?? "", /^90 of 5.000/u);
  // Without a retry time it is news for an hour.
  assert.match(row(held, now + 59 * MINUTE) ?? "", /^Too many requests at/u);
  assert.equal(row({ ...held, readings: [] }, now + 60 * MINUTE), undefined);
  // Refused no more, then renewed: nothing is left to say, with nothing asked.
  assert.match(
    row({ ...held, retry_at: now + 10 * MINUTE }, now + 10 * MINUTE) ?? "",
    /^90 of 5.000/u
  );
  assert.equal(
    row({ ...base, readings: [few] }, requests.resets_at),
    undefined
  );
  // A day old: what is left now, nobody knows.
  assert.equal(
    row({ ...base, readings: [credits] }, now + 86_400_000),
    undefined
  );
  // Most often a limit of a minute.
  const undated = { limit: 60, name: "requests", observed_at: now } as const;
  assert.equal(
    row({
      ...base,
      readings: [{ ...undated, remaining: 2, unit: "requests" }],
    }),
    undefined
  );
  assert.equal(
    row({ ...base, readings: [{ ...undated, remaining: 2, unit: "credits" }] }),
    "2 of 60 credits left."
  );
  // Whole again before anybody reads it.
  const burst = { every_seconds: 10, name: "requests", observed_at: now };
  assert.equal(
    row({
      ...base,
      readings: [{ ...burst, limit: 100, remaining: 1, unit: "requests" }],
    }),
    undefined
  );
});
