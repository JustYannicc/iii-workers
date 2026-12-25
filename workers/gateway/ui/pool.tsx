// The Models page of a managed pool whose console is on the restricted port, built by build.mjs
// into dist/pool.js. The gateway offers it there in place of page.js. That console lives in a
// namespace of its own and may read the team panels only, so this page names the pool's namespace
// in every call, has no settings, and holds nothing of the personal page.
import { PageHeader, PageMain, PageShell } from "@iii-dev/console-ui";
import type { ExtensionIii, Host, PageRenderProps } from "@iii-dev/console-ui";
import { ConsolePage } from "iii-effect-ui/react";
import { Boxes } from "lucide-react";

import { POOL_NAMESPACE } from "../src/managed/namespaces.ts";
import { TeamPanels } from "./src/team/page.tsx";

const inPool = (iii: ExtensionIii): ExtensionIii => {
  const call: ExtensionIii["call"] = async (functionId, payload, options) =>
    await iii.call(functionId, payload, {
      ...options,
      namespace: POOL_NAMESPACE,
    });
  return { ...iii, call };
};

const PoolPage = ({ onRequestClose }: PageRenderProps) => (
  <PageShell className="gateway-ui-shell">
    <PageHeader icon={<Boxes />} onClose={onRequestClose} title="Models" />
    <PageMain className="gateway-ui-main">
      <div className="gateway-ui-content">
        <TeamPanels page="team" />
      </div>
    </PageMain>
  </PageShell>
);

export default function setup(host: Host) {
  const pool = { iii: inPool(host.iii) };
  host.pages.register({
    id: "gateway-models",
    render: (props) => (
      <ConsolePage host={pool} remember={false}>
        <PoolPage {...props} />
      </ConsolePage>
    ),
    title: "Models",
  });
}
