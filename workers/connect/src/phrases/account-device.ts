// What account-device.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const accountDevicePhrases = {
  "account-device.not-amazon":
    "{{service}} does not sign in as an Amazon device, so it has no device",
  "account-device.none-saved": "No device registration is saved for it.",
} as const satisfies Phrases<"account-device">;
