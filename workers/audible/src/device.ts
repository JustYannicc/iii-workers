// The one thing this worker needs from an account beyond requests: the facts of the device the
// account registered as, which a download's voucher is encrypted for. They cannot call Audible as
// the person, but with a voucher they give that book's key, so they are credential material: asked
// for only to open a voucher, held in memory for that one copy, never returned, logged or traced.
// Connect holds the registration, so connect answers; until connect offers this function (Needs
// from Connect), a download fails with no_device and says so.
import { Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

import { DownloadFailed } from "./contracts.ts";
import { service } from "./service.ts";
import type { Device } from "./voucher.ts";

export const accountDevice = defineFunction({
  description:
    "The device facts an account registered with: Amazon's customer id, device type and serial number. Never its tokens or keys (connect).",
  id: "connect::accounts::device",
  input: Schema.Struct({
    account: Schema.optionalKey(Schema.String),
    service: Schema.String,
  }),
  output: Schema.Struct({
    customer_id: Schema.String,
    device_serial_number: Schema.String,
    device_type: Schema.String,
  }),
});

export const deviceOf = (asin: string, account: string | undefined) =>
  call(accountDevice, {
    ...(account === undefined ? {} : { account }),
    service: service.id,
  }).pipe(
    Effect.map((device): Device => device),
    Effect.mapError(
      (failure) =>
        new DownloadFailed({
          asin,
          message:
            failure.code === "function_not_found"
              ? "connect does not give an account's device registration yet (connect::accounts::device), which opens a download's voucher"
              : `connect did not give the account's device registration: ${failure.message}`,
          reason: "no_device",
        })
    )
  );
