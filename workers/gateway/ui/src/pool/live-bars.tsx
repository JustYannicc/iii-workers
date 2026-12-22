import { useAtomValue } from "iii-effect-ui/react";
import { useId, useState } from "react";

import { agoText, providerName } from "../format.ts";
import { durationText, READING_OLD_MS, readAgeText } from "../limits.ts";
import { weeklyPosition } from "../verdict.ts";
import { LabMark } from "./lab.tsx";
import { liveLimits } from "./limit-state.ts";
import type { LiveGroup, LiveRow } from "./live-limits.ts";
import { formatMoment } from "./moments.ts";

const amount = (percent: number) => {
  if (percent > 0 && percent < 1) {
    return "<1%";
  }
  return percent > 99 && percent < 100 ? ">99%" : `${Math.round(percent)}%`;
};

const tone = (percent: number, reserve: number) => {
  if (percent === 0) {
    return "empty";
  }
  return weeklyPosition(percent / 100, reserve) === "above"
    ? "good"
    : "reserve";
};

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
  return (
    <>
      <span>
        {Number(balance.percent.toFixed(2))}% left · {measured} of{" "}
        {segments.length} read · {agoText(balance.oldest, now)}
      </span>
      <span>
        Next reset {formatMoment(balance.reset)} · +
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

const rowAge = (row: LiveRow, at: number) =>
  row.balance && readAgeText(row.balance.oldest, at);

const sharedAge = (rows: readonly LiveRow[], at: number) => {
  const ages = rows.map((row) => rowAge(row, at));
  const repeated = ages.find(
    (age, index) => age !== null && ages.indexOf(age) !== index
  );
  return repeated ?? null;
};

const LimitBar = ({
  row,
  now,
  reserve,
  groupAge,
}: BarProps & { groupAge: string | null }) => {
  const id = useId();
  const [open, setOpen] = useState(false);
  const { balance, name, segments, measured } = row;
  const delay = balance ? balance.reset - now : 0;
  const age = rowAge(row, now);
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
    <div className="pool-live-row">
      <button
        type="button"
        aria-describedby={id}
        aria-expanded={open}
        onMouseEnter={() => {
          setOpen(true);
        }}
        onMouseLeave={() => {
          setOpen(false);
        }}
        onFocus={() => {
          setOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
        }}
        onClick={(event) => {
          event.currentTarget.focus();
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setOpen(false);
          }
        }}
      >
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
      </button>
      <span role="tooltip" id={id} hidden={!open} className="pool-live-detail">
        <Detail row={row} now={now} reserve={reserve} />
      </span>
    </div>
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
}) =>
  groups.length ? (
    <section
      aria-label="Left right now"
      className="gateway-ui-section pool-live"
    >
      <div className="gateway-ui-section-head">
        <h2>Left right now</h2>
      </div>
      <ul className="pool-live-groups">
        {groups.map(({ provider, rows }) => {
          const groupAge = sharedAge(rows, at);
          return (
            <li key={provider}>
              <h3 className="pool-lab-title">
                <LabMark
                  provider={provider}
                  identity={{ name: providerName(provider) }}
                  size="small"
                />
                {providerName(provider)}
                {groupAge !== null && (
                  <span className="pool-caption">{groupAge}</span>
                )}
              </h3>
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
            </li>
          );
        })}
      </ul>
    </section>
  ) : null;

export const PersonalBars = ({ reserve }: { reserve: number }) => {
  const snapshot = useAtomValue(liveLimits);
  return <LiveBars {...snapshot} reserve={reserve} />;
};
