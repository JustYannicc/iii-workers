import assert from "node:assert/strict";

import type {
  ConfirmDialogProps,
  LiveRegionProps,
  PageHeaderProps,
} from "@iii-dev/console-ui";
import { createElement } from "react";
import type { ReactNode } from "react";

export const PageShell = "section";
export const PageMain = "main";
export const PageHeader = ({ title }: PageHeaderProps): ReactNode => title;

export const LiveRegion = ({ announcement }: LiveRegionProps) =>
  announcement?.text ?? null;
/** Drawn while it is open, as the console draws it: what it asks, and the button that says yes. */
export const ConfirmDialog = ({
  confirmLabel,
  description,
  onConfirm,
  open,
  title,
}: ConfirmDialogProps): ReactNode =>
  open
    ? createElement(
        "div",
        { role: "alertdialog" },
        title,
        createElement("p", null, description),
        createElement(
          "button",
          {
            onClick: () => {
              void onConfirm();
            },
            type: "button",
          },
          confirmLabel
        )
      )
    : null;
export const useConfirm = () => ({
  confirm: () => assert.fail("Unexpected console confirmation"),
  dialog: null,
});
