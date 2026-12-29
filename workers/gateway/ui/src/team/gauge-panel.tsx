import * as Schema from "effect/Schema";
import { missingMinutes, severalRequests } from "health-contract/forecast-view";
import { GaugeReason } from "health-contract/gauges";
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";

import { bringIntoView } from "../focus.ts";
import { providerName } from "../format.ts";
import { GaugeCard } from "../pool/gauge.tsx";
import type { Dial, GaugeDetail } from "../pool/gauge.tsx";
import { formatMoment } from "../pool/moments.ts";
import { plural } from "../pool/summary-format.ts";
import { Again } from "./again.tsx";
import {
  enrollmentMessage,
  gapEnds,
  keptApart,
  learningMessage,
  missed,
  severalEnds,
} from "./forecast-words.ts";
import { gaugeSnapshot, expires } from "./gauge-state.ts";
import { gauges, gaugeRetryText } from "./panels-state.ts";
import type { PageGauge as Row, PageGauges } from "./panels-state.ts";

const knownReason = Schema.is(GaugeReason);
type Estimate = Extract<Row, { sparePercent: number }>;
/** The status line of a dial without figures. */
const withheld = ({
  accounts,
  reason,
}: Extract<Row, { state: "unavailable" }>) => {
  if (reason === severalRequests) {
    return "Projection unavailable";
  }
  if (accounts?.disconnected === undefined) {
    return "Reading unavailable";
  }
  const { measured, disconnected, unknown, unsupported = 0 } = accounts;
  const all = measured + disconnected + unknown + unsupported;
  return `${disconnected} of ${plural(all, "account", "accounts")} disconnected`;
};

const missing = (row: Exclude<Row, Estimate>) => {
  switch (row.state) {
    case "waiting": {
      return "Waiting for a reading";
    }
    case "learning": {
      return "Learning · needs two complete weeks";
    }
    case "stale": {
      return "Reading expired";
    }
    case "unavailable": {
      const reason = knownReason(row.reason) ? row.reason : undefined;
      if (reason === severalRequests) {
        return `${reason}. ${severalEnds}`;
      }
      if (!row.accounts || row.observedAt === null) {
        return reason ?? "Projection unavailable";
      }
      const { measured, disconnected, unknown, unsupported = 0 } = row.accounts;
      if (disconnected !== undefined) {
        return "The dial needs every account. It is back once all of them are connected.";
      }
      const absent = unknown + unsupported;
      const counted =
        !measured && unsupported && !unknown
          ? "Not measured"
          : `Gauge withheld · ${absent} of ${plural(measured + absent, "account", "accounts")} not measured`;
      return reason === undefined ? counted : `${counted} · ${reason}`;
    }
    default: {
      return "Reading unavailable";
    }
  }
};

const notMeasured = ({ accounts }: Estimate) =>
  accounts &&
  `${accounts.unknown} of ${plural(accounts.measured + accounts.unknown, "account", "accounts")} not measured`;

const status = (row: Estimate) => {
  if (row.additionalAtZero > 0) {
    return "Not enough";
  }
  const absent = notMeasured(row);
  if (absent !== undefined) {
    return absent;
  }
  if (row.upperBound) {
    return row.window === "week" ? "Weekly spare quota" : "Spare quota";
  }
  if (row.relation === "at") {
    return "At reserve";
  }
  return row.relation === "above" ? "Enough" : "Using the reserve";
};

const limit = (row: Estimate) => {
  if (row.window === "fable") {
    return "Fable weekly limit";
  }
  if (row.window === "week") {
    return "Weekly allowance";
  }
  if (row.bindingAt === null) {
    return null;
  }
  const at = formatMoment(row.bindingAt);
  return row.window === "minute"
    ? `Peak minute · ${at}`
    : `Reset window · ${at}`;
};

const openForecast = (button: HTMLButtonElement) => {
  bringIntoView(
    button
      .closest(".gateway-ui-content")
      ?.querySelector<HTMLElement>("#forecast-heading") ?? null
  );
};

const reading = (row: Estimate): Dial => {
  const reserve = row.reservePercent;
  const counts =
    row.subscriptions === undefined ? {} : { accounts: row.subscriptions };
  if (row.upperBound && row.additionalAtZero > 0 && !row.largeRequests) {
    return {
      ...counts,
      percent: 0,
      reserve,
      additionalAtZero: row.additionalAtZero,
      atLeast: true,
      tone: "short",
    };
  }
  const bound = {
    ...(row.upperBound && { atMost: true }),
    ...(row.largeRequests && { about: true }),
  };
  if (row.speed !== undefined) {
    const percent = Math.max(0, 100 - (100 - row.sparePercent) * row.speed);
    const covered = percent <= reserve ? "warn" : "good";
    return {
      ...counts,
      ...bound,
      percent,
      reserve,
      tone: percent === 0 ? "short" : covered,
    };
  }
  const covered = row.relation === "above" ? "good" : "warn";
  return {
    ...counts,
    ...bound,
    percent: row.sparePercent,
    reserve,
    ...(!row.largeRequests && { additionalAtZero: row.additionalAtZero }),
    tone: row.additionalAtZero > 0 ? "short" : covered,
  };
};

const reserveNeed = (row: Estimate) => {
  if (row.largeRequests) {
    return row.additional === 0
      ? "Nothing known to be missing"
      : "More accounts. How many depends on the order of large requests.";
  }
  if (row.additional === 0) {
    return row.upperBound ? "Unknown" : "No extra accounts";
  }
  const count = plural(row.additional, "more account", "more accounts");
  return row.upperBound ? `At least ${count}` : count;
};

const emptyDetail = (row: Estimate): GaugeDetail => {
  if (row.sparePercent > 0) {
    return {
      label: "Missing accounts",
      value: "No ticks here. A burst alone is no reason to buy more accounts.",
    };
  }
  return {
    label: "Ordinary projection without reserve",
    value:
      row.additionalAtZero === 0
        ? "No extra accounts"
        : plural(row.additionalAtZero, "more account", "more accounts"),
  };
};

const speedDetail = (unavailable: boolean | undefined) =>
  unavailable === true
    ? { label: "Pace", value: "Live speed unavailable" }
    : {
        label: "Live speed",
        value: "Hidden for fewer than three enrolled people",
      };

const describePace = (row: Estimate, dial: Dial, details: GaugeDetail[]) => {
  const absent = notMeasured(row);
  if (absent !== undefined) {
    details.unshift({
      label: "Missing",
      value: `${absent}. It counts as unused, so spare quota may be lower and more accounts may be needed.`,
    });
  } else if (row.upperBound) {
    details.unshift({
      label: row.window === "week" ? "Weekly limit" : "Upper limit",
      value: `${row.gap ? missingMinutes : missed}, so spare quota may be lower. Growth is excluded. The dial may jump when those weeks drop out and growth returns.${row.gap ? ` ${gapEnds}` : ""}`,
    });
  }
  if (row.largeRequests) {
    const careful = row.upperBound ? "" : " It errs on the careful side.";
    details.unshift({
      label: "Large requests",
      value: `Whether they fit beside each other within five hours changes with their order, so the dial can be a little off.${careful}`,
    });
  }
  if (row.speed !== undefined) {
    const qualifier = row.upperBound ? "At most " : "";
    details.unshift(
      { label: "Projected spare", value: `${qualifier}${row.sparePercent}%` },
      {
        label: "If this keeps up",
        value: `${qualifier}${dial.percent}% spare`,
      },
      {
        label: "Pace",
        value:
          "Last five minutes compared with the same time in previous weeks",
      }
    );
  }
  if (!row.upperBound && row.speed !== undefined && dial.percent === 0) {
    details.push(emptyDetail(row));
  }
};

export const ProviderGauge = ({
  row,
  now,
  projectedAt,
  speedUnavailable,
}: {
  row: Row;
  now: number;
  projectedAt?: number | undefined;
  speedUnavailable?: boolean | undefined;
}) => {
  const name =
    row.provider === "google-ultra"
      ? "Google Ultra"
      : providerName(row.provider);
  const shared = { name, onOpen: openForecast, link: "View forecast" };
  const end = expires(row);
  if (end !== null && now >= end) {
    return <GaugeCard {...shared} status="Reading expired" />;
  }
  if (row.observedAt !== null && row.observedAt > now) {
    return <GaugeCard {...shared} status="Reading unavailable" />;
  }
  if (!("sparePercent" in row)) {
    const label = missing(row);
    if (row.state === "unavailable") {
      return (
        <GaugeCard
          {...shared}
          status={withheld(row)}
          details={[{ label: "Reason", value: label }]}
        />
      );
    }
    if (row.state === "learning") {
      return (
        <GaugeCard
          {...shared}
          status="Learning"
          details={[{ label: "History", value: label }]}
        />
      );
    }
    return <GaugeCard {...shared} status={label} />;
  }
  if ((row.weeks === 4) !== (row.state === "ready")) {
    return <GaugeCard {...shared} status="Reading unavailable" />;
  }
  const dial = reading(row);
  const binding = limit(row);
  const details: GaugeDetail[] = [
    {
      label: "To refill the reserve",
      value: reserveNeed(row),
    },
    { label: "Reserve", value: `${row.reservePercent}%`, change: "watch" },
  ];
  describePace(row, dial, details);
  if (row.apart !== undefined) {
    details.unshift({ label: "Kept apart", value: keptApart(row.apart) });
  }
  if (projectedAt !== undefined) {
    const minutes = Math.max(0, Math.floor((now - projectedAt) / 60_000));
    details.push({
      label: "Replay age",
      value: minutes === 0 ? "Under a minute" : `${minutes} min`,
    });
  }
  if (binding !== null) {
    details.push({ label: "Limit", value: binding });
  }
  const time = formatMoment(row.observedAt, undefined, { timeStyle: "short" });
  details.push(
    {
      label: "Read",
      value: `${time} · ${row.weeks} weeks of ${row.state === "limited" ? "limited " : ""}history`,
    },
    speedDetail(speedUnavailable)
  );
  const said = status(row);
  const others = row.apart === undefined ? "" : ` · ${row.apart} kept apart`;
  const line =
    row.speed === undefined
      ? `${said}${others}`
      : `${row.speed}×${row.speed === 10 ? " or more" : ""} faster than usual`;
  return (
    <GaugeCard
      {...shared}
      status={line}
      // A missing account is neither good nor bad news, whatever the dial shows.
      statusTone={
        row.speed === undefined && said === notMeasured(row)
          ? "neutral"
          : undefined
      }
      dial={dial}
      details={details}
    />
  );
};

// Without a date the pool is simply new: say what its first dial waits for.
const learningNote = ({ learningSince, providers }: PageGauges) => {
  if (learningSince !== undefined) {
    return learningMessage(learningSince);
  }
  return providers.some((row) => row.state === "learning")
    ? "A dial needs two complete weeks."
    : null;
};

export const GaugePanel = () => {
  const { panel, now } = useAtomValue(gaugeSnapshot);
  const retry = useAtomSet(gauges.retry);
  const rows = panel.kind === "shown" ? panel.value.providers : [];
  if (panel.kind === "unavailable") {
    return null;
  }
  const learning = panel.kind === "shown" ? learningNote(panel.value) : null;
  return (
    <section
      aria-label="Projected spare quota"
      data-gateway-team="gauges"
      className="gateway-ui-section"
    >
      <div className="gateway-ui-section-head">
        <h2>Projected spare quota</h2>
        {panel.kind === "failed" && (
          <Again
            onClick={() => {
              retry(undefined);
            }}
          />
        )}
        {learning !== null && (
          <span className="pool-caption-pretty">{learning}</span>
        )}
      </div>
      {panel.kind === "reading" && <output>Replaying recent usage…</output>}
      {panel.kind === "failed" && <p role="alert">{gaugeRetryText(panel)}</p>}
      {panel.kind === "shown" &&
        (rows.length === 0 ? (
          <p>
            {panel.value.enrollment
              ? enrollmentMessage[panel.value.enrollment]
              : "No provider readings yet."}
          </p>
        ) : (
          <ul className="pool-gauge-list">
            {rows.map((row) => (
              <ProviderGauge
                row={row}
                now={now}
                key={row.provider}
                projectedAt={panel.value.projectedAt}
                speedUnavailable={panel.value.speedUnavailable}
              />
            ))}
          </ul>
        ))}
    </section>
  );
};
