import { useMemo, useSyncExternalStore } from "react";

import { isServing } from "../account-state.ts";
import { plural, providerName, whenText } from "../format.ts";
import {
  accountWindow,
  LIMITS_NOT_TRACKED,
  limitsRead,
  poolWindows,
} from "../limits.ts";
import { coolingText, exactAgeText } from "../reading-age.ts";
import { dayText } from "../resets.ts";
import { weeklyPosition, weeklyReservePercent } from "../verdict.ts";
import type { EnoughRow } from "./enough-accounts.ts";
import { GaugeCard } from "./gauge.tsx";
import type { GaugeDetail } from "./gauge.tsx";
import type { PoolView } from "./pool-types.ts";

export { weeklyReservePercent } from "../verdict.ts";

const week = 7 * 24 * 60 * 60 * 1000;

// The rest of the overview ticks every 30 seconds. Remove a weekly
// reading at its reset, even if that falls between ticks.
const useWeeklyTime = (view: PoolView, now: number) => {
  const clock = useMemo(() => {
    const resets = view.accounts.flatMap((account) => {
      const reset = accountWindow(account, "weekly", now)?.resetsAt;
      return reset === undefined ? [] : [Date.parse(reset)];
    });
    resets.push(...(view.speeds ?? []).map((speed) => speed.expiresAt));
    const read = () => {
      const current = Date.now();
      return Math.max(now, ...resets.filter((at) => at <= current));
    };
    const subscribe = (update: () => void) => {
      const current = Date.now();
      const timers = [...new Set(resets)].flatMap((at) =>
        at > current && at <= current + week
          ? [setTimeout(update, at - current)]
          : []
      );
      window.addEventListener("focus", update);
      document.addEventListener("visibilitychange", update);
      return () => {
        for (const timer of timers) {
          clearTimeout(timer);
        }
        window.removeEventListener("focus", update);
        document.removeEventListener("visibilitychange", update);
      };
    };
    return { read, subscribe };
  }, [view, now]);
  return useSyncExternalStore(clock.subscribe, clock.read, () => now);
};

const reading = (share: number, reserve: number) => {
  const percent = share * 100;
  if (percent === 0) {
    return {
      dial: { percent, reserve, tone: "short" },
      status: "Weekly limit used up",
    } as const;
  }
  if (reserve === 0) {
    return {
      dial: { percent, reserve, tone: "good" },
      status: "Quota left",
    } as const;
  }
  const position = weeklyPosition(share, reserve);
  if (position === "at") {
    return {
      dial: { percent: reserve, reserve, tone: "warn" },
      status: "At reserve",
    } as const;
  }
  const above = position === "above";
  return {
    dial: { percent, reserve, tone: above ? "good" : "warn" },
    status: above ? "Above reserve" : "Using the reserve",
  } as const;
};

type Speed = NonNullable<PoolView["speeds"]>[number];

const speedDetails = (speed: Speed, now: number) => {
  const details = [
    {
      label: "Window",
      value: speed.window === "session" ? "5-hour" : "Weekly",
    },
    { label: "If this keeps up", value: `${Math.round(speed.percent)}% left` },
    {
      label: "Pace",
      value: "Last five minutes compared with recent active hours",
    },
    {
      label: "Projected to",
      value: dayText(new Date(speed.until).toISOString()),
    },
  ];
  if (speed.emptyAt !== undefined) {
    details.push({
      label: "Time until empty",
      value: `${Math.max(0, Math.ceil((speed.emptyAt - now) / 60_000))} min`,
    });
  }
  return details;
};

const currentReading = (
  view: PoolView,
  id: string,
  observed: number,
  count: number,
  share: number,
  row: EnoughRow | undefined
) => {
  const reserve = weeklyReservePercent(view);
  if (
    share === 0 &&
    row?.verdict?.chip === "Tight" &&
    "count" in row.shortfall &&
    row.shortfall.until > observed
  ) {
    const { count: additionalAtZero, until } = row.shortfall;
    return {
      dial: { percent: 0, reserve, tone: "short" as const, additionalAtZero },
      summary: `to last until ${whenText(until)}`,
    };
  }
  const verdict = row?.verdict;
  const warning = verdict?.tone === "warn" && share > 0 ? verdict : undefined;
  const speed =
    share > 0 &&
    count === view.accounts.filter((a) => a.kind === id && a.enabled).length
      ? view.speeds?.find((s) => s.kind === id && observed < s.expiresAt)
      : undefined;
  const { dial, status } = reading(
    Math.min(share, (speed?.percent ?? 100) / 100),
    reserve
  );
  const summary = speed
    ? `${speed.multiple}×${speed.multiple === 10 ? "+" : ""} faster than usual`
    : (warning?.chip ?? status);
  return { speed, dial, summary, warning };
};

export const WeeklyGauges = ({
  view,
  rows,
  current,
  now,
  onOpenLab,
}: {
  view: PoolView;
  rows?: readonly EnoughRow[] | undefined;
  current: boolean;
  now: number;
  onOpenLab: (lab: string) => void;
}) => {
  const observed = useWeeklyTime(view, now);
  const reserve = weeklyReservePercent(view);
  if (!current || !view.accounts.length) {
    return null;
  }
  return (
    <section
      aria-label="Weekly quota remaining"
      className="gateway-ui-section"
      data-weekly-gauges=""
    >
      <div className="gateway-ui-section-head">
        <h2>Weekly quota remaining</h2>
      </div>
      <ul className="pool-gauge-list">
        {view.providers.map(({ id }) => {
          const active = view.accounts.filter(
            (a) => a.kind === id && isServing(a)
          );
          const weekly = poolWindows(active, "weekly", observed);
          const complete =
            weekly !== null &&
            weekly.of === active.length &&
            weekly.resets === weekly.of &&
            active.every((account) => {
              const read = Date.parse(account.limits.observedAt ?? "");
              const reset = accountWindow(
                account,
                "weekly",
                observed
              )?.resetsAt;
              return (
                account.limits.status !== "error" &&
                read <= now &&
                reset !== undefined &&
                Date.parse(reset) <= read + week
              );
            });
          const shared = {
            name: providerName(id),
            link: "View accounts",
            onOpen: () => {
              onOpenLab(id);
            },
          };
          if (!limitsRead(id)) {
            return (
              <GaugeCard
                key={id}
                {...shared}
                status={LIMITS_NOT_TRACKED}
                details={[
                  {
                    label: "Why",
                    value: "Gateway tracks limits for Claude and Codex only.",
                  },
                ]}
              />
            );
          }
          if (!complete) {
            return (
              <GaugeCard
                key={id}
                {...shared}
                status="Reading unavailable"
                details={[
                  {
                    label: "Weekly share left",
                    value: "No complete weekly reading",
                  },
                ]}
              />
            );
          }
          const { dial, summary, speed, warning } = currentReading(
            view,
            id,
            observed,
            active.length,
            weekly.share,
            rows?.find((row) => row.lab === id)
          );
          const details: GaugeDetail[] = [
            { label: "Reserve", value: `${reserve}%`, change: "gateway" },
          ];
          if ("additionalAtZero" in dial) {
            details.push({
              label: "Estimate",
              value: `At this week’s pace, ${plural(dial.additionalAtZero, "extra account", "extra accounts")} or more.`,
            });
          }
          if (speed) {
            details.unshift(...speedDetails(speed, observed), {
              label: "Weekly share left",
              value: `${Math.round(weekly.share * 100)}%`,
            });
          }
          if (view.learningSpeed?.includes(id) === true) {
            details.push({ label: "Pace", value: "Learning the usual speed" });
          }
          if (warning) {
            details.push({
              label: "Why",
              value: warning.reason ?? warning.text,
            });
          }
          const read = [
            exactAgeText(weekly.readings, now),
            coolingText(weekly.readings, weekly.of, now),
          ].filter((part) => part !== null);
          if (read.length > 0) {
            details.push({ label: "Read", value: read.join(" · ") });
          }
          return (
            <GaugeCard
              key={id}
              {...shared}
              dial={{ ...dial, accounts: weekly.of }}
              status={summary}
              statusTone={warning && dial.tone === "good" ? "warn" : dial.tone}
              details={details}
            />
          );
        })}
      </ul>
    </section>
  );
};
