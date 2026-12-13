// Mobile devices that sync with the Workspace: read, approve, block, wipe and remove them.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/mobiledevices
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import {
  account,
  act,
  ask,
  CUSTOMER,
  Done,
  Failure,
  listed,
  Most,
  NextPage,
  optional,
  PageToken,
  reads,
  Segment,
  writes,
} from "./shared.ts";

export const MobileDevice = Schema.Struct({
  deviceId: optional,
  email: Schema.optionalKey(Schema.Array(Schema.String)),
  firstSync: optional,
  lastSync: optional,
  model: optional,
  name: Schema.optionalKey(Schema.Array(Schema.String)),
  os: optional,
  resourceId: Schema.String,
  serialNumber: optional,
  status: optional,
  type: optional,
});

const ResourceId = Segment.annotate({
  description: "The device's resourceId, as mobile-devices::list gives.",
});

export const listMobile = defineFunction({
  ...reads,
  description:
    "Lists the mobile devices syncing with the Workspace, optionally matching a device search.",
  error: Failure,
  id: "google-admin::mobile-devices::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(Most(100)),
    order_by: Schema.optionalKey(
      Schema.Literals([
        "deviceId",
        "email",
        "lastSync",
        "model",
        "name",
        "os",
        "status",
        "type",
      ])
    ),
    page_token: PageToken,
    query: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "A mobile device search (https://developers.google.com/workspace/admin/directory/v1/search-operators).",
      })
    ),
  }),
  output: Schema.Struct({
    devices: Schema.Array(MobileDevice),
    next_page_token: NextPage,
  }),
});

export const getMobile = defineFunction({
  ...reads,
  description: "Reads one mobile device.",
  error: Failure,
  id: "google-admin::mobile-devices::get",
  input: Schema.Struct({ account, device: ResourceId }),
  output: MobileDevice,
});

export const actOnMobile = defineFunction({
  ...writes,
  description:
    "Approves or blocks a mobile device, wipes the work account from it or wipes it whole, or cancels a wipe.",
  error: Failure,
  id: "google-admin::mobile-devices::act",
  input: Schema.Struct({
    account,
    action: Schema.Literals([
      "approve",
      "block",
      "admin_account_wipe",
      "admin_remote_wipe",
      "cancel_remote_wipe_then_activate",
      "cancel_remote_wipe_then_block",
    ]),
    device: ResourceId,
  }),
  output: Done,
});

export const deleteMobile = defineFunction({
  ...writes,
  description:
    "Removes a mobile device from the Workspace's list; it syncs again unless blocked.",
  error: Failure,
  id: "google-admin::mobile-devices::delete",
  input: Schema.Struct({ account, device: ResourceId }),
  output: Done,
});

const BASE = `${CUSTOMER}/devices/mobile`;

export const mobile = serve(
  implement(listMobile, (input) =>
    ask(
      {
        account: input.account,
        path: BASE,
        query: {
          maxResults: input.limit,
          orderBy: input.order_by,
          pageToken: input.page_token,
          projection: "BASIC",
          query: input.query,
        },
      },
      Schema.Struct({
        mobiledevices: Schema.optionalKey(Schema.Array(MobileDevice)),
        nextPageToken: optional,
      })
    ).pipe(
      Effect.flatMap((answer) =>
        listed("devices", answer.mobiledevices, answer.nextPageToken)
      )
    )
  ),
  implement(getMobile, (input) =>
    ask(
      {
        account: input.account,
        params: { device: input.device },
        path: `${BASE}/{device}`,
        query: { projection: "BASIC" },
      },
      MobileDevice
    )
  ),
  implement(actOnMobile, (input) =>
    act({
      account: input.account,
      body: { action: input.action },
      params: { device: input.device },
      path: `${BASE}/{device}/action`,
    })
  ),
  implement(deleteMobile, (input) =>
    act({
      account: input.account,
      method: "DELETE",
      params: { device: input.device },
      path: `${BASE}/{device}`,
    })
  )
);
