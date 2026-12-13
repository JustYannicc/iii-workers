import { alertDialog } from "@ui-sdk/core/alert-dialog"
import { createConnected, createParts } from "./create-parts"

/**
 * A modal dialog that interrupts the user with something important and waits for an answer.
 * It takes none of the props only Dialog has, like `modal`.
 * Its `view` gets the parts: `trigger`, `backdrop`, `content`, `title`, `description`, `close` and `shortcut`.
 * @experimental
 */
const AlertDialog = /* @__PURE__ */ createParts(alertDialog, {
  trigger: "button",
  backdrop: "div",
  content: "div",
  title: "h2",
  description: "p",
  close: "button",
  shortcut: "kbd",
})

/**
 * A trigger outside the alert dialog, and the shortcut inside it,
 * connected through the alert dialog's `controller`. Until the alert dialog mounts, the trigger is a plain button.
 * @experimental
 */
const ConnectedAlertDialog = /* @__PURE__ */ createConnected(alertDialog, {
  trigger: { type: "button" },
  shortcut: {},
})

export {
  confirm,
  createAlertDialogController,
  createConfirm,
} from "@ui-sdk/core/alert-dialog"
export type {
  AlertDialogBackdropState,
  AlertDialogCloseActionDetails,
  AlertDialogCloseProps,
  AlertDialogCloseState,
  AlertDialogContentProps,
  AlertDialogContentState,
  AlertDialogController,
  AlertDialogOpenChangeReason,
  AlertDialogOptions,
  AlertDialogPayloadChangeReason,
  AlertDialogPrimitive,
  AlertDialogShortcutProps,
  AlertDialogShortcutState,
  AlertDialogTriggerProps,
  AlertDialogTriggerState,
  ConfirmEntry,
  ConfirmOptions,
} from "@ui-sdk/core/alert-dialog"

export { ConnectedAlertDialog, AlertDialog }
