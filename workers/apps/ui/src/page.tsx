// The page: every app, or one app's view with a way back. The console draws the frame; inside it,
// Dashboard Blocks and shadcn's components from console-blocks, drawn inside `Blocks`, the only
// place the kit's rules reach. State is the atoms in state.ts.
import { PageHeader, PageMain, PageShell } from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import { Blocks } from "console-blocks/react";
import { Button } from "console-blocks/ui/button";
import {
  LastUpdate,
  PageScroll,
  useAtom,
  useAtomMount,
  useAtomSet,
  useAtomValue,
} from "iii-effect-ui/react";
import { LayoutGrid } from "lucide-react";

import { AppList } from "./app-list.tsx";
import { AppView } from "./app-view.tsx";
import { view } from "./map-state.ts";
import { MapView } from "./map-view.tsx";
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

const VIEWS = [
  ["list", "List"],
  ["map", "Map"],
] as const;

/** Every app as a list, or the map of where they leave. */
const Overview = () => {
  const [shown, setShown] = useAtom(view);
  return (
    <>
      <fieldset className="flex gap-1">
        <legend className="sr-only">How to show your apps</legend>
        {VIEWS.map(([value, title]) => (
          <Button
            aria-pressed={shown === value}
            key={value}
            onClick={() => {
              setShown(value);
            }}
            size="sm"
            variant={shown === value ? "secondary" : "ghost"}
          >
            {title}
          </Button>
        ))}
      </fieldset>
      {shown === "map" ? <MapView /> : <AppList />}
    </>
  );
};

export const Page = ({ onRequestClose, openChat }: PageProps) => {
  const name = useAtomValue(opened);
  // Kept while an app is open, so the way back shows the list as it was.
  useAtomMount(apps);
  useAtomMount(search);
  useAtomMount(unfolded);
  useAtomMount(saved);
  useAtomMount(view);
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
                <Overview />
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
