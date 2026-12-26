// The lines about ChromeOS and mobile devices, printers and print servers.
import { addressSaid, whole } from "../words.ts";
import { either, ending, exact, lineOf, named, said, text } from "./said.ts";

interface ChromeOsNow {
  readonly id: string;
  readonly serial_number_now: string | null;
}

/** A ChromeOS device by its serial number, which is on it; by Google's id when it has none. */
const device = ({ id, serial_number_now }: ChromeOsNow) =>
  serial_number_now === null
    ? `${whole(id)} (no serial number)`
    : whole(serial_number_now);

const devicesSaid = (devices: readonly ChromeOsNow[]) =>
  `${devices.length === 1 ? "the ChromeOS device" : `${devices.length} ChromeOS devices:`} ${devices.map(device).join(", ")}`;

export const updateChromeOsLine = lineOf(
  (
    {
      changes,
      device: id,
      serial_number_now,
    }: {
      readonly account?: string | undefined;
      readonly changes: {
        readonly annotatedAssetId?: string;
        readonly annotatedLocation?: string;
        readonly annotatedUser?: string;
        readonly notes?: string;
        readonly orgUnitPath?: string;
      };
      readonly device: string;
      readonly serial_number_now: string | null;
    },
    most
  ) =>
    `Change ${devicesSaid([{ id, serial_number_now }])}: ${said(
      {
        annotatedAssetId: exact("asset id"),
        annotatedLocation: text("place"),
        annotatedUser: exact("its user"),
        notes: text("notes"),
        orgUnitPath: (path: string) =>
          `into the org unit ${whole(path)}, with its policies`,
      },
      changes,
      most
    )}`
);

interface OnDevices {
  readonly account?: string | undefined;
  readonly devices: readonly ChromeOsNow[];
}

export const moveChromeOsLine = lineOf(
  ({ devices, org_unit }: OnDevices & { readonly org_unit: string }) =>
    `Move ${devicesSaid(devices)} into the org unit ${whole(org_unit)}: its policies then apply`
);

export const changeStatusLine = lineOf(
  ({
    action,
    devices,
  }: OnDevices & { readonly action: "DISABLE" | "REENABLE" }) =>
    action === "DISABLE"
      ? `DISABLE ${devicesSaid(devices)}: nobody can use them until they are enabled again, if forced re-enrollment is on; without it that can fail`
      : `Enable ${devicesSaid(devices)} again: each uses a licence`
);

export const issueCommandLine = lineOf(
  ({
    command,
    delay_seconds = 0,
    device: id,
    serial_number_now,
    volume = 0,
  }: {
    readonly account?: string | undefined;
    readonly command: "FETCH_CRD_AVAILABILITY_INFO" | "REBOOT" | "SET_VOLUME";
    readonly delay_seconds?: number | undefined;
    readonly device: string;
    readonly serial_number_now: string | null;
    readonly volume?: number | undefined;
  }) => {
    const which = devicesSaid([{ id, serial_number_now }]);
    const does = {
      FETCH_CRD_AVAILABILITY_INFO: `Ask ${which} whether remote desktop could be started on it, without starting it`,
      REBOOT: `RESTART ${which}, ${delay_seconds === 0 ? "at once" : `${delay_seconds} seconds later if somebody is signed in, else at once`}: what is not saved is lost`,
      SET_VOLUME: `Set the volume of ${which} to ${volume} of 100`,
    };
    return does[command];
  }
);

interface MobileNow {
  readonly account?: string | undefined;
  readonly device: string;
  readonly model_now: string | null;
  readonly users_now: readonly string[];
}

const mobile = (
  {
    device: id,
    model_now,
    users_now,
  }: Pick<MobileNow, "device" | "model_now" | "users_now">,
  what = "the mobile device"
) =>
  `${what} ${named(model_now)} (${ending(id)}) of ${users_now.length === 0 ? "nobody Google names" : users_now.map(whole).join(" and ")}`;

export const actOnMobileLine = lineOf(
  ({
    action,
    ...on
  }: MobileNow & {
    readonly action:
      | "approve"
      | "block"
      | "cancel_remote_wipe_then_activate"
      | "cancel_remote_wipe_then_block";
  }) => {
    const does = {
      approve: `Let ${mobile(on)} use the Workspace's data`,
      block: `BLOCK ${mobile(on)}: it no longer gets the Workspace's data`,
      cancel_remote_wipe_then_activate: `Stop the wipe of ${mobile(on)} that has not happened yet, and let it use the Workspace's data`,
      cancel_remote_wipe_then_block: `Stop the wipe of ${mobile(on)} that has not happened yet, and BLOCK it`,
    };
    return does[action];
  }
);

// https://knowledge.workspace.google.com/admin/devices/approve-block-unblock-or-delete-a-managed-device
export const deleteMobileLine = lineOf((on: MobileNow, _most, isAmple) =>
  isAmple
    ? `Take ${mobile(on)} off the list: the work data on it STAYS, no more comes until a new sign-in. On some iPhones the work account, its data and apps are DELETED`
    : `Take ${mobile(on, "the device")} off the list: its data STAYS, no more until a new sign-in; some iPhones LOSE work account, data, apps`
);

// https://knowledge.workspace.google.com/admin/devices/wipe-corporate-data-from-a-device
export const wipeMobileLine = lineOf(
  (
    {
      last_sync_now,
      what,
      ...on
    }: MobileNow & {
      readonly last_sync_now: string | null;
      readonly what: "device" | "work_account";
    },
    _most,
    isAmple
  ) => {
    const which = `${mobile(on)}, last seen ${last_sync_now === null ? "never, for all Google says" : whole(last_sync_now)}`;
    if (what === "device") {
      return `WIPE ${which}: ERASES EVERYTHING ON IT, PERSONAL TOO, for good`;
    }
    return isAmple
      ? `Wipe the work account off ${which}. If it is the company's or set up for work only, that ERASES EVERYTHING ON IT, PERSONAL TOO, for good`
      : `Wipe the work account off ${which}: if company-owned or work-only, it ERASES ALL, PERSONAL TOO, for good`;
  }
);

interface Printing {
  readonly description?: string;
  readonly displayName?: string;
  readonly makeAndModel?: string;
  readonly org_unit?: string;
  readonly uri?: string;
  readonly useDriverlessConfig?: boolean;
}

const printingSaid = (given: Printing, most: number) =>
  said(
    {
      displayName: whole,
      uri: (uri: string, room) => `at ${addressSaid(uri, room)}`,
      makeAndModel: exact("model"),
      useDriverlessConfig: either("without a driver", "with a driver"),
      org_unit: exact("for the org unit"),
      description: text("description"),
    },
    given,
    most
  );

/** The lines of printers and of print servers, which differ in one word. */
const printingLines = (one: string, many: string) => ({
  change: (
    id: string,
    name_now: string | null,
    changes: Printing,
    most: number
  ) =>
    `Change ${one} ${named(name_now)} (${whole(id)}) for everyone who prints to it: ${printingSaid(changes, most)}`,
  create: (given: readonly Printing[], most: number) =>
    `Add ${given.length === 1 ? one : `${given.length} ${many}`}: ${given.map((each) => printingSaid(each, most)).join("; ")}. People's documents go to ${given.length === 1 ? "that address" : "those addresses"}`,
  delete: (
    given: readonly { readonly id: string; readonly name_now: string | null }[]
  ) =>
    `DELETE ${given.length === 1 ? one : `${given.length} ${many}`} ${given.map(({ id, name_now }) => `${named(name_now)} (${whole(id)})`).join(", ")} for good, for everyone who prints to ${given.length === 1 ? "it" : "them"}`,
});

export const printerLines = printingLines("the printer", "printers");
export const printServerLines = printingLines(
  "the print server",
  "print servers"
);
