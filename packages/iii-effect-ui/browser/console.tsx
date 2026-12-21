// The npm entry throws outside the console's import map. Supply the frame, settings and report controls here.
// PageMain clips overflow just as the console does. Only the page can make its rows scroll.
import type {
  ListItemProps,
  PageHeaderProps,
  PageShellProps,
  SettingsSectionProps,
  StatusPanelProps,
} from "@iii-dev/console-ui";
import type { ReactNode, Ref } from "react";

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

export const SettingsSection = ({
  title,
  children,
  ref,
}: SettingsSectionProps & { readonly ref?: Ref<HTMLElement> }) => (
  <section ref={ref}>
    {title}
    {children}
  </section>
);
export const StatusPanel = ({ headline, detail, action }: StatusPanelProps) => (
  <p>
    {headline}
    {detail}
    {action}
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

// Settings controls expose the same focus targets as the console, including
// the visible select trigger and the model picker's initially disabled button.
export const SettingsRow = ({
  control,
  "data-setting-path": path,
}: {
  readonly control: ReactNode;
  readonly "data-setting-path"?: string;
}) => (
  <div data-settings-row="" data-setting-path={path}>
    {control}
  </div>
);

export const SettingsField = ({
  field,
  renderControl,
  "data-setting-path": path,
}: {
  readonly field: string;
  readonly renderControl: (props: { "data-field": string }) => ReactNode;
  readonly "data-setting-path"?: string;
}) => (
  <div data-settings-row="" data-setting-path={path}>
    {renderControl({ "data-field": field })}
  </div>
);

export const Input = "input";
export const Switch = "input";
export const Select = ({
  "data-field": field,
}: {
  readonly "data-field": string;
}) => (
  <button type="button" data-field={field}>
    Choose
  </button>
);
export const ModelPicker = ({ loading }: { readonly loading: boolean }) => (
  <button type="button" disabled={loading}>
    Choose model
  </button>
);
