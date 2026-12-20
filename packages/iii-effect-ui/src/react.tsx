// The React side of a console page: `ConsolePage` gives the page's atoms the tab's engine client,
// `PageScroll` is the column a page's content scrolls in, and the hooks read and set atoms.
// Components stay iii's own (`@iii-dev/console-ui`); every one that takes `value` and
// `onValueChange` (or `open` and `onOpenChange`) is driven by `useAtom` with no adapter.
import { RegistryProvider } from "@effect/atom-react";
import type { ExtensionIii } from "@iii-dev/console-ui";
import type { CSSProperties, ReactNode } from "react";

import { consoleClient } from "./page.ts";

export {
  useAtom,
  useAtomMount,
  useAtomRefresh,
  useAtomSet,
  useAtomValue,
} from "@effect/atom-react";

/** Wrap a page's render in this, with the `host` given to `setup`. */
export const ConsolePage = ({
  host,
  children,
}: {
  readonly host: { readonly iii: ExtensionIii };
  readonly children: ReactNode;
}) => (
  <RegistryProvider initialValues={[[consoleClient, host.iii]]}>
    {children}
  </RegistryProvider>
);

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
