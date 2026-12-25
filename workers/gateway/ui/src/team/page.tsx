// Everything an administrator reads of a managed pool, in the order it is drawn.
import { WeeksPanel } from "./claude-weeks.tsx";
import { ForecastPanel } from "./forecast-panel.tsx";
import { GaugePanel } from "./gauge-panel.tsx";
import { HealthPanel } from "./health-panel.tsx";
import { TeamLimits } from "./live-limits.tsx";
import { teamPanelsFor } from "./mount.ts";
import type { Mounted } from "./mount.ts";
import { PlanningPanel } from "./planning-status.tsx";
import { PoolStatus } from "./pool-status.tsx";
import { ToolsPanel } from "./tools-panel.tsx";
import { UsagePanel } from "./usage-panel.tsx";

const panels = {
  pool: PoolStatus,
  limits: TeamLimits,
  gauges: GaugePanel,
  health: HealthPanel,
  weeks: WeeksPanel,
  usage: UsagePanel,
  tools: ToolsPanel,
  forecast: ForecastPanel,
  planning: PlanningPanel,
};

export const TeamPanels = ({ page }: { readonly page: Mounted }) => (
  <div className="gateway-ui-team">
    {teamPanelsFor(page).map((name) => {
      const Panel = panels[name];
      return <Panel key={name} />;
    })}
  </div>
);
