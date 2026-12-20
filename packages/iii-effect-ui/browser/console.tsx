// The npm entry throws outside the console's import map. Supply only the frame here.
// PageMain clips overflow just as the console does. Only the page can make its rows scroll.
import type { PageHeaderProps, PageShellProps } from "@iii-dev/console-ui";
import type { ReactNode } from "react";

export const PageShell = ({ children }: PageShellProps) => (
  <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
    {children}
  </div>
);

export const PageHeader = ({ title, actions }: PageHeaderProps) => (
  <header>
    {title}
    {actions}
  </header>
);

export const PageMain = ({ children }: { readonly children: ReactNode }) => (
  <main
    style={{
      display: "flex",
      flex: 1,
      flexDirection: "column",
      minHeight: 0,
      minWidth: 0,
      overflow: "hidden",
    }}
  >
    {children}
  </main>
);

export const EmptyState = () => <p>No rows</p>;
