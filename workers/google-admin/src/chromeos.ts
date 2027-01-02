// ChromeOS devices: read, annotate, move, disable or deprovision them, and count them.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/chromeosdevices and …/customer.devices.chromeos
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { refusing, requirePersonApproval } from "person-approval";
import { describeContract } from "person-approval/contract";

import {
  administers,
  asks,
  Before,
  changesSomething,
  HANDS_BACK,
  never,
  now,
  showsWhole,
} from "./asks.ts";
import {
  changeStatusLine,
  moveChromeOsLine,
  updateChromeOsLine,
} from "./lines/devices.ts";
import { refusedLine } from "./lines/said.ts";
import { OrgUnitPlace } from "./org-units.ts";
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
import { asRead, replaced } from "./there.ts";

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
export const SerialNumber = now(
  "The device's serial number: serialNumber in google-admin::chromeos::get,"
);
const DeviceNow = Schema.Struct({
  id: DeviceId,
  serial_number_now: SerialNumber,
});
const Devices = Schema.Array(DeviceNow).check(Schema.isBetweenLength(1, 50));
/** What Google takes in these lists; nobody has to approve them, so an id will do. */
const OneOrgUnit = Schema.String.annotate({
  description: "An org unit's full path, such as /Sales, or its id.",
});
const Annotations = {
  annotatedAssetId: optional,
  annotatedLocation: optional,
  annotatedUser: optional,
  notes: optional,
};

export const listChromeOs = defineFunction({
  title: "List Chromebooks",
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
    org_unit: Schema.optionalKey(OneOrgUnit),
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
  title: "Show a Chromebook",
  ...reads,
  description: "Reads one ChromeOS device.",
  error: Failure,
  id: "google-admin::chromeos::get",
  input: Schema.Struct({ account, device: DeviceId }),
  output: ChromeOsDevice,
});

export const updateChromeOs = defineFunction({
  title: "Change a Chromebook's details",
  ...asks(
    "google-admin::chromeos::update",
    `Changes a ChromeOS device's annotations (user, location, asset id, notes) or moves it to an org unit, whose policies then apply. ${HANDS_BACK}`
  ),
  input: Schema.Struct({
    account,
    changes: Schema.Struct({
      ...Annotations,
      orgUnitPath: Schema.optionalKey(OrgUnitPlace),
    }),
    device: DeviceId,
    serial_number_now: SerialNumber,
  }).check(
    showsWhole(updateChromeOsLine),
    changesSomething(({ changes }) => changes)
  ),
  output: Schema.Struct({ ...ChromeOsDevice.fields, before: Before }),
});
export const describeUpdateChromeOs = describeContract(updateChromeOs);

export const moveChromeOs = defineFunction({
  title: "Move Chromebooks to another unit",
  ...asks(
    "google-admin::chromeos::move",
    "Moves ChromeOS devices into one org unit, whose policies then apply. The person reads every serial number, so as many go in one call as fit in their line."
  ),
  input: Schema.Struct({
    account,
    devices: Devices,
    org_unit: OrgUnitPlace,
  }).check(showsWhole(moveChromeOsLine)),
  output: Done,
});
export const describeMoveChromeOs = describeContract(moveChromeOs);

export const changeChromeOsStatus = defineFunction({
  title: "Disable or enable Chromebooks",
  ...asks(
    "google-admin::chromeos::change-status",
    "Disables ChromeOS devices, such as lost ones, or enables them again, which uses a licence each. A disabled device goes on using its licence, and without forced re-enrollment disabling can fail. The person reads every serial number, so as many go in one call as fit in their line. Deprovisioning is not among them: google-admin::chromeos::deprovision says why."
  ),
  input: Schema.Struct({
    account,
    action: Schema.Literals(["DISABLE", "REENABLE"]),
    devices: Devices,
  }).check(showsWhole(changeStatusLine)),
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
export const describeChangeChromeOsStatus =
  describeContract(changeChromeOsStatus);

export const deprovisionChromeOs = defineFunction({
  title: "Stop managing a Chromebook",
  ...administers("google-admin::chromeos::deprovision", {
    capability:
      "deprovisioning a device, which has to be wiped before it can be managed again",
    does: "Deprovisions ChromeOS devices, so that the Workspace no longer manages them.",
    instead: "Devices > Chrome > Devices > Deprovision",
  }),
  input: Schema.Struct({
    account,
    deprovision_reason: Schema.Literals([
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
    ]),
    devices: Devices,
  }),
  output: Done,
});
export const describeDeprovisionChromeOs =
  describeContract(deprovisionChromeOs);

export const countChromeOs = defineFunction({
  title: "Count Chromebooks",
  ...reads,
  description:
    "Counts the ChromeOS devices matching a device search, or under one org unit.",
  error: Failure,
  id: "google-admin::chromeos::count",
  input: Schema.Struct({
    account,
    filter: Schema.optionalKey(Schema.String),
    include_child_org_units: Schema.optionalKey(Schema.Boolean),
    org_unit: Schema.optionalKey(OneOrgUnit),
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

const one = (device: string) => ({
  params: { device },
  path: `${BASE}/{device}`,
  query: { projection: BASIC },
});

/** The device a call names, by the serial number the person read. */
export const theDevice = (
  who: string | undefined,
  { id, serial_number_now }: typeof DeviceNow.Type
) =>
  asRead(
    "device",
    { account: who, ...one(id) },
    ChromeOsDevice,
    ({ deviceId, serialNumber }) =>
      deviceId === id && (serialNumber ?? null) === serial_number_now
  );

/** The ids of the devices a call names, each looked at first. */
const theDevices = Effect.fnUntraced(function* theDevices({
  account: who,
  devices,
}: {
  readonly account?: string | undefined;
  readonly devices: readonly (typeof DeviceNow.Type)[];
}) {
  for (const device of devices) {
    yield* theDevice(who, device);
  }
  return devices.map(({ id }) => id);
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
    Effect.gen(function* update() {
      yield* requirePersonApproval(updateChromeOs);
      yield* takesAll(updateChromeOs, input);
      const { raw } = yield* theDevice(input.account, {
        id: input.device,
        serial_number_now: input.serial_number_now,
      });
      const updated = yield* ask(
        {
          account: input.account,
          body: input.changes,
          method: "PATCH",
          ...one(input.device),
        },
        ChromeOsDevice
      );
      return { ...updated, before: replaced(raw, Object.keys(input.changes)) };
    })
  ),
  implement(moveChromeOs, (input) =>
    Effect.gen(function* move() {
      yield* requirePersonApproval(moveChromeOs);
      yield* takesAll(moveChromeOs, input);
      const deviceIds = yield* theDevices(input);
      return yield* act({
        account: input.account,
        body: { deviceIds },
        path: `${BASE}/moveDevicesToOu`,
        query: { orgUnitPath: input.org_unit },
      });
    })
  ),
  implement(changeChromeOsStatus, (input) =>
    Effect.gen(function* change() {
      yield* requirePersonApproval(changeChromeOsStatus);
      yield* takesAll(changeChromeOsStatus, input);
      const deviceIds = yield* theDevices(input);
      const answer = yield* ask(
        {
          account: input.account,
          body: {
            changeChromeOsDeviceStatusAction: `CHANGE_CHROME_OS_DEVICE_STATUS_ACTION_${input.action}`,
            deviceIds,
          },
          method: "POST",
          path: `${BASE}:batchChangeStatus`,
        },
        BatchAnswer
      );
      return {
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
      };
    })
  ),
  implement(
    deprovisionChromeOs,
    refusing(deprovisionChromeOs, () => never(deprovisionChromeOs))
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
  ),
  describing(describeUpdateChromeOs, updateChromeOsLine),
  describing(describeMoveChromeOs, moveChromeOsLine),
  describing(describeChangeChromeOsStatus, changeStatusLine),
  describing(
    describeDeprovisionChromeOs,
    refusedLine("Stop managing ChromeOS devices")
  )
);
