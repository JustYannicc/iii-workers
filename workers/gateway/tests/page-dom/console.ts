import assert from "node:assert/strict";

import type { InputProps } from "@iii-dev/console-ui";
import { createElement } from "react";

// Controls supplied by the console import map in a real tab.
export {
  Badge,
  SegmentedControl,
  ShadcnButton,
  uiClasses,
} from "../../ui/fixtures/usage-host.tsx";
export const PageShell = "section";
export const PageHeader = () => null;
export const PageMain = "main";
export const Input = ({ onChange, ...props }: InputProps) =>
  createElement("input", {
    ...props,
    onChange: (event) => {
      onChange(event.currentTarget.value);
    },
  });
export const Card = "section";
export const Button = "button";
export const StatusDot = "span";
export const LiveRegion = () => null;
export const Skeleton = "div";
export const useConfirm = () => ({
  dialog: null,
  confirm: () => assert.fail("Unexpected confirmation"),
});
