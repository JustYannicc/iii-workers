// Mobile devices that sync with the Workspace: read, approve, block, wipe and remove them.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/mobiledevices
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { requirePersonApproval } from "person-approval";
import { describeContract } from "person-approval/contract";

import { asks, heldTo, now, readNow, showsWhole } from "./asks.ts";
import {
  actOnMobileLine,
  deleteMobileLine,
  wipeMobileLine,
} from "./lines/devices.ts";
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
} from "./shared.ts";
import { describing, takesAll } from "./takes.ts";
import { asRead } from "./there.ts";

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

const onDevice = {
  device: ResourceId,
  model_now: now("The device's model, from google-admin::mobile-devices::get,"),
  users_now: Schema.Array(Schema.String).annotate({
    description: readNow(
      "Whose it is now: email in google-admin::mobile-devices::get, in that order; empty when Google names nobody."
    ),
  }),
};

export const listMobile = defineFunction({
  title: "List phones and tablets",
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
  title: "Show a phone or tablet",
  ...reads,
  description: "Reads one mobile device.",
  error: Failure,
  id: "google-admin::mobile-devices::get",
  input: Schema.Struct({ account, device: ResourceId }),
  output: MobileDevice,
});

export const actOnMobile = defineFunction({
  title: "Allow or block a phone or tablet",
  ...asks(
    "google-admin::mobile-devices::act",
    "Lets a mobile device use the Workspace's data, blocks it, or stops a wipe that has not happened yet. Wiping is google-admin::mobile-devices::wipe."
  ),
  input: Schema.Struct({
    account,
    action: Schema.Literals([
      "approve",
      "block",
      "cancel_remote_wipe_then_activate",
      "cancel_remote_wipe_then_block",
    ]),
    ...onDevice,
  }).check(showsWhole(actOnMobileLine)),
  output: Done,
});
export const describeActOnMobile = describeContract(actOnMobile);

export const wipeMobile = defineFunction({
  title: "Erase a phone or tablet",
  ...asks(
    "google-admin::mobile-devices::wipe",
    "Erases a mobile device, such as a lost one, when it next connects: everything on it, what is personal too. With what as work_account it takes only the work account off, but a company's own device, or one set up for work only, is erased whole by that too. Until the device got the wipe, google-admin::mobile-devices::act stops it; nothing brings back what was erased."
  ),
  input: Schema.Struct({
    account,
    ...onDevice,
    last_sync_now: now(
      "When the device last synced: lastSync in google-admin::mobile-devices::get, as given,"
    ),
    what: Schema.Literals(["work_account", "device"]),
  }).check(showsWhole(wipeMobileLine)),
  output: Done,
});
export const describeWipeMobile = describeContract(wipeMobile);

export const deleteMobile = defineFunction({
  title: "Take a phone or tablet off the list",
  ...asks(
    "google-admin::mobile-devices::delete",
    "Removes a mobile device from the Workspace's list. The work data on it stays; in most cases it gets no more until its user signs in again; Android under advanced management has to be enrolled again. On iPhones under advanced management the work account, its data and apps are deleted. Google says to delete a company's own iPhone in Apple Business Manager or Apple School Manager, not here."
  ),
  input: Schema.Struct({ account, ...onDevice }).check(
    showsWhole(deleteMobileLine)
  ),
  output: Done,
});
export const describeDeleteMobile = describeContract(deleteMobile);

const BASE = `${CUSTOMER}/devices/mobile`;

// https://developers.google.com/workspace/admin/directory/reference/rest/v1/mobiledevices/action
const WIPES = {
  device: "admin_remote_wipe",
  work_account: "admin_account_wipe",
} as const;

const theDevice = (input: {
  readonly account?: string | undefined;
  readonly device: string;
  readonly model_now: string | null;
  readonly users_now: readonly string[];
}) =>
  asRead(
    "device",
    {
      account: input.account,
      params: { device: input.device },
      path: `${BASE}/{device}`,
      query: { projection: "BASIC" },
    },
    MobileDevice,
    ({ email = [], model, resourceId }) =>
      resourceId === input.device &&
      (model ?? null) === input.model_now &&
      email.length === input.users_now.length &&
      email.every((each, at) => each === input.users_now[at])
  );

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
    Effect.gen(function* decide() {
      yield* requirePersonApproval(actOnMobile);
      yield* takesAll(actOnMobile, input);
      yield* theDevice(input);
      return yield* act({
        account: input.account,
        body: { action: input.action },
        params: { device: input.device },
        path: `${BASE}/{device}/action`,
      });
    })
  ),
  implement(wipeMobile, (input) =>
    Effect.gen(function* wipe() {
      yield* requirePersonApproval(wipeMobile);
      yield* takesAll(wipeMobile, input);
      const { found } = yield* theDevice(input);
      yield* heldTo("device", (found.lastSync ?? null) === input.last_sync_now);
      return yield* act({
        account: input.account,
        body: { action: WIPES[input.what] },
        params: { device: input.device },
        path: `${BASE}/{device}/action`,
      });
    })
  ),
  implement(deleteMobile, (input) =>
    Effect.gen(function* remove() {
      yield* requirePersonApproval(deleteMobile);
      yield* takesAll(deleteMobile, input);
      yield* theDevice(input);
      return yield* act({
        account: input.account,
        method: "DELETE",
        params: { device: input.device },
        path: `${BASE}/{device}`,
      });
    })
  ),
  describing(describeActOnMobile, actOnMobileLine),
  describing(describeDeleteMobile, deleteMobileLine),
  describing(describeWipeMobile, wipeMobileLine)
);
