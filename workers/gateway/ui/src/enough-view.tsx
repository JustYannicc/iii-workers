// "Do we have enough accounts?": one row per lab: the lab, its accounts' health, weekly and 5-hour left in accounts' worth, and a verdict.
import { Card } from "@iii-dev/console-ui";

import { LabTile, Meter, ToneChip } from "./bits.tsx";
import {
  fiveHourCoverage,
  missingFiveHourText,
  missingWeeklyText,
  resetText,
  uncountedText,
  weeklyText,
} from "./enough.ts";
import type { EnoughRow } from "./enough.ts";
import { percentText, plural } from "./format.ts";
import { readAgeText } from "./limits.ts";

type When = (at: string) => string;

const Weekly = ({
  row,
  when,
  now,
}: {
  row: EnoughRow;
  when: When;
  now: number;
}) => {
  const { weekly } = row;
  if (weekly === null) {
    return <span className="gateway-ui-quiet">{missingWeeklyText(row)}</span>;
  }
  const text = weeklyText(row, weekly);
  const notes = [
    resetText(weekly, when),
    uncountedText(row),
    readAgeText(weekly.readAt, now),
  ].filter((note): note is string => note !== null);
  return (
    <div className="gateway-ui-cell">
      <div className="gateway-ui-topline">
        <span className="gateway-ui-big">{text.amount}</span>
        <span className="gateway-ui-quiet">{text.label}</span>
        <span className="gateway-ui-share">{percentText(weekly.share)}</span>
      </div>
      <Meter label={`${row.name} weekly left`} share={weekly.share} />
      {notes.length > 0 && (
        <div className="gateway-ui-quiet">{notes.join(" · ")}</div>
      )}
    </div>
  );
};

const FiveHour = ({ row, now }: { row: EnoughRow; now: number }) => {
  const window = row.fiveHour;
  if (window === null) {
    const text = missingFiveHourText(row);
    return text === "—" ? (
      <span
        aria-label={`${row.name}'s limits aren't read here`}
        className="gateway-ui-quiet"
      >
        —
      </span>
    ) : (
      <span className="gateway-ui-quiet">{text}</span>
    );
  }
  const age = readAgeText(window.readAt, now);
  return (
    <div className="gateway-ui-cell">
      <div className="gateway-ui-topline">
        <span className="gateway-ui-big">{percentText(window.share)}</span>
        <span className="gateway-ui-quiet">
          left{fiveHourCoverage(row, window)}
        </span>
      </div>
      <Meter label={`${row.name} 5-hour left`} share={window.share} />
      {age !== null && <div className="gateway-ui-quiet">{age}</div>}
    </div>
  );
};

const Health = ({
  row,
  onOpen,
}: {
  row: EnoughRow;
  onOpen: (lab: string) => void;
}) => {
  const chips = row.health.parts.map((part) => (
    <ToneChip key={part.text} tone={part.tone}>
      {part.text}
    </ToneChip>
  ));
  if (row.health.tone !== "warn") {
    return <>{chips}</>;
  }
  return (
    <button
      aria-label={`${row.health.text}: show ${row.name}'s accounts`}
      className="gateway-ui-chip-button"
      onClick={() => {
        onOpen(row.lab);
      }}
      type="button"
    >
      {chips}
    </button>
  );
};

const SUBTITLE =
  "Total use against total limits per lab, from the labs' own readings";

/** The section; `onOpenLab` brings that lab's accounts into view. */
export const EnoughAccounts = ({
  rows,
  when,
  onOpenLab,
  now,
}: {
  rows: readonly EnoughRow[];
  when: When;
  onOpenLab: (lab: string) => void;
  now: number;
}) => (
  <section
    aria-labelledby="gateway-enough-heading"
    className="gateway-ui-section"
  >
    <div className="gateway-ui-section-head">
      <h2 id="gateway-enough-heading">Do we have enough accounts?</h2>
      <span className="gateway-ui-quiet">{SUBTITLE}</span>
    </div>
    <Card className="gateway-ui-enough">
      <div
        aria-hidden="true"
        className="gateway-ui-enough-row gateway-ui-enough-head"
      >
        <span>Lab</span>
        <span>Accounts</span>
        <span>Weekly left</span>
        <span>5-hour left</span>
        <span>Verdict</span>
      </div>
      <ul>
        {rows.map((row) => (
          <li
            aria-labelledby={`gateway-enough-${row.lab}`}
            className="gateway-ui-enough-row"
            key={row.lab}
          >
            <div className="gateway-ui-lab">
              <LabTile lab={row.lab} name={row.name} />
              <div className="gateway-ui-cell">
                <span
                  className="gateway-ui-lab-name"
                  id={`gateway-enough-${row.lab}`}
                >
                  {row.name}
                </span>
                <span className="gateway-ui-quiet">
                  {[
                    plural(row.accounts, "account", "accounts"),
                    ...row.plans,
                  ].join(" · ")}
                </span>
              </div>
            </div>
            <div className="gateway-ui-enough-accounts">
              <Health onOpen={onOpenLab} row={row} />
            </div>
            <Weekly now={now} row={row} when={when} />
            <FiveHour now={now} row={row} />
            <div className="gateway-ui-verdict">
              <div className="gateway-ui-verdict-line">
                <ToneChip tone={row.verdict.tone}>{row.verdict.chip}</ToneChip>
                {row.verdict.title !== null && (
                  <span className="gateway-ui-verdict-title">
                    {row.verdict.title}
                  </span>
                )}
              </div>
              {row.verdict.text !== "" && (
                <p className="gateway-ui-quiet">{row.verdict.text}</p>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  </section>
);
