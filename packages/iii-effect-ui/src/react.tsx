// The React side of a console page: `ConsolePage` gives the page's atoms the tab's engine client,
// `PageScroll` is the column a page's content scrolls in, and the hooks read and set atoms.
// Components stay iii's own (`@iii-dev/console-ui`); every one that takes `value` and
// `onValueChange` (or `open` and `onOpenChange`) is driven by `useAtom` with no adapter.
import { RegistryProvider } from "@effect/atom-react";
import type { ExtensionIii } from "@iii-dev/console-ui";
import type { ReactNode } from "react";

import { consoleClient } from "./page.ts";

export { PageScroll } from "./page-scroll.tsx";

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
