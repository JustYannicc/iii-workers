import { useMemo, useSyncExternalStore } from "react";

import { isServing } from "../account-state.ts";
import { providerName } from "../format.ts";
import { accountWindow, poolWindows } from "../limits.ts";
import { GaugeCard } from "./gauge.tsx";
import { formatMoment } from "./moments.ts";
import type { PoolView } from "./pool-types.ts";

const week = 7 * 24 * 60 * 60 * 1000;

// The rest of the overview ticks every 30 seconds. Remove a weekly
// reading at its reset, even if that falls between ticks.
const useWeeklyTime = (view: PoolView, now: number) => {
  const clock = useMemo(() => {
    const resets = view.accounts.flatMap((account) => {
      const reset = accountWindow(account, "weekly", now)?.resetsAt;
      return reset === undefined ? [] : [Date.parse(reset)];
    });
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

export const WeeklyGauges = ({
  view,
  current,
  now,
  onOpenLab,
}: {
  view: PoolView;
  current: boolean;
  now: number;
  onOpenLab: (lab: string) => void;
}) => {
  const observed = useWeeklyTime(view, now);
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
          return (
            <GaugeCard
              key={id}
              name={providerName(id)}
              link="View accounts"
              onOpen={() => {
                onOpenLab(id);
              }}
              dial={
                complete
                  ? { percent: Math.round(weekly.share * 100), tone: "plain" }
                  : undefined
              }
              label={
                complete ? "Weekly share left" : "No complete weekly reading"
              }
            >
              {complete && weekly.readAt !== null
                ? `Oldest reading ${formatMoment(weekly.readAt)}`
                : null}
            </GaugeCard>
          );
        })}
      </ul>
    </section>
  );
};
