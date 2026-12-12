import { useAtom } from "iii-effect-ui/react";

import { showHeatHours } from "../state.ts";
import { Button } from "./controls.tsx";
import type { PoolUsageSummaryResult } from "./pool-types.ts";
import { formatMetric } from "./summary-format.ts";
import { busiestQuietest, heatPeriod } from "./summary-heat.ts";
import { heat, heatHours } from "./summary-insights.ts";

const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const hours = Array.from({ length: 24 }, (_, hour) => hour);
const clock = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

/** The heatmap's hours as words, so a phone or keyboard can read what each cell means. */
const HourlyValues = function HourlyValues({
  summary,
}: {
  summary: PoolUsageSummaryResult;
}) {
  const [open, setOpen] = useAtom(showHeatHours);
  const entries = heatHours(summary.heatmap);
  if (entries.length === 0) {
    return null;
  }
  return (
    <div className="pool-heat-details">
      <Button
        size="xs"
        variant="link"
        className="pool-heat-link"
        aria-expanded={open}
        aria-controls="heatmap-hours"
        onClick={() => {
          setOpen(!open);
        }}
      >
        {open ? "Hide hourly values" : "Show hourly values"}
      </Button>
      {open && (
        <ul
          id="heatmap-hours"
          aria-label="Hourly values"
          className="pool-heat-values"
        >
          {entries.map((entry) => (
            <li
              key={`${entry.weekday} ${entry.hour}`}
              className="pool-heat-value-row"
            >
              <span className="pool-quiet">
                {weekdays[entry.weekday]} {clock(entry.hour)}
              </span>
              <span className="pool-tabular">
                {entry.value === null
                  ? "Tokens not recorded"
                  : `${formatMetric("tokens", entry.value)} tokens an hour`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

/** "When we use it": average tokens per weekday hour in the configured time zone, and its busiest and quietest. */
export const HeatCard = function HeatCard({
  summary,
}: {
  summary: PoolUsageSummaryResult;
}) {
  const map = summary.heatmap;
  const read = heat(map);
  const values = weekdays.flatMap((_, day) =>
    hours.map((hour) => read(day, hour) ?? 0)
  );
  const max = Math.max(...values, 1e-9);
  const words = map.status === "available" ? busiestQuietest(read) : null;
  return (
    <section aria-labelledby="heatmap-heading" className="pool-heat-card">
      <h3 id="heatmap-heading" className="pool-strong-label">
        When we use it
      </h3>
      <p className="pool-caption">
        Average tokens per hour, {heatPeriod(map, summary.timezone)},{" "}
        {summary.timezone}
      </p>
      {map.status === "unavailable" ? (
        <p className="pool-heat-empty">
          {map.reason ?? "No hourly records for this period."}
        </p>
      ) : (
        <>
          <div className="pool-heat-grid">
            {weekdays.map((label, day) => (
              <div key={label} className="pool-heat-day">
                <span className="pool-heat-day-label">{label}</span>
                {hours.map((hour) => {
                  const value = read(day, hour);
                  return (
                    <span
                      key={hour}
                      title={`${label} ${clock(hour)}: ${value === null ? "no records" : `${formatMetric("tokens", value)} tokens an hour`}`}
                      className={`pool-heat-cell ${value === null ? "pool-heat-unknown" : "pool-heat-known"}`}
                      style={
                        value === null
                          ? undefined
                          : { opacity: 0.08 + (value / max) * 0.82 }
                      }
                    />
                  );
                })}
              </div>
            ))}
            <span aria-hidden="true" />
            {hours.map((hour) => (
              <span key={hour} aria-hidden="true" className="pool-heat-hour">
                {hour % 6 === 0 ? String(hour).padStart(2, "0") : ""}
              </span>
            ))}
          </div>
          {words !== null && <p className="pool-heat-takeaway">{words}</p>}
          <HourlyValues summary={summary} />
        </>
      )}
    </section>
  );
};
