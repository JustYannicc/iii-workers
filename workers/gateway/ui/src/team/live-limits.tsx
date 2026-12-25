import type { LimitRow } from "health-contract/live-limits";
import { useAtomValue } from "iii-effect-ui/react";

import { durationText } from "../limits.ts";
import {
  amount,
  LimitButton,
  LimitSection,
  ProviderLimits,
  tone,
} from "../pool/limit-parts.tsx";
import { formatMoment } from "../pool/moments.ts";
import { teamLimitSnapshot } from "./live-limit-state.ts";

interface Props {
  row: LimitRow;
  reserve: number;
  now: number;
}

const noReset = "No reset time yet";

// Balances are published when a quarter hour closes, the first ones of a new pool too.
const QUARTER_MS = 15 * 60_000;
const nextClose = (now: number) =>
  formatMoment((Math.floor(now / QUARTER_MS) + 1) * QUARTER_MS, undefined, {
    timeStyle: "short",
  });

// The gaps describe the size of the pool. They never mark individual balances.
const PoolTrack = ({ row, reserve }: Pick<Props, "row" | "reserve">) => {
  const band = row.cadence === "quarter";
  const fill = band ? row.upper - 10 : row.percent;
  const sections =
    row.total > 24
      ? Math.ceil(row.total / Math.ceil(row.total / 24))
      : row.total;
  return (
    <span
      className="pool-live-segment pool-live-pooled"
      aria-hidden="true"
      data-level={tone(fill, reserve)}
      style={{ maskSize: `${100 / sections}% 100%` }}
    >
      <span className="pool-live-fill" style={{ width: `${fill}%` }} />
      {band && <span className="pool-live-fill pool-live-band" />}
    </span>
  );
};

const PooledLimit = ({ row, reserve, now }: Props) => {
  const coverage = (
    <>
      {(row.measured < row.total || row.total > 24) && (
        <span className="pool-caption">
          {row.measured} of {row.total} accounts
        </span>
      )}
      {row.without > 0 && (
        <span className="pool-caption">{row.without} without this limit</span>
      )}
    </>
  );
  const track = <PoolTrack row={row} reserve={reserve} />;
  if (row.cadence === "quarter") {
    return (
      <div className="pool-live-row pool-live-snapshot">
        <span className="pool-live-caption">
          <span>{row.name}</span>
          <strong>
            {row.upper - 10}–{row.upper}% left
          </strong>
          {coverage}
        </span>
        {track}
      </div>
    );
  }
  const delay = row.nextReset === null ? undefined : row.nextReset - now;
  const detail = (
    <>
      <span>
        {row.percent}% left · {row.measured} of {row.total}{" "}
        {row.total === 1 ? "account" : "accounts"} · {reserve}% reserve
      </span>
      <span>
        {row.nextReset === null
          ? noReset
          : `Next reset ${formatMoment(row.nextReset)}`}
        {row.resetTogether &&
          ` · +${Number((100 - row.percent).toFixed(2))} points`}
      </span>
    </>
  );
  return (
    <LimitButton detail={detail}>
      <span className="pool-live-caption">
        <span>{row.name}</span>
        <strong>{amount(row.percent)} left</strong>
        {coverage}
        <span className="pool-caption pool-live-reset">
          {delay === undefined
            ? noReset
            : `${row.total > 1 ? "Next reset in" : "Resets in"} ${
                delay < 60_000 ? "<1m" : durationText(delay)
              }`}
        </span>
      </span>
      {track}
    </LimitButton>
  );
};

export const TeamLimits = () => {
  const { report, state, now } = useAtomValue(teamLimitSnapshot);
  if (state === "reading" || state === "unavailable") {
    return null;
  }
  if (!report || report.rows.length === 0) {
    return (
      <section aria-label="Left right now" className="gateway-ui-section">
        <div className="gateway-ui-section-head">
          <h2>Left right now</h2>
          <span className="pool-caption">
            No balances right now. The next are due after {nextClose(now)}.
          </span>
        </div>
      </section>
    );
  }
  const groups = Map.groupBy(report.rows, (row) => row.provider);
  const snapshot = report.rows.some((r) => r.cadence === "quarter");
  return (
    <LimitSection
      caption={
        snapshot ? "Updated every 15 minutes for small teams" : undefined
      }
    >
      {[...groups].map(([provider, rows]) => (
        <ProviderLimits key={provider} provider={provider}>
          {rows.map((row) => (
            <PooledLimit
              key={row.name}
              row={row}
              now={now}
              reserve={report.reservePercent}
            />
          ))}
        </ProviderLimits>
      ))}
    </LimitSection>
  );
};
