// mautrix-signal v0.2612.0, pkg/connector/login.go:40-52,73-113,210-218.
// The bridge rotates the QR and ends the twentieth wait. It never asks for input.
import { Schema } from "effect";

import { ENDS, SIGNAL_RELINKED } from "../sign-in-words.ts";
import type { NetworkModule } from "./network.ts";

const isUuid: (value: string) => boolean = Schema.is(
  Schema.String.check(Schema.isGUID())
);

export const signal: NetworkModule = {
  // Once the phone confirmed, the bridge asks Signal to link the device and then makes the login.
  // Stopped in between it drops what Signal answered, and the device keeps its slot on the phone's
  // list (login.go:178-251, signalmeow/provisioning.go:142-215).
  answersFirst: 20,
  flow: (flows, asked) =>
    !asked.code && flows.includes("qr") ? "qr" : undefined,
  // Signal has all the app-only operations in this contract, including polls and stories.
  // Its ACI ghosts use the default signal_<login UUID> localpart.
  label: "Signal",
  lasts: { first: 45, next: 45 },
  network: "signal",
  // pkg/signalid/ids.go L107-128. Somebody known by their number alone (`PNI:…`) is not in the room
  // (pkg/connector/chatinfo.go, makeCreateDMResponse).
  otherIn: (channel) =>
    /^(?:PNI:)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(channel)
      ? channel.toLowerCase()
      : undefined,
  // login.go:231-236 and handlesignal.go:977-984. Without a phone, RemoteName can be
  // the ACI both before and after profile sync. Keep it only as the login id.
  nameOf: ({ id, name, profile }) =>
    [name, profile?.phone, profile?.name]
      .map((value) => value?.trim())
      .find(
        (value) =>
          value !== undefined && value !== "" && value !== id && !isUuid(value)
      ) ?? "Signal account",
  relinked: SIGNAL_RELINKED,
  // pkg/connector/handlematrix.go L333-357: a deletion names the whole message by its moment.
  sendsAsOne: true,
  refuseField: () => ENDS.unexpected("Signal"),
  refusals: new Map([
    ["FI.MAU.SIGNAL.DEVICE_LIMIT_REACHED", ENDS.deviceLimit],
    ["FI.MAU.SIGNAL.DEVICE_LINK_CODE_INVALID", ENDS.invalidQr],
    ["FI.MAU.SIGNAL.DEVICE_LINK_MISSING_CAPABILITY", ENDS.linkUpdate],
    ["FI.MAU.SIGNAL.DEVICE_LINK_RATE_LIMITED", ENDS.linkLimited],
    ["FI.MAU.SIGNAL.DEVICE_LINK_REJECTED", ENDS.linkRejected],
  ]),
};
