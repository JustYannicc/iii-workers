import type { PoolUsageSummaryResult } from "./pool-types.ts";
import { StatusChip } from "./status-chip.tsx";
import { historyAwareForecastLabel } from "./summary-forecast-status.ts";
import { formatShort } from "./summary-format.ts";
import { monthCard } from "./summary-month.ts";

/** The mock's month card: this month's est. cost so far and where it lands. */
export const MonthCard = function MonthCard({
  summary,
  hasHistory,
}: {
  summary: PoolUsageSummaryResult;
  hasHistory: boolean;
}) {
  const card = monthCard(summary);
  const { previous } = card;
  return (
    <section aria-label={card.title} className="pool-month-card">
      <span className="pool-caption">{card.title}</span>
      <span
        className={`pool-month-amount ${card.kind === "none" || card.value === "—" ? "pool-quiet" : ""}`}
      >
        {card.kind === "forecast" ? card.value : "—"}
      </span>
      {card.kind === "forecast" ? (
        <>
          <span className="pool-week-detail">{card.detail}</span>
          {card.progress !== null && (
            <span aria-hidden="true" className="pool-month-track">
              <span
                className="pool-month-fill"
                style={{ width: `${(card.progress * 100).toFixed(1)}%` }}
              />
            </span>
          )}
        </>
      ) : (
        <span className="pool-month-status">
          {card.chip && (
            <StatusChip tone={card.chip.tone}>
              {historyAwareForecastLabel(card.chip.label, hasHistory)}
            </StatusChip>
          )}
          {card.sentence}
        </span>
      )}
      <p className="pool-month-note">
        {previous &&
          `${previous.name} was ${previous.atLeast ? "at least " : ""}${formatShort("cost", previous.value)}. `}
        At API prices; your subscriptions cost a fraction.
      </p>
    </section>
  );
};
