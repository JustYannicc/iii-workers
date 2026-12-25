import { Badge, uiClasses } from "@iii-dev/console-ui";

import type { UsageAccountSeries } from "../../../src/history-contract.ts";
import { accountEmail } from "../account-name.ts";
import { labHealth } from "../account-state.ts";
import { AccountTitle } from "../account-title.tsx";
import { accountPages } from "./account-pages.ts";
import type { SeriesRead } from "./account-pages.ts";
import { Button } from "./controls.tsx";
import type { PoolView, Result } from "./pool-types.ts";
import { formatCount, formatMetric, plural } from "./summary-format.ts";
import { groupTotal } from "./summary-model.ts";
import type { Metric } from "./summary-model.ts";

interface Value {
  readonly value: number | null;
  readonly missing: number;
}

/** "≥ $3.10 · 2 without a price": a known sum never reads as the whole when some is missing. */
const Amount = function Amount({
  metric,
  value,
}: {
  metric: Metric;
  value: Value;
}) {
  return (
    <>
      {value.missing > 0 && value.value !== null ? "≥ " : ""}
      {formatMetric(metric, value.value)}
    </>
  );
};

const missingText = (metric: Metric, missing: number) =>
  missing === 0 || metric === "requests"
    ? ""
    : ` · ${formatCount(missing)} without ${metric === "tokens" ? "token counts" : "a price"}`;

const accountLocation = {
  "imported-only": ["Imported only", "Imported account"],
  unknown: ["Unknown", "Unknown account"],
  "no-account-recorded": ["Unattributed", "No account recorded"],
  current: ["In pool", "Former pool account"],
  former: ["In pool", "Former pool account"],
} as const;

/** An id with a colon was made by the import and tells nobody which account it is. */
const ownIndex = (id: string | null) =>
  id === null || id.includes(":") ? "" : id;

const AccountRows = function AccountRows({
  groups,
  lab,
  metric,
  view,
  now,
}: {
  groups: readonly UsageAccountSeries[];
  now: number;
  lab: string;
  metric: Metric;
  view: PoolView | undefined;
}) {
  const mine = groups.filter((group) => group.key.provider === lab);
  if (mine.length === 0) {
    return <p className="pool-drill-empty">No account used this lab.</p>;
  }
  const rows = mine
    .map((group, index) => {
      const { account: id } = group.key;
      const account = view?.accounts.find((entry) => entry.index === id);
      const display = group.accountDisplay;
      const [where, fallback] =
        accountLocation[
          display?.kind ?? (id === null ? "no-account-recorded" : "former")
        ];
      const email =
        (account === undefined ? undefined : accountEmail(account)) ??
        (display === undefined ? undefined : accountEmail(display));
      return {
        key: `${where} ${index}`,
        named: {
          index: account?.index ?? display?.index ?? ownIndex(id),
          label: account?.label ?? display?.label ?? fallback,
          ...(email !== undefined && { email }),
        },
        where:
          account === undefined && where === "In pool"
            ? "Former pool account"
            : where,
        health: account === undefined ? undefined : labHealth([account], now),
        value: groupTotal(
          {
            provider: group.key.provider,
            buckets: group.buckets,
            countsOnly: false,
          },
          metric
        ),
        requests: group.buckets.reduce(
          (sum, bucket) => sum + bucket.requests,
          0
        ),
      };
    })
    .toSorted((a, b) => (b.value.value ?? -1) - (a.value.value ?? -1));
  return (
    <ul className="pool-grid">
      {rows.map((row) => (
        <li key={row.key} className="pool-drill-row">
          <div className="pool-drill-identity">
            <div className="pool-drill-name-line">
              <AccountTitle account={row.named} className="pool-drill-name" />
              <Badge>{row.where}</Badge>
            </div>
            {row.health && (
              <span className="pool-caption">{row.health.text}</span>
            )}
          </div>
          <span className="pool-number">
            <Amount metric={metric} value={row.value} />
            <span className="pool-drill-count">
              {plural(row.requests, "request", "requests")}
              {missingText(metric, row.value.missing)}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
};

export const Drilldown = function Drilldown({
  read,
  lab,
  metric,
  view,
  onRetry,
  now,
}: {
  read: Result<SeriesRead> | undefined;
  lab: string;
  metric: Metric;
  view: PoolView | undefined;
  onRetry: () => void;
  now: number;
}) {
  if (read === undefined) {
    return (
      <output className="pool-drill-loading">
        <span className={uiClasses.spin} aria-hidden="true">
          ◌
        </span>{" "}
        Reading accounts…
      </output>
    );
  }
  if (!read.ok) {
    return (
      <div className="pool-drill-error">
        <span className="pool-danger">{read.message}</span>
        <Button size="xs" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      </div>
    );
  }
  return (
    <>
      {(read.value.truncated || read.value.asOfChanged) && (
        <output className="pool-drill-notice">
          {read.value.truncated
            ? `Accounts are partial: more than ${accountPages} pages for this range. Choose a shorter range for every account.`
            : "Usage changed while accounts were read. Refresh for one consistent read."}
        </output>
      )}
      <AccountRows
        groups={read.value.groups}
        lab={lab}
        metric={metric}
        view={view}
        now={now}
      />
    </>
  );
};
