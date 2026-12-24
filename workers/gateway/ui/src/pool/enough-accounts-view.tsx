import { uiClasses } from "@iii-dev/console-ui";
import type { ReactNode } from "react";

import { leftText, wholeLeft } from "../format.ts";
import { ageText, restingText } from "../reading-age.ts";
import { untilText } from "../when.ts";
import { Button } from "./controls.tsx";
import {
  missingFiveHourText,
  missingWeeklyText,
  uncountedText,
  weeklyText,
} from "./enough-accounts.ts";
import type { EnoughRow } from "./enough-accounts.ts";
import type { LabVerdict } from "./enough-verdict.ts";
import { labIdentity } from "./lab-name.ts";
import { LabMark } from "./lab.tsx";
import type { PoolView } from "./pool-types.ts";
import { plural } from "./summary-format.ts";

const toneClass: Record<LabVerdict["tone"], string> = {
  ok: "pool-chip-ok",
  warn: "pool-chip-warn",
  muted: "pool-chip-muted",
};

const Chip = function Chip({
  tone,
  children,
}: {
  tone: LabVerdict["tone"];
  children: ReactNode;
}) {
  return (
    <span className={`pool-capacity-chip ${toneClass[tone]}`}>
      <span aria-hidden="true" className="pool-chip-dot" />
      {children}
    </span>
  );
};

// The approved mock's meter colours: a lot left, some left, little left.
const meterColor = (share: number) => {
  if (share >= 0.7) {
    return "pool-meter-good";
  }
  return share >= 0.3 ? "pool-meter-low" : "pool-meter-empty";
};

const Meter = function Meter({
  share,
  label,
}: {
  share: number;
  label: string;
}) {
  return (
    <div className="pool-capacity-meter gateway-meter">
      <meter
        aria-label={label}
        aria-valuetext={leftText(share * 100)}
        min={0}
        max={100}
        value={wholeLeft(share * 100)}
      />
      <div
        aria-hidden="true"
        className={`pool-meter-fill ${meterColor(share)}`}
        style={{ width: `${share * 100}%` }}
      />
    </div>
  );
};

const Weekly = function Weekly({
  row,
  name,
  now,
}: {
  row: EnoughRow;
  name: string;
  now: number;
}) {
  const { weekly } = row;
  const why = uncountedText(row);
  if (weekly === null) {
    return <span className="pool-caption">{missingWeeklyText(row)}</span>;
  }
  const notes = [
    weekly.resetAt !== null &&
      `${weekly.resets > 1 ? "first reset" : "resets"} in ${untilText(weekly.resetAt, now)}`,
    why,
    ageText(weekly.readings, now),
    restingText(weekly.readings, now),
  ].filter((note): note is string => typeof note === "string");
  const text = weeklyText(weekly, row.notServing);
  return (
    <div className="pool-min-width">
      <div className="pool-weekly-figures">
        <span className="pool-weekly-amount">{text.amount}</span>
        <span className="pool-caption">{text.label}</span>
        <span className="pool-weekly-percent">
          {leftText(weekly.share * 100)}
        </span>
      </div>
      <Meter share={weekly.share} label={`${name} weekly left`} />
      <div className="pool-caption">{notes.join(" · ")}</div>
    </div>
  );
};

const FiveHour = function FiveHour({
  row,
  name,
  now,
}: {
  row: EnoughRow;
  name: string;
  now: number;
}) {
  if (row.fiveHour === null) {
    return <span className="pool-caption">{missingFiveHourText(row)}</span>;
  }
  const age = ageText(row.fiveHour.readings, now);
  return (
    <div className="pool-min-width">
      <div className="pool-short-figures">
        <span className="pool-short-amount">
          {leftText(row.fiveHour.share * 100)}
        </span>
        <span className="pool-caption">
          left
          {row.fiveHour.of < row.serving
            ? ` · ${row.fiveHour.of} of ${row.serving} accounts`
            : ""}
        </span>
      </div>
      <Meter share={row.fiveHour.share} label={`${name} 5-hour left`} />
      {age !== null && <div className="pool-caption">{age}</div>}
    </div>
  );
};

const Accounts = function Accounts({
  row,
  onOpen,
}: {
  row: EnoughRow;
  onOpen: () => void;
}) {
  const { health } = row;
  return (
    <div className="pool-health-list">
      {health?.parts.map((part) =>
        part.tone === "warn" ? (
          <button
            type="button"
            key={part.text}
            onClick={onOpen}
            aria-label={`${part.text}: open in Accounts`}
            className="pool-health-link"
          >
            <Chip tone="warn">
              <span className="pool-underlined">{part.text}</span>
            </Chip>
          </button>
        ) : (
          <Chip key={part.text} tone={part.tone}>
            {part.text}
          </Chip>
        )
      )}
    </div>
  );
};

export const Verdict = function Verdict({
  verdict,
}: {
  verdict: LabVerdict | null;
}) {
  if (verdict === null) {
    return (
      <div
        aria-hidden="true"
        className={`pool-verdict-loading ${uiClasses.pulse}`}
      />
    );
  }
  return (
    <div className="pool-verdict-content">
      <div className="pool-verdict-head">
        <Chip tone={verdict.tone}>{verdict.chip}</Chip>
        {verdict.title !== null && (
          <span className="pool-strong-label">{verdict.title}</span>
        )}
      </div>
      {verdict.text !== "" && (
        <p className="pool-caption-pretty">{verdict.text}</p>
      )}
    </div>
  );
};

const columns = "pool-capacity-columns";

/** "Do we have enough accounts?": one row per lab, in accounts' worth, from the host's account state. */
export const EnoughAccounts = function EnoughAccounts({
  onOpenLab,
  rows,
  onOpenAdd,
  view,
  now,
  hasHistory = true,
}: {
  /** A history source is set up, so refusals in it count too. */
  hasHistory?: boolean;
  onOpenLab: (lab: string) => void;
  rows: readonly EnoughRow[] | undefined;
  onOpenAdd: () => void;
  view: PoolView | undefined;
  now: number;
}) {
  // A pool without accounts shows its own first-account prompt instead.

  return (
    <section aria-labelledby="enough-heading" className="pool-capacity">
      <div className="pool-section-heading">
        <h2 id="enough-heading" className="pool-capacity-title">
          Do we have enough accounts?
        </h2>
        <span className="pool-caption-pretty">
          Total use against total limits per lab, from the labs&apos; readings
          {hasHistory && " and the refusals in your history"}
        </span>
      </div>
      {rows?.length === 0 && (
        <div className="pool-bordered pool-capacity-row">
          <p className="pool-strong-label">Pick your first account</p>
          <Button
            className="pool-incident-link"
            size="xs"
            variant="link"
            onClick={onOpenAdd}
          >
            Add an account
          </Button>
        </div>
      )}
      {rows === undefined && (
        <div
          aria-hidden="true"
          className={`pool-capacity-loading ${uiClasses.pulse}`}
        />
      )}
      {rows !== undefined && rows.length > 0 && (
        <div className="pool-bordered">
          <div
            aria-hidden="true"
            className={`${columns} pool-capacity-table-head`}
          >
            <span>Lab</span>
            <span>Accounts</span>
            <span>Weekly left</span>
            <span>5-hour left</span>
            <span>Verdict</span>
          </div>
          <ul>
            {rows.map((row, index) => {
              const identity = labIdentity(view?.providers, row.lab);
              const name = identity?.name ?? row.lab;
              return (
                <li
                  key={row.lab}
                  aria-labelledby={`enough-lab-${row.lab}`}
                  className={`${columns} pool-capacity-row ${index === 0 ? "" : "pool-rule-above"}`}
                >
                  <div className="pool-capacity-lab">
                    <LabMark
                      provider={row.lab}
                      identity={identity}
                      size="large"
                    />
                    <div className="pool-lab-name-stack">
                      <span
                        id={`enough-lab-${row.lab}`}
                        className="pool-lab-title"
                      >
                        {identity?.name ?? "…"}
                      </span>
                      <span className="pool-lab-detail">
                        {[
                          plural(row.accounts, "account", "accounts"),
                          ...row.plans,
                        ].join(" · ")}
                      </span>
                    </div>
                  </div>
                  <div className="pool-phone-full">
                    <Accounts
                      row={row}
                      onOpen={() => {
                        onOpenLab(row.lab);
                      }}
                    />
                  </div>
                  <Weekly row={row} name={name} now={now} />
                  <FiveHour row={row} name={name} now={now} />
                  <div className="pool-phone-full">
                    <Verdict verdict={row.verdict} />
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
};
