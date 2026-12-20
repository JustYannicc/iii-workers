import {
  LiveRegion,
  PageHeader,
  PageMain,
  PageShell,
  useConfirm,
} from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import { Blocks } from "console-blocks/react";
import { PageScroll, useAtomValue } from "iii-effect-ui/react";
import { Bot } from "lucide-react";

import { McpClientsView } from "./mcp-clients-view.tsx";
import { announcement } from "./state.ts";

export const AgentsPage = ({ onRequestClose }: PageRenderProps) => {
  const { confirm, dialog } = useConfirm();
  const said = useAtomValue(announcement);
  return (
    <PageShell>
      <PageHeader
        icon={<Bot size={16} />}
        onClose={onRequestClose}
        title="Coding agents"
      />
      <PageMain>
        <PageScroll label="Coding agents">
          <Blocks>
            <div className="@container mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-4 p-4">
              {dialog}
              <McpClientsView confirm={confirm} />
            </div>
          </Blocks>
        </PageScroll>
      </PageMain>
      <LiveRegion announcement={said} />
    </PageShell>
  );
};
