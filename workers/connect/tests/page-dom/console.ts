import assert from "node:assert/strict";

import type { ConfirmDialogProps, LiveRegionProps } from "@iii-dev/console-ui";

export {
  PageHeader,
  PageMain,
  PageShell,
} from "../../../../packages/iii-effect-ui/browser/console.tsx";

export const LiveRegion = ({ announcement }: LiveRegionProps) =>
  announcement?.text ?? null;
export const ConfirmDialog = ({ open }: ConfirmDialogProps) => {
  assert.equal(open, false);
  return null;
};
export const useConfirm = () => ({
  confirm: () => assert.fail("Unexpected console confirmation"),
  dialog: null,
});
