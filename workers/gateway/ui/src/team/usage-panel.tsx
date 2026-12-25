import { useAtom, useAtomSet, useAtomValue } from "iii-effect-ui/react";

import { readerFormat } from "../pool/moments.ts";
import { formatCount, formatShort } from "../pool/summary-format.ts";
import { Choice, UsageTitle } from "../pool/summary-header.tsx";
import { Kpi } from "../pool/summary-kpis.tsx";
import { Again } from "./again.tsx";
import type { Panel } from "./fresh-read.ts";
import { usageAgain, usageDays, usageRead } from "./panels-state.ts";
import type { UsageDays, UsageReport } from "./panels-state.ts";

const ranges = ([1, 7, 30, 90] as const).map((id) => ({
  id,
  label: id === 1 ? "1 day" : `${id} days`,
}));

// The tab can stay open across midnight. Label the returned local days,
// including on a 23- or 25-hour day. Ledger's upper bound is exclusive.
const reportDates = ({ current, zone }: UsageReport) => {
  try {
    const dates = new Intl.DateTimeFormat(readerFormat.locale, {
      dateStyle: "medium",
      timeZone: zone,
    });
    return `${dates.formatRange(current.from, current.to - 1)} · ${dates.resolvedOptions().timeZone}`;
  } catch {
    return null;
  }
};

const Figures = ({ current }: { current: UsageReport["current"] }) => {
  if (current.state === "missing") {
    return (
      <output className="pool-caption pool-status">
        {current.enrollment === "unobserved"
          ? "No enrollment data for this period yet."
          : "Missing data for this period."}
        {current.enrollment !== undefined &&
          " A new pool’s first figures come about an hour after its first full day, once three people used it together."}
      </output>
    );
  }
  if (current.pool === null) {
    return (
      <output className="pool-caption pool-status">Usage unavailable.</output>
    );
  }
  const average = current.tokensPerPersonPerDay;
  return (
    <>
      <div className="pool-kpi-grid">
        <Kpi
          name="Total tokens"
          label="Tokens"
          period="total"
          value={formatShort("tokens", current.pool.tokens)}
          line={current.pool.tokens === 0 ? "No tokens counted" : null}
        />
        <Kpi
          name="Tokens per person per day"
          label="Tokens per person per day"
          period="average"
          value={
            average === null ? "Unavailable" : formatShort("tokens", average)
          }
          line="Across everyone enrolled in the pool"
        />
      </div>
      {current.teams.length > 0 && (
        <>
          <h2 className="pool-section-title">By team</h2>
          <div className="pool-breakdown-card">
            <table className="pool-breakdown-table" aria-label="Tokens by team">
              <thead>
                <tr className="pool-rule-below">
                  <th className="pool-breakdown-header">Team</th>
                  <th className="pool-breakdown-header pool-align-right">
                    Tokens
                  </th>
                </tr>
              </thead>
              <tbody>
                {current.teams.map(({ team, totals }) => (
                  <tr key={team}>
                    <td className="pool-breakdown-cell pool-drill-name">
                      {team}
                    </td>
                    <td className="pool-breakdown-cell pool-number">
                      {formatCount(totals.tokens)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
};

export const UsageSummary = ({
  panel,
  again = false,
  days,
  onDays,
  onRetry,
}: {
  panel: Panel<UsageReport>;
  /** It is reading another time, so its heading and its choice of days stay. */
  again?: boolean;
  days: UsageDays;
  onDays: (days: UsageDays) => void;
  onRetry: () => void;
}) => {
  if (panel.kind === "unavailable" || (panel.kind === "reading" && !again)) {
    return null;
  }
  const dates = panel.kind === "shown" ? reportDates(panel.value) : null;
  return (
    <section data-gateway-team="usage" aria-label="Pool usage">
      <div className="pool-summary-header">
        <div className="pool-summary-header-line">
          <UsageTitle updating={panel.kind === "reading"} />
          <div className="pool-summary-choices">
            <Choice
              fill
              label="Range"
              value={days}
              onChange={onDays}
              options={ranges}
            />
          </div>
        </div>
      </div>
      {(panel.kind === "failed" ||
        (panel.kind === "shown" && dates === null)) && (
        <div role="alert" className="pool-read-error">
          <span className="pool-danger">
            {panel.kind === "failed" && panel.timedOut
              ? "Usage unavailable. The read took too long."
              : "Usage unavailable."}
          </span>
          <Again onClick={onRetry} />
        </div>
      )}
      {panel.kind === "shown" && dates !== null && (
        <>
          <p className="pool-caption">{dates}</p>
          {panel.value.current.enrollment === "partial" && (
            <p className="pool-caption">
              No data for days before enrollment tracking began.
            </p>
          )}
          <Figures current={panel.value.current} />
        </>
      )}
      <details className="pool-caption-pretty">
        <summary>Which tokens count?</summary>
        We count measured tokens only in 15-minute periods when at least three
        people were active together. Zero can still mean one or two people used
        the pool. Figures appear no earlier than 65 minutes after local
        midnight. Totals skip missing days, including days when the team writer
        restarted. The average needs an enrollment count for every day, even on
        missing days. Some teams may be omitted.
      </details>
    </section>
  );
};

export const UsagePanel = () => {
  const [days, setDays] = useAtom(usageDays);
  const read = useAtomValue(usageRead);
  const panel = useAtomValue(read.panel);
  const again = useAtomValue(usageAgain);
  const retry = useAtomSet(read.retry);
  return (
    <UsageSummary
      again={again}
      days={days}
      onDays={setDays}
      panel={panel}
      onRetry={() => {
        retry(undefined);
      }}
    />
  );
};
