// ChromeOS devices: read, annotate, move, disable or deprovision them, and count them.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/chromeosdevices and …/customer.devices.chromeos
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

export const ChromeOsDevice = Schema.Struct({
  annotatedAssetId: optional,
  annotatedLocation: optional,
  annotatedUser: optional,
  autoUpdateThrough: optional,
  bootMode: optional,
  deviceId: Schema.String,
  firmwareVersion: optional,
  lastEnrollmentTime: optional,
  lastSync: optional,
  macAddress: optional,
  model: optional,
  notes: optional,
  orgUnitId: optional,
  orgUnitPath: optional,
  osVersion: optional,
  platformVersion: optional,
  serialNumber: optional,
  status: optional,
});

export const DeviceId = Segment.annotate({
  description: "A device's id, as chromeos::list gives.",
});
const DeviceIds = Schema.Array(DeviceId).check(Schema.isBetweenLength(1, 50));
const Annotations = {
  annotatedAssetId: optional,
  annotatedLocation: optional,
  annotatedUser: optional,
  notes: optional,
};

export const listChromeOs = defineFunction({
  ...reads,
  description:
    "Lists the Workspace's ChromeOS devices, optionally matching a device search or under one org unit.",
  error: Failure,
  id: "google-admin::chromeos::list",
  input: Schema.Struct({
    account,
    include_child_org_units: Schema.optionalKey(Schema.Boolean),
    limit: Schema.optionalKey(Most(300)),
    order_by: Schema.optionalKey(
      Schema.Literals([
        "annotatedLocation",
        "annotatedUser",
        "lastSync",
        "notes",
        "serialNumber",
        "status",
      ])
    ),
    org_unit: Schema.optionalKey(Schema.String),
    page_token: PageToken,
    query: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "A device search (https://developers.google.com/workspace/admin/directory/v1/list-query-operators).",
      })
    ),
  }),
  output: Schema.Struct({
    devices: Schema.Array(ChromeOsDevice),
    next_page_token: NextPage,
  }),
});

export const getChromeOs = defineFunction({
  ...reads,
  description: "Reads one ChromeOS device.",
  error: Failure,
  id: "google-admin::chromeos::get",
  input: Schema.Struct({ account, device: DeviceId }),
  output: ChromeOsDevice,
});

export const updateChromeOs = defineFunction({
  ...writes,
  description:
    "Changes a ChromeOS device's annotations (user, location, asset id, notes) or moves it to an org unit.",
  error: Failure,
  id: "google-admin::chromeos::update",
  input: Schema.Struct({
    account,
    changes: Schema.Struct({ ...Annotations, orgUnitPath: optional }),
    device: DeviceId,
  }),
  output: ChromeOsDevice,
});

export const moveChromeOs = defineFunction({
  ...writes,
  description: "Moves up to 50 ChromeOS devices into one org unit.",
  error: Failure,
  id: "google-admin::chromeos::move",
  input: Schema.Struct({
    account,
    devices: DeviceIds,
    org_unit: Schema.String,
  }),
  output: Done,
});

export const changeChromeOsStatus = defineFunction({
  ...writes,
  description:
    "Disables, re-enables or deprovisions up to 50 ChromeOS devices. A deprovisioned device must be wiped before it enrolls again.",
  error: Failure,
  id: "google-admin::chromeos::change-status",
  input: Schema.Struct({
    account,
    action: Schema.Literals(["DISABLE", "REENABLE", "DEPROVISION"]),
    deprovision_reason: Schema.optionalKey(
      Schema.Literals([
        "SAME_MODEL_REPLACEMENT",
        "UPGRADE",
        "DOMAIN_MOVE",
        "SERVICE_EXPIRATION",
        "OTHER",
        "DIFFERENT_MODEL_REPLACEMENT",
        "RETIRING_DEVICE",
        "UPGRADE_TRANSFER",
        "NOT_REQUIRED",
        "REPAIR_CENTER",
      ]).annotate({ description: "Needed with DEPROVISION." })
    ),
    devices: DeviceIds,
  }).check(
    Schema.makeFilter(
      (given) =>
        given.action !== "DEPROVISION" ||
        given.deprovision_reason !== undefined ||
        "Google needs a deprovision_reason to deprovision."
    )
  ),
  output: Schema.Struct({
    results: Schema.Array(
      Schema.Struct({
        device: Schema.String,
        error: Schema.NullOr(Schema.String),
        succeeded: Schema.Boolean,
      })
    ),
  }),
});

export const countChromeOs = defineFunction({
  ...reads,
  description:
    "Counts the ChromeOS devices matching a device search, or under one org unit.",
  error: Failure,
  id: "google-admin::chromeos::count",
  input: Schema.Struct({
    account,
    filter: Schema.optionalKey(Schema.String),
    include_child_org_units: Schema.optionalKey(Schema.Boolean),
    org_unit: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({ count: Schema.Int }),
});

export const BASE = `${CUSTOMER}/devices/chromeos`;
// Fields a person reads; Google's FULL projection adds reports of every boot and CPU sample.
const BASIC = "BASIC";

const BatchAnswer = Schema.Struct({
  changeChromeOsDeviceStatusResults: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        deviceId: Schema.String,
        error: Schema.optionalKey(Schema.Struct({ message: optional })),
      })
    )
  ),
});

export const chromeos = serve(
  implement(listChromeOs, (input) =>
    ask(
      {
        account: input.account,
        path: BASE,
        query: {
          includeChildOrgunits: input.include_child_org_units,
          maxResults: input.limit,
          orderBy: input.order_by,
          orgUnitPath: input.org_unit,
          pageToken: input.page_token,
          projection: BASIC,
          query: input.query,
        },
      },
      Schema.Struct({
        chromeosdevices: Schema.optionalKey(Schema.Array(ChromeOsDevice)),
        nextPageToken: optional,
      })
    ).pipe(
      Effect.flatMap((answer) =>
        listed("devices", answer.chromeosdevices, answer.nextPageToken)
      )
    )
  ),
  implement(getChromeOs, (input) =>
    ask(
      {
        account: input.account,
        params: { device: input.device },
        path: `${BASE}/{device}`,
        query: { projection: BASIC },
      },
      ChromeOsDevice
    )
  ),
  implement(updateChromeOs, (input) =>
    ask(
      {
        account: input.account,
        body: input.changes,
        method: "PATCH",
        params: { device: input.device },
        path: `${BASE}/{device}`,
        query: { projection: BASIC },
      },
      ChromeOsDevice
    )
  ),
  implement(moveChromeOs, (input) =>
    act({
      account: input.account,
      body: { deviceIds: input.devices },
      path: `${BASE}/moveDevicesToOu`,
      query: { orgUnitPath: input.org_unit },
    })
  ),
  implement(changeChromeOsStatus, (input) =>
    ask(
      {
        account: input.account,
        body: {
          changeChromeOsDeviceStatusAction: `CHANGE_CHROME_OS_DEVICE_STATUS_ACTION_${input.action}`,
          deviceIds: input.devices,
          ...(input.deprovision_reason === undefined
            ? {}
            : {
                deprovisionReason: `DEPROVISION_REASON_${input.deprovision_reason}`,
              }),
        },
        method: "POST",
        path: `${BASE}:batchChangeStatus`,
      },
      BatchAnswer
    ).pipe(
      Effect.map((answer) => ({
        results: (answer.changeChromeOsDeviceStatusResults ?? []).map(
          (each) => ({
            device: each.deviceId,
            error:
              each.error === undefined
                ? null
                : (each.error.message ?? "failed"),
            succeeded: each.error === undefined,
          })
        ),
      }))
    )
  ),
  implement(countChromeOs, (input) =>
    ask(
      {
        account: input.account,
        path: `${BASE}:countChromeOsDevices`,
        query: {
          filter: input.filter,
          includeChildOrgunits: input.include_child_org_units,
          orgUnitPath: input.org_unit,
        },
      },
      // An int64, which Google sends as text.
      Schema.Struct({
        count: Schema.optionalKey(
          Schema.NumberFromString.check(Schema.isInt())
        ),
      })
    ).pipe(Effect.map((answer) => ({ count: answer.count ?? 0 })))
  )
);
