// The one thing this worker needs from an account beyond requests: the facts of the device the
// account registered as, which a download's voucher is sealed for. They cannot call Audible as the
// person, but with a voucher they give that book's key, so they are credential material: asked
// for only to open a voucher, held in memory for that one copy, never returned, logged or traced.
// Connect holds the registration and answers them to this worker alone.
import { accountDevice } from "connect/contracts";
import { Effect } from "effect";
import { call } from "iii-effect";

import { failed } from "./copy-failures.ts";
import { note, service } from "./service.ts";
import type { Device } from "./voucher.ts";

export const deviceOf = (asin: string, account: string | undefined) =>
  call(accountDevice, {
    ...(account === undefined ? {} : { account }),
    service: service.id,
  }).pipe(
    Effect.map((device): Device => device),
    // Connect's own words stay out: its failure's tag goes on the wide event, the caller gets a
    // fixed sentence.
    Effect.tapError((refused) => note({ device_refused: refused._tag })),
    Effect.mapError((refused) =>
      failed(
        asin,
        refused._tag === "CallFailed" ? "deviceUnanswered" : "deviceNotGiven"
      )
    )
  );
