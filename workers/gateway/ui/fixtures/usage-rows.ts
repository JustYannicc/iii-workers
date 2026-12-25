import type {
  UsageOverview,
  UsageRange,
  UsageSummaryBucket,
  UsageSummaryGroup,
} from "../../src/history-contract.ts";
import {
  addUsageDays,
  usageDay,
  usageDayStart,
  usageWeekday,
} from "../src/pool/usage-calendar.ts";
import type { Account } from "../src/types.ts";

export const fixtureNow = Date.parse("2026-11-29T13:14:00Z");
export const stamp = (offset = 0) =>
  new Date(fixtureNow + offset).toISOString();
export const firstDay = "2026-05-01";
export const firstAt = new Date(usageDayStart(firstDay, "UTC")).toISOString();
export const lastImportAt = "2026-11-27T09:00:00.000Z";
export const cutoff = "2026-11-26";
const sizes = [0.23, 0.27, 0.3, 0.27, 0.23, 0.09, 0.11] as const;
const hour = 3_600_000;
export const labs = ["claude", "codex", "xai"] as const;
const models = [
  ["claude-sonnet-4-5", "claude-opus-4-5"],
  ["gpt-5.1-codex", "gpt-5.1"],
  ["grok-4-fast", "grok-code-fast-1"],
] as const;

const seats = [
  ["claude", "amber", "max", 58, 73],
  ["claude", "casey.with.a.long.family.name", "max", 21, 38],
  ["claude", "elias", "max", 49, 60],
  ["codex", "indigo", "pro", 61, 84],
  ["codex", "jules", "pro", 86, 95],
  ["codex", "marin", "plus", 47, 62],
  ["xai", "river", undefined, null, null],
  ["xai", "rowan", undefined, null, null],
] as const;

export const fixtureAccounts: readonly (Account & {
  kind: (typeof labs)[number];
})[] = seats.map(([kind, person, plan, weekly, fiveHour], index) => {
  const account: Account & { kind: (typeof labs)[number] } = {
    kind,
    label: `account-${index + 1}`,
    index: `fixture-${index + 1}`,
    email: `${person}@example.com`,
    available: index !== 2,
    enabled: true,
    status: index === 2 ? "unauthorized" : "active",
    cooldowns: [],
    limits: {
      observedAt: stamp(-120_000 - index * 5000),
      signals: {},
      windows:
        weekly === null || fiveHour === null
          ? []
          : [
              {
                name: "7d",
                leftPercent: weekly,
                windowMinutes: 10_080,
                resetsAt: stamp((18 + index * 12) * hour),
              },
              {
                name: "5h",
                leftPercent: fiveHour,
                windowMinutes: 300,
                resetsAt: stamp((1 + index / 4) * hour),
              },
            ],
    },
    modelLimits: {},
  };
  return plan === undefined ? account : { ...account, plan };
});

const measure = (sum: number, known: number) => ({
  sum: String(sum),
  known,
  missing: 0,
});

const dayRows = function dayRows(
  day: string,
  index: number,
  from: number,
  to: number
) {
  const at = usageDayStart(day, "UTC");
  const end = usageDayStart(addUsageDays(day, 1), "UTC");
  const fraction = (Math.min(to, end) - Math.max(from, at)) / (end - at);
  const weekday = usageWeekday(day);
  const weekdayShare = sizes[weekday] ?? 0.1;
  return fixtureAccounts.flatMap((account, seat) => {
    const lab = labs.indexOf(account.kind);
    const modelsForLab = models[lab] ?? [];
    return modelsForLab.map((model, kind) => {
      const requests = Math.floor(
        weekdayShare *
          (3800 + index * 11) *
          (1 - lab * 0.31) *
          (kind === 0 ? 0.78 : 0.22) *
          (0.82 + ((index * 13 + seat * 19) % 35) / 100) *
          fraction
      );
      const limited =
        kind === 0 && lab < 2 && (index + seat) % 13 === 0
          ? Math.min(requests, 6)
          : 0;
      const failed = Math.min(
        requests,
        limited + ((index + seat * 2 + kind) % 5)
      );
      const input = requests * (4800 + lab * 1700);
      const output = requests * (860 + kind * 610);
      const cacheRead = requests * (20_000 + (index % 9) * 1100);
      const cacheWrite = requests * 322;
      const reasoning = lab === 1 ? requests * 1300 : 0;
      const amount =
        requests *
        ((8 + ((index + seat) % 13)) / 100) *
        (kind === 1 ? 1.27 : 1);
      const bucket: UsageSummaryBucket = {
        at: new Date(Math.max(from, at)).toISOString(),
        end: new Date(Math.min(to, end)).toISOString(),
        partial: fraction < 1,
        requests,
        failed,
        limited,
        details: {
          tokens: {
            input: measure(input, requests),
            output: measure(output, requests),
            cacheRead: measure(cacheRead, requests),
            cacheWrite: measure(cacheWrite, requests),
            reasoning: measure(reasoning, requests),
            total: measure(
              input + output + cacheRead + cacheWrite + reasoning,
              requests
            ),
          },
          apiEstimate: {
            status: "available",
            amount: amount.toFixed(4),
            currency: "USD",
            pricedRequests: requests,
            excluded: { unknownKind: 0, unknownKindValue: null, unpriced: 0 },
            price: null,
          },
        },
      };
      return {
        day,
        provider: account.kind,
        account: account.index,
        model,
        bucket,
      };
    });
  });
};

export const fixtureDays = (range: UsageRange) => {
  const from = Math.max(Date.parse(firstAt), Date.parse(range.from));
  const to = Math.min(fixtureNow, Date.parse(range.to));
  const days: string[] = [];
  for (
    let day = usageDay(from, "UTC");
    usageDayStart(day, "UTC") < to;
    day = addUsageDays(day, 1)
  ) {
    days.push(day);
  }
  return days;
};

export const fixtureRows = (range: UsageRange) =>
  fixtureDays(range).flatMap((day) => {
    const index = Math.round(
      (Date.parse(day) - Date.parse(firstDay)) / 86_400_000
    );
    return dayRows(
      day,
      index,
      Date.parse(range.from),
      Math.min(fixtureNow, Date.parse(range.to))
    );
  });
export type FixtureRow = ReturnType<typeof fixtureRows>[number];

export const mergedBucket = function mergedBucket(
  rows: readonly FixtureRow[]
): UsageSummaryBucket {
  const first = rows[0]?.bucket;
  if (!first?.details) {
    throw new Error("A fixture bucket needs recorded usage");
  }
  const total = (value: (bucket: UsageSummaryBucket) => number) =>
    rows.reduce((sum, row) => sum + value(row.bucket), 0);
  const requests = total((bucket) => bucket.requests);
  const count = (key: keyof typeof first.details.tokens) =>
    measure(
      total((bucket) => Number(bucket.details?.tokens[key].sum)),
      requests
    );
  return {
    ...first,
    requests,
    failed: total((bucket) => bucket.failed),
    limited: total((bucket) => bucket.limited),
    details: {
      tokens: {
        input: count("input"),
        output: count("output"),
        cacheRead: count("cacheRead"),
        cacheWrite: count("cacheWrite"),
        reasoning: count("reasoning"),
        total: count("total"),
      },
      apiEstimate: {
        ...first.details.apiEstimate,
        amount: total((bucket) =>
          Number(bucket.details?.apiEstimate.amount)
        ).toFixed(4),
        pricedRequests: requests,
      },
    },
  };
};

export const dailyBuckets = function dailyBuckets(
  rows: readonly FixtureRow[]
): UsageSummaryBucket[] {
  return [...Map.groupBy(rows, (row) => row.day).values()].map(mergedBucket);
};

export const groups = function groups(
  rows: readonly FixtureRow[],
  by: "provider" | "model"
): UsageSummaryGroup[] {
  return [...Map.groupBy(rows, (row) => row[by])].map(([value, group]) => {
    const result = {
      provider: by === "provider" ? value : (group[0]?.provider ?? null),
      countsOnly: false,
      buckets: dailyBuckets(group),
    };
    return by === "model" ? { ...result, model: value } : result;
  });
};

const imported = fixtureRows({
  from: firstAt,
  to: new Date(usageDayStart(cutoff, "UTC")).toISOString(),
});
const importEnd = imported.at(-1)?.bucket.end ?? firstAt;
export const importedRows = imported.reduce(
  (sum, row) => sum + row.bucket.requests,
  0
);
export const liveRows = fixtureRows({ from: importEnd, to: stamp() }).reduce(
  (sum, row) => sum + row.bucket.requests,
  0
);
export const sources: UsageOverview["coverage"]["sources"] = [
  {
    source: "history-export",
    kind: "import",
    firstAt,
    lastAt: importEnd,
    completion: {
      frozenFrom: firstAt,
      frozenTo: importEnd,
      verifiedRows: String(importedRows),
    },
  },
  { source: "gateway", kind: "gateway", firstAt: importEnd, lastAt: stamp() },
];
