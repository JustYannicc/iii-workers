// The page: every app, or one app's view with a way back. The console draws the frame; inside it,
// Dashboard Blocks and shadcn's components from console-blocks, drawn inside `Blocks`, the only
// place the kit's rules reach. State is the atoms in state.ts.
import { PageHeader, PageMain, PageShell } from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import { Blocks } from "console-blocks/react";
import {
  LastUpdate,
  PageScroll,
  useAtomMount,
  useAtomSet,
  useAtomValue,
} from "iii-effect-ui/react";
import { LayoutGrid } from "lucide-react";

import { AppList } from "./app-list.tsx";
import { AppView } from "./app-view.tsx";
import type { OpenChat } from "./runs-part.tsx";
import {
  apps,
  behind,
  opened,
  readAgain,
  saved,
  search,
  unfolded,
} from "./state.ts";
import { Unread } from "./unread.tsx";

export interface PageProps extends PageRenderProps {
  /** Opens a conversation beside the page, where the console can. */
  readonly openChat: OpenChat;
}

/** How old the data is, while any of it is from an earlier visit. */
const Behind = () => {
  const result = useAtomValue(behind);
  const again = useAtomSet(readAgain);
  return result === undefined ? null : (
    <LastUpdate
      onRetry={() => {
        again(undefined);
      }}
      result={result}
    />
  );
};

export const Page = ({ onRequestClose, openChat }: PageProps) => {
  const name = useAtomValue(opened);
  // Kept while an app is open, so the way back shows the list as it was.
  useAtomMount(apps);
  useAtomMount(search);
  useAtomMount(unfolded);
  useAtomMount(saved);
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
          <Behind />
          <Blocks>
            <div className="@container mx-auto flex w-full max-w-5xl flex-col gap-4 p-4">
              <Unread />
              {name === undefined ? (
                <AppList />
              ) : (
                <AppView key={name} name={name} openChat={openChat} />
              )}
            </div>
          </Blocks>
        </PageScroll>
      </PageMain>
    </PageShell>
  );
};
