// The npm entry throws outside the console's import map. Supply the frame and report controls here.
// PageMain clips overflow just as the console does. Only the page can make its rows scroll.
import type {
  ListItemProps,
  PageHeaderProps,
  PageShellProps,
  SettingsSectionProps,
  StatusPanelProps,
} from "@iii-dev/console-ui";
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

export const SettingsSection = ({ title, children }: SettingsSectionProps) => (
  <section>
    {title}
    {children}
  </section>
);
export const StatusPanel = ({ headline, detail }: StatusPanelProps) => (
  <p>
    {headline}
    {detail}
  </p>
);
export const ListItem = ({ label, description }: ListItemProps) => (
  <li>
    {label}
    {description}
  </li>
);
export const List = "ul";
export const SettingsList = "div";
export const Skeleton = "span";
export const Button = "button";

// Package Updates has no editable settings.
const unexpectedControl = () => {
  throw new Error("Unexpected settings control");
};
export {
  unexpectedControl as Input,
  unexpectedControl as ModelPicker,
  unexpectedControl as Select,
  unexpectedControl as SettingsField,
  unexpectedControl as SettingsRow,
  unexpectedControl as Switch,
};
