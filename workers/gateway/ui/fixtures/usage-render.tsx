import { renderToStaticMarkup } from "react-dom/server";

import { summarize } from "../src/pool/summary-data.ts";
import { summaryRange } from "../src/pool/summary-range.ts";
import { SummaryOverview } from "../src/pool/summary-view.tsx";
import type { Panel } from "../src/team/fresh-read.ts";
import type { UsageDays, UsageReport } from "../src/team/panels-state.ts";
import { UsageSummary } from "../src/team/usage-panel.tsx";
import { fixtureNow } from "./usage-rows.ts";
import { forecastFixture, overviewFixture, statusFixture } from "./usage.ts";

const noop = () => {
  // Static renders do not dispatch control events.
};

export const personalMarkup = (
  state: "loading" | "failed" | "recorded" | "empty",
  unattributedChatGPTSince?: string
) => {
  const range = { kind: "days", days: 7 } as const;
  const bounds = summaryRange(range, fixtureNow);
  const summary =
    state === "recorded" || state === "empty"
      ? summarize(
          bounds,
          {
            ok: true,
            value: {
              ...statusFixture(state),
              ...(unattributedChatGPTSince !== undefined && {
                unattributedChatGPTSince,
              }),
            },
          },
          { ok: true, value: overviewFixture(bounds, state) },
          { ok: true, value: forecastFixture(bounds, state) },
          null
        )
      : undefined;
  return renderToStaticMarkup(
    <SummaryOverview
      accountsCurrent
      state={summary}
      controls={{
        range,
        by: "provider",
        metric: "tokens",
        onRange: noop,
        onBy: noop,
        onMetric: noop,
      }}
      shownBy="provider"
      updating={false}
      view={undefined}
      providers={[]}
      now={fixtureNow}
      onRetry={noop}
      onHistory={noop}
      onOpenLab={noop}
      noHistory={state === "empty"}
      onOpenAdd={noop}
      readError={state === "failed" ? "Could not read history." : null}
      showIncidents={false}
    />
  );
};

export const teamMarkup = (panel: Panel<UsageReport>, days: UsageDays) =>
  renderToStaticMarkup(
    <UsageSummary panel={panel} days={days} onDays={noop} onRetry={noop} />
  );
