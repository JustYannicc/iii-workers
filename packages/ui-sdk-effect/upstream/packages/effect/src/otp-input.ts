import { otpInput } from "@ui-sdk/core/otp-input"
import { createParts } from "./create-parts"

/**
 * A one-time code entered one character per slot, over one real input, the
 * `control` part.
 * Its `view` gets the parts: `root`, `control`, `group`, `slot` and `separator`.
 * @experimental
 */
const OTPInput = /* @__PURE__ */ createParts(
  otpInput,
  {
    root: "div",
    control: "input",
    group: "div",
    slot: "div",
    separator: "div",
  },
  // Each slot is its own part, keyed by its index.
  { name: "OTPInput", keyBy: { slot: "index" } }
)

export { createOTPInputController } from "@ui-sdk/core/otp-input"
export type {
  OTPInputApi,
  OTPInputChangeOptions,
  OTPInputController,
  OTPInputOptions,
  OTPInputPattern,
  OTPInputSlotData,
  OTPInputSlotProps,
  OTPInputSlotState,
  OTPInputState,
  OTPInputValueChangeReason,
  OtpInputPrimitive,
} from "@ui-sdk/core/otp-input"

export { OTPInput }
