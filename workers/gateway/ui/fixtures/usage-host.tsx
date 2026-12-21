// Static HTML host for the console's injected controls. Keep every choice and
// its selected value in the output, including the phone and desktop labels.
import type { ReactNode } from "react";

export { uiClasses } from "@iii-dev/console-ui/ui-classes";
export const ShadcnButton = "button";
export const Badge = "span";
export const SegmentedControl = ({
  value,
  options,
}: {
  value: string;
  options: readonly { value: string; label: ReactNode }[];
}) => (
  <div data-value={value}>
    {options.map((option) => (
      <span key={option.value}>{option.label}</span>
    ))}
  </div>
);
