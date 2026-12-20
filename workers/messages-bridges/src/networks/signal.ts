// mautrix-signal v0.2612.0, pkg/connector/login.go:40-52,73-113,210-218.
// The bridge rotates the QR and ends the twentieth wait. It never asks for input.
import { ENDS } from "../sign-in-words.ts";
import type { NetworkModule } from "./network.ts";

export const signal: NetworkModule = {
  flow: (flows, asked) =>
    !asked.code && flows.includes("qr") ? "qr" : undefined,
  // Signal has all the app-only operations in this contract, including polls and stories.
  // Its ACI ghosts use the default signal_<login UUID> localpart.
  label: "Signal",
  lasts: { first: 45, next: 45 },
  network: "signal",
  refuseField: () => ENDS.unexpected("Signal"),
  refusals: new Map([
    ["FI.MAU.SIGNAL.DEVICE_LIMIT_REACHED", ENDS.deviceLimit],
    ["FI.MAU.SIGNAL.DEVICE_LINK_CODE_INVALID", ENDS.invalidQr],
    ["FI.MAU.SIGNAL.DEVICE_LINK_MISSING_CAPABILITY", ENDS.linkUpdate],
    ["FI.MAU.SIGNAL.DEVICE_LINK_RATE_LIMITED", ENDS.linkLimited],
    ["FI.MAU.SIGNAL.DEVICE_LINK_REJECTED", ENDS.linkRejected],
  ]),
};
