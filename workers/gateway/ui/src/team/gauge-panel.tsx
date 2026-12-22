import * as Schema from "effect/Schema";
import { GaugeReason } from "health-contract/gauges";
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";

import { bringIntoView } from "../focus.ts";
import { providerName } from "../format.ts";
import { GaugeCard } from "../pool/gauge.tsx";
import { formatMoment } from "../pool/moments.ts";
import { plural } from "../pool/summary-format.ts";
import { enrollmentMessage, learningMessage } from "./forecast-words.ts";
import { gaugeSnapshot, expires } from "./gauge-state.ts";
import { gauges, gaugeRetryText } from "./panels-state.ts";
import type { PageGauge as Row } from "./panels-state.ts";

const knownReason = Schema.is(GaugeReason);
type Estimate = Extract<Row, { sparePercent: number }>;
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
      if (!row.accounts || row.observedAt === null) {
        return reason ?? "Projection unavailable";
      }
      const { measured, unknown, unsupported = 0 } = row.accounts;
      const absent = unknown + unsupported;
      const withheld =
        !measured && unsupported && !unknown
          ? "Not measured"
          : `Gauge withheld · ${absent} of ${plural(measured + absent, "account", "accounts")} not measured`;
      return reason === undefined ? withheld : `${withheld} · ${reason}`;
    }
    default: {
      return "Reading unavailable";
    }
  }
};

const relation = (row: Estimate) => {
  if (row.additionalAtZero > 0) {
    return "Short of capacity even without a reserve";
  }
  if (row.relation === "at") {
    return "At the reserve";
  }
  const distance =
    row.distancePoints === 0
      ? "Less than one point"
      : plural(row.distancePoints, "point", "points");
  return `${distance} ${row.relation} the reserve`;
};

const status = (row: Estimate) => {
  if (row.additionalAtZero > 0) {
    return "Not enough";
  }
  if (row.relation === "at") {
    return "At reserve";
  }
  return row.relation === "above" ? "Enough" : "Using the reserve";
};

const limit = (row: Estimate) => {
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

export const ProviderGauge = ({ row, now }: { row: Row; now: number }) => {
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
          status="Reading unavailable"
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
  const covered = row.relation === "above" ? "good" : "warn";
  const tone = row.additionalAtZero > 0 ? "short" : covered;
  const binding = limit(row);
  const details = [
    {
      label: "Projected spare",
      value: `${row.sparePercent}% · ${relation(row)}`,
    },
    {
      label: `With ${row.reservePercent}% reserve`,
      value:
        row.additional === 0
          ? "No extra accounts"
          : `${plural(row.additional, "more account", "more accounts")} needed`,
    },
    {
      label: "Without reserve",
      value:
        row.additionalAtZero > 0
          ? `${plural(row.additionalAtZero, "more account", "more accounts")} without reserve`
          : "No extra accounts",
    },
    {
      label: "History",
      value: `${row.state === "limited" ? "Limited history · " : ""}${row.weeks} weeks`,
    },
  ];
  if (binding !== null) {
    details.push({ label: "Limit", value: binding });
  }
  details.push(
    { label: "Read", value: formatMoment(row.observedAt) },
    {
      label: "Scale",
      value:
        "Past demand for current members. Each red tick adds one account, up to four. The mark shows the reserve.",
    }
  );
  return (
    <GaugeCard
      {...shared}
      status={status(row)}
      dial={{
        percent: row.sparePercent,
        reserve: row.reservePercent,
        additionalAtZero: row.additionalAtZero,
        tone,
      }}
      details={details}
    />
  );
};

export const GaugePanel = () => {
  const { panel, now } = useAtomValue(gaugeSnapshot);
  const retry = useAtomSet(gauges.retry);
  const rows = panel.kind === "shown" ? panel.value.providers : [];
  if (panel.kind === "unavailable") {
    return null;
  }
  return (
    <section
      aria-label="Projected spare quota"
      data-gateway-team="gauges"
      className="gateway-ui-section"
    >
      <div className="gateway-ui-section-head">
        <h2>Projected spare quota</h2>
        <button
          className="gateway-ui-link"
          type="button"
          disabled={panel.kind === "reading"}
          onClick={() => {
            retry(undefined);
          }}
        >
          {panel.kind === "failed" ? "Try again" : "Refresh"}
        </button>
      </div>
      {panel.kind === "reading" && <output>Replaying recent usage…</output>}
      {panel.kind === "failed" && <p role="alert">{gaugeRetryText(panel)}</p>}
      {panel.kind === "shown" && panel.value.learningSince !== undefined && (
        <p>{learningMessage(panel.value.learningSince)}</p>
      )}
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
              <ProviderGauge row={row} now={now} key={row.provider} />
            ))}
          </ul>
        ))}
    </section>
  );
};
