import { useAtomValue } from "iii-effect-ui/react";

import { providerName } from "../format.ts";
import { LIMITS_NOT_TRACKED, READING_OLD_MS } from "../limits.ts";
import type { Reading } from "../limits.ts";
import {
  ageText,
  detailAgeText,
  modelAgeText,
  restingText,
} from "../reading-age.ts";
import { dateText, untilText } from "../when.ts";
import {
  amount,
  LimitButton,
  LimitSection,
  ProviderLimits,
  tone,
} from "./limit-parts.tsx";
import { liveLimits } from "./limit-state.ts";
import type { LiveGroup, LiveRow } from "./live-limits.ts";

interface BarProps {
  readonly row: LiveRow;
  readonly reserve: number;
  readonly now: number;
}

const Track = ({ row, reserve, now }: BarProps) => (
  <span
    aria-hidden="true"
    className="pool-live-track"
    style={{
      gridTemplateColumns: `repeat(${Math.min(24, row.segments.length)},minmax(0,1fr))`,
    }}
  >
    {row.segments.map((part, position) => (
      <span
        key={`${row.name}-${position}`}
        className="pool-live-segment"
        data-level={
          part === "unknown" || part === "reset"
            ? part
            : tone(part.percent, reserve)
        }
        data-old={
          part !== "unknown" &&
          part !== "reset" &&
          now - part.at >= READING_OLD_MS
        }
      >
        {part !== "unknown" && part !== "reset" && (
          <span
            className="pool-live-fill"
            style={{ width: `${part.percent}%` }}
          />
        )}
      </span>
    ))}
  </span>
);

const Detail = ({ row, now, reserve }: BarProps) => {
  const { balance, measured, segments } = row;
  if (!balance) {
    return "Waiting for the next reading.";
  }
  const age = detailAgeText(row.readings, now);
  return (
    <>
      <span>
        {amount(balance.percent)} left · {measured} of {segments.length} read
        {age !== null && ` · ${age}`}
      </span>
      <span>
        Next reset {dateText(balance.reset)} · +
        {Number(balance.restored.toFixed(2))} points
      </span>
      <span>
        {amount(balance.timePercent)} time left · {reserve}% reserve
      </span>
      <span
        className="pool-live-segment"
        aria-hidden="true"
        data-level={tone(balance.percent, reserve)}
      >
        <span
          className="pool-live-fill"
          style={{ width: `${balance.percent}%` }}
        />
        <span
          className="pool-live-time"
          style={{ left: `${balance.timePercent}%` }}
        />
      </span>
    </>
  );
};

const LimitBar = ({
  row,
  now,
  reserve,
  lab,
}: BarProps & { lab: readonly Reading[] }) => {
  const { balance, name, segments, measured } = row;
  const refilled = segments.filter((part) => part === "reset").length;
  const age = row.model ? modelAgeText(row.readings, lab, now) : null;
  const note = [
    balance && refilled > 0 ? `${refilled} refilled, not read yet` : null,
    age,
  ]
    .filter((part) => part !== null)
    .join(" · ");
  const prefix = segments.length > 1 ? "Next reset in" : "Resets in";
  const missing = refilled > 0 ? "Refilled, not read yet" : "No reading";
  return (
    <LimitButton detail={<Detail row={row} now={now} reserve={reserve} />}>
      <span className="pool-live-caption">
        <span>{name}</span>
        <strong>{balance ? amount(balance.percent) : "—"}</strong>
        {balance && measured < segments.length && (
          <span className="pool-caption">
            {measured}/{segments.length} read
          </span>
        )}
        <span className="pool-caption pool-live-reset">
          {balance ? `${prefix} ${untilText(balance.reset, now)}` : missing}
        </span>
      </span>
      <Track row={row} reserve={reserve} now={now} />
      {note !== "" && <span className="pool-caption">{note}</span>}
    </LimitButton>
  );
};

export const LiveBars = ({
  groups,
  at,
  reserve,
}: {
  groups: readonly LiveGroup[];
  at: number;
  reserve: number;
}) => {
  if (groups.length === 0) {
    return null;
  }
  const unread = groups.flatMap(({ provider, read }) =>
    read ? [] : [providerName(provider)]
  );
  return (
    <LimitSection
      caption={
        unread.length > 0
          ? `${LIMITS_NOT_TRACKED}: ${unread.join(", ")}`
          : undefined
      }
    >
      {groups.map(({ provider, read, readings, rows }) => {
        if (!read) {
          return null;
        }
        const age = ageText(readings, at);
        const resting = restingText(readings, at);
        return (
          <ProviderLimits key={provider} provider={provider} age={age}>
            {rows.length === 0 && <p className="pool-caption">No reading</p>}
            {rows.map((row) => (
              <LimitBar
                key={row.name}
                lab={readings}
                row={row}
                now={at}
                reserve={reserve}
              />
            ))}
            {resting !== null && <p className="pool-caption">{resting}</p>}
          </ProviderLimits>
        );
      })}
    </LimitSection>
  );
};

export const PersonalBars = ({ reserve }: { reserve: number }) => {
  const snapshot = useAtomValue(liveLimits);
  return <LiveBars {...snapshot} reserve={reserve} />;
};
