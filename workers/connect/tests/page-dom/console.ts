import assert from "node:assert/strict";

import type { LiveRegionProps, PageHeaderProps } from "@iii-dev/console-ui";
import type { ReactNode } from "react";

export const PageShell = "section";
export const PageMain = "main";
export const PageHeader = ({ title }: PageHeaderProps): ReactNode => title;

export const LiveRegion = ({ announcement }: LiveRegionProps) =>
  announcement?.text ?? null;

export const useConfirm = () => ({
  confirm: () => assert.fail("Unexpected console confirmation"),
  dialog: null,
});
