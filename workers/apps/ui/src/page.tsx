// The page: every app, or one app's view with a way back. The console draws the frame; inside it,
// Dashboard Blocks and shadcn's components from console-blocks, drawn inside `Blocks`, the only
// place the kit's rules reach. State is the atoms in state.ts.
import { PageHeader, PageMain, PageShell } from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import { Blocks } from "console-blocks/react";
import { PageScroll, useAtomMount, useAtomValue } from "iii-effect-ui/react";
import { LayoutGrid } from "lucide-react";

import { AppList } from "./app-list.tsx";
import { AppView } from "./app-view.tsx";
import { apps, opened, search, unfolded } from "./state.ts";

export const Page = ({ onRequestClose }: PageRenderProps) => {
  const name = useAtomValue(opened);
  // Kept while an app is open, so the way back shows the list as it was.
  useAtomMount(apps);
  useAtomMount(search);
  useAtomMount(unfolded);
  return (
    <PageShell>
      <PageHeader
        description="What each of your apps does and what starts it"
        icon={<LayoutGrid size={16} />}
        onClose={onRequestClose}
        title="Apps"
      />
      <PageMain>
        <PageScroll label="Apps">
          <Blocks>
            <div className="@container mx-auto flex w-full max-w-5xl flex-col gap-4 p-4">
              {name === undefined ? (
                <AppList />
              ) : (
                <AppView key={name} name={name} />
              )}
            </div>
          </Blocks>
        </PageScroll>
      </PageMain>
    </PageShell>
  );
};
