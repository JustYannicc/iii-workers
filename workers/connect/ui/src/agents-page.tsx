import type { PageRenderProps } from "@iii-dev/console-ui";
import { Blocks } from "console-blocks/react";
import { PageScroll, useAtomValue } from "iii-effect-ui/react";
import { Bot } from "lucide-react";

import type { ConsoleUi } from "./connect-page.tsx";
import { McpClientsView } from "./mcp-clients-view.tsx";
import { useRowDialogs } from "./row-dialogs.ts";
import { announcement } from "./state.ts";

export const AgentsPage = ({
  onRequestClose,
  ui,
}: PageRenderProps & { ui: ConsoleUi }) => {
  const { LiveRegion, PageHeader, PageMain, PageShell } = ui;
  const { confirm } = useRowDialogs();
  const said = useAtomValue(announcement);
  return (
    <PageShell>
      <PageHeader
        icon={<Bot size={16} />}
        {...(onRequestClose === undefined ? {} : { onClose: onRequestClose })}
        title="Coding agents"
      />
      <PageMain>
        <PageScroll label="Coding agents">
          <Blocks>
            <div className="@container mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-4 p-4">
              <McpClientsView confirm={confirm} />
            </div>
          </Blocks>
        </PageScroll>
      </PageMain>
      <LiveRegion announcement={said} />
    </PageShell>
  );
};
