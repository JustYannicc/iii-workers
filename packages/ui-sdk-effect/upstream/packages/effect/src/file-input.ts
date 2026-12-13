import { fileInput } from "@ui-sdk/core/file-input"
import { createConnected, createParts } from "./create-parts"

/**
 * Picks files by button, drop or paste. Its `input` part is the hidden file
 * input that opens the picker and submits the files.
 * Its `view` gets the parts: `root`, `input`, `trigger`, `dropzone`, `list`, `item` and `itemRemove`.
 * @experimental
 */
const FileInput = /* @__PURE__ */ createParts(fileInput, {
  root: "div",
  input: "input",
  trigger: "button",
  dropzone: "div",
  list: "div",
  item: "div",
  "item-remove": "button",
})

/**
 * A trigger outside the file input, connected through the file input's
 * `controller`. Until the file input mounts, the trigger is a plain button.
 * @experimental
 */
const ConnectedFileInput = /* @__PURE__ */ createConnected(fileInput, {
  trigger: { type: "button" },
})

export {
  createFileInputController,
  formatFileSize,
  relativePath,
} from "@ui-sdk/core/file-input"
export type {
  FileInputApi,
  FileInputChange,
  FileInputChangeOptions,
  FileInputController,
  FileInputDropzoneProps,
  FileInputDropzoneState,
  FileInputDropzoneTarget,
  FileInputItemProps,
  FileInputItemRemoveState,
  FileInputItemState,
  FileInputOptions,
  FileInputPasteTarget,
  FileInputPrimitive,
  FileInputState,
  FileInputTriggerProps,
  FileInputValueChangeDetails,
  FileInputValueChangeReason,
  FileLike,
  FileRejection,
  FileRejectionReason,
  FileRules,
} from "@ui-sdk/core/file-input"

export { ConnectedFileInput, FileInput }
