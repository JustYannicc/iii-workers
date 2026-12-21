import {
  EmptyState,
  PageHeader,
  PageMain,
  PageShell,
} from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import { Blocks } from "console-blocks/react";
import { PageScroll } from "iii-effect-ui/react";
import { Inbox } from "lucide-react";

import { History } from "./history.tsx";

export const Page = ({ onRequestClose }: PageRenderProps) => (
  <PageShell>
    <PageHeader
      title="Captures"
      description="Recent originals saved on this engine"
      icon={<Inbox size={16} />}
      onClose={onRequestClose}
    />
    <PageMain>
      <PageScroll label="Captures">
        <Blocks>
          <div className="capture-history-content">
            <History
              empty={
                <EmptyState
                  description="Captures you save from any device will appear here."
                  title="No captures yet"
                />
              }
            />
          </div>
        </Blocks>
      </PageScroll>
    </PageMain>
  </PageShell>
);
