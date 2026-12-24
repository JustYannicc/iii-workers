import { useAtomValue } from "iii-effect-ui/react";

import { providerName } from "../format.ts";
import { durationText, LIMITS_NOT_TRACKED, READING_OLD_MS } from "../limits.ts";
import { ageText, coolingText, exactAgeText } from "../reading-age.ts";
import { dayText } from "../resets.ts";
import {
  amount,
  LimitButton,
  LimitSection,
  ProviderLimits,
  tone,
} from "./limit-parts.tsx";
import { liveLimits } from "./limit-state.ts";
import { segmentsRead } from "./live-limits.ts";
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
  const age = exactAgeText(segmentsRead(row), now);
  return (
    <>
      <span>
        {Number(balance.percent.toFixed(2))}% left · {measured} of{" "}
        {segments.length} read{age !== null && ` · ${age}`}
      </span>
      <span>
        Next reset {dayText(new Date(balance.reset).toISOString())} · +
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

/** The age every row with a figure shares, said once beside the lab's name. */
const sharedAge = (rows: readonly LiveRow[], at: number) => {
  const [first, ...others] = rows.flatMap((row) =>
    row.balance === null ? [] : [ageText(segmentsRead(row), at)]
  );
  return first !== undefined && others.every((age) => age === first)
    ? first
    : null;
};

const LimitBar = ({
  row,
  now,
  reserve,
  groupAge,
}: BarProps & { groupAge: string | null }) => {
  const { balance, name, segments, measured } = row;
  const delay = balance ? balance.reset - now : 0;
  const age = ageText(segmentsRead(row), now);
  const refilled = segments.includes("reset");
  const note = [
    balance && refilled && "Refilled, not read yet",
    age !== groupAge && age,
  ]
    .filter(Boolean)
    .join(" · ");
  const prefix = segments.length > 1 ? "Next reset in" : "Resets in";
  const missing = refilled ? "Refilled, not read yet" : "No reading";
  const countdown = delay < 60_000 ? "<1m" : durationText(delay);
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
          {balance ? `${prefix} ${countdown}` : missing}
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
  const untracked = groups.flatMap(({ provider, tracked }) =>
    tracked ? [] : [providerName(provider)]
  );
  return (
    <LimitSection
      caption={
        untracked.length > 0
          ? `${LIMITS_NOT_TRACKED}: ${untracked.join(", ")}`
          : undefined
      }
    >
      {groups.map(({ accounts, provider, readings, rows, tracked }) => {
        if (!tracked) {
          return null;
        }
        const groupAge = sharedAge(rows, at);
        const cooling = coolingText(readings, accounts, at);
        return (
          <ProviderLimits key={provider} provider={provider} age={groupAge}>
            {rows.length === 0 && <p className="pool-caption">No reading</p>}
            {rows.map((row) => (
              <LimitBar
                key={row.name}
                groupAge={groupAge}
                row={row}
                now={at}
                reserve={reserve}
              />
            ))}
            {cooling !== null && <p className="pool-caption">{cooling}</p>}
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
