// The page: every app, and one app's view.
import { PageHeader, PageMain, PageShell } from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import { Blocks } from "console-blocks/react";
import { PageScroll } from "iii-effect-ui/react";
import { LayoutGrid } from "lucide-react";

export const Page = ({ onRequestClose }: PageRenderProps) => (
  <PageShell>
    <PageHeader
      description="Every app here, what it does and what starts it"
      icon={<LayoutGrid size={16} />}
      onClose={onRequestClose}
      title="Apps"
    />
    <PageMain>
      <PageScroll label="Apps">
        <Blocks>{null}</Blocks>
      </PageScroll>
    </PageMain>
  </PageShell>
);
