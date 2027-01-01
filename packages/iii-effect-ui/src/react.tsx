// The React side of a console page: `ConsolePage` gives the page's atoms the tab's engine client,
// `PageScroll` is the column a page's content scrolls in, `bring` takes the person to a place in it,
// and the hooks read and set atoms.
// Components stay iii's own (`@iii-dev/console-ui`); every one that takes `value` and
// `onValueChange` (or `open` and `onOpenChange`) is driven by `useAtom` with no adapter.
import { RegistryContext, RegistryProvider } from "@effect/atom-react";
import type { ExtensionIii, PageRenderProps } from "@iii-dev/console-ui";
import { useEffect, useInsertionEffect, useMemo } from "react";
import type { CSSProperties, ReactNode } from "react";

import { storeFor } from "./page-store.ts";
import type { Together } from "./page-store.ts";
import { consoleClient } from "./page.ts";
import { memoryOf, pageMemory } from "./remembered.ts";
import type { Memory } from "./remembered.ts";

export { LastUpdate, useStanding } from "./last-update.tsx";

export {
  useAtom,
  useAtomMount,
  useAtomRefresh,
  useAtomSet,
  useAtomValue,
} from "@effect/atom-react";
export { bring } from "./bring.ts";

export {
  confirmPrivate,
  Private,
  useBroadcasting,
  usePrivateQuestion,
} from "./private.tsx";
export type { PrivateProps, PrivateQuestion } from "./private.tsx";

export type { Together } from "./page-store.ts";

const NONE: readonly string[] = [];

/** RegistryProvider's place for a page whose open copies share one store (page-store.ts). */
const SharedRegistry = ({
  children,
  iii,
  memory,
  together,
}: {
  readonly children: ReactNode;
  readonly iii: ExtensionIii;
  readonly memory: Memory | undefined;
  readonly together: Together;
}) => {
  // Asked again, it answers the store this copy has open.
  const { open, registry } = useMemo(
    () => storeFor(together, iii, memory),
    [iii, memory, together]
  );
  // As RegistryProvider does it: this one goes on while React only hides the page.
  useInsertionEffect(() => open(), [open]);
  return <RegistryContext value={registry}>{children}</RegistryContext>;
};

/**
 * Wrap a page's render in this, with the `host` given to `setup`. The page's atoms live as long as
 * the page is open. What its reads last answered stays in the tab's memory for an hour after the
 * visit that read it, for the next one; `remember={false}` keeps nothing of the page. A call of one
 * of `forgetOn` makes all of it another thing's (a setting that points the worker elsewhere) and
 * clears it, also while the page is closed. A call of one of `outdateOn` while the page is closed
 * keeps the answers of the reads that depend on it from being shown again. Name both in constants.
 * With `together`, a constant too, every copy of the page open in this tab shares its atoms, and
 * they go on without one while its `staysWhile` says so.
 */
export const ConsolePage = ({
  host,
  children,
  forgetOn = NONE,
  outdateOn = NONE,
  remember = true,
  together,
}: {
  readonly host: { readonly iii: ExtensionIii };
  readonly children: ReactNode;
  readonly forgetOn?: readonly string[];
  readonly outdateOn?: readonly string[];
  readonly remember?: boolean;
  readonly together?: Together;
}) => {
  const memory = remember ? memoryOf(host.iii) : undefined;
  const { iii } = host;
  useEffect(
    () =>
      memory?.hold(
        forgetOn.length + outdateOn.length === 0
          ? undefined
          : { forgetOn, iii, outdateOn }
      ),
    [forgetOn, iii, memory, outdateOn]
  );
  return together === undefined ? (
    <RegistryProvider
      initialValues={[
        [consoleClient, host.iii],
        [pageMemory, memory],
      ]}
    >
      {children}
    </RegistryProvider>
  ) : (
    <SharedRegistry iii={host.iii} memory={memory} together={together}>
      {children}
    </SharedRegistry>
  );
};

/**
 * While `unsaved`, the console asks before it closes the page's pane or workspace, or the tab. Give it the page's
 * own `setDirty`, which a page shown alone or on an older console does not have, and call it once per
 * page.
 */
export const useUnsaved = (
  setDirty: PageRenderProps["setDirty"],
  unsaved: boolean
) => {
  useEffect(() => {
    setDirty?.(unsaved);
    return () => setDirty?.(false);
  }, [setDirty, unsaved]);
};

/**
 * The column a page's content scrolls in, put directly inside iii's `PageMain`. The console's
 * `PageMain` fills the pane below the header and clips what overflows it (`overflow: hidden`, in
 * ade 1.14 and 1.16 alike), so content taller than the pane needs a scroller of its own between
 * them: this one fills `PageMain` and scrolls vertically, so the last row is reachable by wheel,
 * keyboard and touch, and a scroll that reaches its end does not carry on into the console behind.
 * The page title names the section for landmark navigation. The page never moves focus itself.
 * Styled inline, so it holds on a page built on iii's own components and on one built on the kit.
 */
const SCROLLS: CSSProperties = {
  display: "block",
  flex: "1 1 0%",
  minHeight: 0,
  minWidth: 0,
  overflowX: "hidden",
  overflowY: "auto",
  overscrollBehavior: "contain",
};

export const PageScroll = ({
  children,
  label,
}: {
  readonly children: ReactNode;
  readonly label: string;
}) => (
  <section
    aria-label={label}
    data-autofocus=""
    data-page-scroll=""
    style={SCROLLS}
    tabIndex={-1}
  >
    {children}
  </section>
);
