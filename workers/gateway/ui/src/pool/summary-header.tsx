import { SegmentedControl } from "@iii-dev/console-ui";

import { Button } from "./controls.tsx";
import type { PoolUsageSummaryResult, SummaryControls } from "./pool-types.ts";
import {
  formatCount,
  formatDay,
  formatMonth,
  plural,
} from "./summary-format.ts";
import { incident } from "./summary-insights.ts";
import {
  maxRangeDays,
  rangeKey,
  summaryRange,
  untilWhen,
} from "./summary-range.ts";
import type {
  sinceOption,
  RangeChoice,
  SummaryBounds,
} from "./summary-range.ts";

export const Choice = function Choice<T extends string | number>({
  label,
  value,
  options,
  onChange,
  fill = false,
}: {
  label: string;
  value: T;
  /** `phone` is a shorter label for a phone-width row ("Since Sep"); it names the tab there too. */
  options: readonly { id: T; label: string; phone?: string }[];
  onChange: (value: T) => void;
  /** On a phone, a row of its own: label column, then the list across the rest, as in the mock. */
  fill?: boolean;
}) {
  return (
    <div className={`pool-choice ${fill ? "pool-choice-phone" : ""}`}>
      <span className="pool-caption">{label}</span>
      <div className="pool-choice-scroll">
        <SegmentedControl
          aria-label={label}
          className="pool-choice-tabs"
          itemClassName="pool-choice-option"
          value={String(value)}
          onChange={(next) => {
            const option = options.find((entry) => String(entry.id) === next);
            if (option !== undefined) {
              onChange(option.id);
            }
          }}
          options={options.map((option) => ({
            value: String(option.id),
            icon: false,
            label:
              fill &&
              option.phone !== undefined &&
              option.phone !== option.label ? (
                <>
                  <span className="pool-desktop-only">{option.label}</span>
                  <span className="pool-phone-only">{option.phone}</span>
                </>
              ) : (
                option.label
              ),
          }))}
        />
      </div>
    </div>
  );
};

/** The since-start label names the first retained month, or says the window is capped. */
const sinceLabel = function sinceLabel(
  bounds: SummaryBounds,
  first: string,
  month: "long" | "short" = "long"
) {
  return bounds.bounded
    ? `Last ${maxRangeDays} days`
    : `Since ${formatMonth(first, month, bounds.timeZone)}`;
};

export const UsageTitle = ({
  readAgo,
  updating,
}: {
  readAgo?: string | undefined;
  updating: boolean;
}) => {
  const words = [
    readAgo === undefined ? null : `Read ${readAgo}`,
    updating ? "Updating…" : null,
  ].filter((word) => word !== null);
  return (
    <div className="pool-summary-title-line">
      <h1 className="pool-summary-title">How much are we using?</h1>
      {words.length > 0 && (
        <output className="pool-caption">{words.join(" · ")}</output>
      )}
    </div>
  );
};

/** No history source is set up, so there is nothing to choose a range of. */
export const HistorySetup = ({
  readAgo,
  updating,
}: {
  /** Set while an earlier visit's answer is shown: only then does the title say anything. */
  readAgo: string | undefined;
  updating: boolean;
}) => (
  <section className="pool-summary-header">
    <UsageTitle
      readAgo={readAgo}
      updating={updating && readAgo !== undefined}
    />
    <p className="pool-caption-pretty">
      No usage history is set up.{" "}
      <a
        className="gateway-ui-link"
        href="https://github.com/JustYannicc/iii-workers/blob/main/workers/gateway/README.md#usage-history"
        rel="noopener noreferrer"
        target="_blank"
      >
        Connect CPA Manager Plus
      </a>{" "}
      to see requests, tokens and cost here.
    </p>
  </section>
);

/** Until when a history was fetched that nothing newer is fetched for. */
export interface HistoryEnd {
  readonly at: string;
  readonly unfinished: boolean;
}

export const Header = function Header({
  controls,
  updating,
  readAgo,
  since,
  bounds,
  ended,
  now,
}: {
  controls: SummaryControls;
  updating: boolean;
  readAgo?: string | undefined;
  since: ReturnType<typeof sinceOption>;
  /** The page's clock tick, so labels stay stable between renders. */
  now: number;
  bounds: SummaryBounds | undefined;
  ended?: HistoryEnd | undefined;
}) {
  const fixed = ([7, 30, 90] as const).map<RangeChoice>((days) => ({
    kind: "days",
    days,
  }));
  // A selected since-start window stays offered while a newer answer is on its way.
  const sinceChoice =
    since?.choice ??
    (controls.range.kind === "since" ? controls.range : undefined);
  const ranges = sinceChoice ? [...fixed, sinceChoice] : fixed;
  const label = (choice: RangeChoice, month: "long" | "short" = "long") =>
    choice.kind === "days"
      ? `${choice.days} days`
      : sinceLabel(
          summaryRange(choice, untilWhen(now, ended?.at), bounds?.timeZone),
          choice.first,
          month
        );
  const { onMetric: handleMetric, onBy: handleBy } = controls;
  return (
    <section className="pool-summary-header">
      {/* A grid item sizes to its content by default; min-w-0 keeps the switches within a phone. */}
      <div className="pool-summary-header-line">
        <UsageTitle readAgo={readAgo} updating={updating} />
        <div className="pool-summary-choices">
          <Choice
            fill
            label="Range"
            value={rangeKey(controls.range)}
            onChange={(key) => {
              const next = ranges.find((choice) => rangeKey(choice) === key);
              if (next) {
                controls.onRange(next);
              }
            }}
            options={ranges.map((choice) => ({
              id: rangeKey(choice),
              label: label(choice),
              phone: label(choice, "short"),
            }))}
          />
          <Choice
            fill
            label="Show"
            value={controls.metric}
            onChange={handleMetric}
            options={[
              { id: "cost", label: "Est. cost" },
              { id: "tokens", label: "Tokens" },
              { id: "requests", label: "Requests" },
            ]}
          />
          <Choice
            fill
            label="By"
            value={controls.by}
            onChange={handleBy}
            options={[
              { id: "provider", label: "Lab" },
              { id: "model", label: "Model" },
            ]}
          />
        </div>
      </div>
      {ended !== undefined && (
        <p className="pool-caption-pretty">
          {`Usage up to ${formatDay(ended.at, bounds?.timeZone)}, when it was last fetched. ${
            ended.unfinished
              ? "That fetch has not finished, so older requests are still missing."
              : "Newer requests are not in these figures."
          }`}
        </p>
      )}
      {controls.range.kind === "since" && bounds && (
        <p className="pool-caption-pretty">
          {bounds.bounded
            ? `From ${formatDay(bounds.from, bounds.timeZone)}, the oldest day a ${maxRangeDays}-day range reaches. Retained requests start earlier, on ${formatDay(controls.range.first, bounds.timeZone)}.`
            : `From ${formatDay(bounds.from, bounds.timeZone)}, the day of the first retained request.`}
        </p>
      )}
    </section>
  );
};

/** Only failures happening now earn an alert; a quiet hour says nothing at all. */
export const Incident = function Incident({
  summary,
  clock,
  onHistory,
  open,
}: {
  summary: PoolUsageSummaryResult;
  /** The page's clock tick; an incident read older than a few minutes is not "right now". */
  clock: number;
  onHistory: () => void;
  open: boolean;
}) {
  const now = incident(summary.incidents, clock);
  if (now.state !== "failing") {
    return null;
  }
  return (
    <div role="alert" className="pool-incident">
      <span aria-hidden="true" className="pool-incident-icon">
        ⚠
      </span>
      <div className="pool-incident-body">
        <span className="pool-strong">Requests are failing right now</span>
        <span className="pool-caption-pretty">
          {formatCount(now.failed)} of{" "}
          {plural(now.requests, "request", "requests")} in the last hour failed
          {now.partial ? "; part of the hour couldn't be read" : ""}.{" "}
          <Button
            size="xs"
            variant="link"
            className="pool-incident-link"
            onClick={onHistory}
            aria-expanded={open}
            aria-controls="gateway-incident-history"
          >
            See them in History
          </Button>
        </span>
        {open && (
          <div id="gateway-incident-history">
            <p className="pool-medium">History</p>
            <ul className="pool-caption">
              {now.failures.map((failure) => (
                <li key={failure.status ?? "unknown"}>
                  {failure.status === null
                    ? "No status recorded"
                    : `HTTP ${failure.status}`}{" "}
                  · {plural(failure.count, "failure", "failures")}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
};
