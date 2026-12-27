// The lines about the Workspace's shape: org units, its own fields, buildings, rooms and features.
import { quoted, whole } from "../words.ts";
import {
  either,
  exact,
  joined,
  lineOf,
  named,
  newSaid,
  said,
  text,
} from "./said.ts";

interface Account {
  readonly account?: string | undefined;
}

interface PostalAddress {
  readonly addressLine1?: string;
  readonly addressLine2?: string;
  readonly addressLine3?: string;
  readonly contactName?: string;
  readonly countryCode?: string;
  readonly locality?: string;
  readonly organizationName?: string;
  readonly postalCode?: string;
  readonly region?: string;
}

const plain = (value: string) => whole(value);

export const updateCustomerLine = lineOf(
  (
    {
      changes,
      contact_now = null,
      domain_now,
    }: Account & {
      readonly changes: {
        readonly alternateEmail?: string;
        readonly language?: string;
        readonly phoneNumber?: string;
        readonly postalAddress?: PostalAddress;
      };
      readonly contact_now?: string | null | undefined;
      readonly domain_now: string | null;
    },
    most,
    isAmple
  ) =>
    `Change the organization ${named(domain_now)}: ${said(
      {
        alternateEmail: (address: string) => {
          const which = `from ${contact_now === null ? "none" : whole(contact_now)} to ${whole(address)}`;
          return isAmple
            ? `the CONTACT ADDRESS OF THE WHOLE WORKSPACE, where bills and Support's messages go, ${which}; Google may ask for it to prove who runs the organization`
            : `CONTACT ADDRESS OF THE WHOLE WORKSPACE (bills, Support's messages, proof of who runs it) ${which}`;
        },
        phoneNumber: exact("phone"),
        language: exact("language"),
        postalAddress: (address: PostalAddress) =>
          `address: ${said(
            {
              organizationName: plain,
              contactName: exact("contact"),
              addressLine1: exact("line 1"),
              addressLine2: exact("line 2"),
              addressLine3: exact("line 3"),
              postalCode: exact("code"),
              locality: exact("town"),
              region: exact("region"),
              countryCode: exact("country"),
            },
            address,
            most
          )}`,
      },
      changes,
      most
    )}`
);

export const createOrgUnitLine = lineOf(
  (
    {
      description,
      name,
      parent,
    }: Account & {
      readonly description?: string | undefined;
      readonly name: string;
      readonly parent: string;
    },
    most
  ) =>
    `Make the org unit ${whole(name)} under ${whole(parent)}, empty${description === undefined ? "" : `, description ${quoted(description, most)}`}`
);

export const updateOrgUnitLine = lineOf(
  (
    {
      account: _account,
      org_unit,
      ...changes
    }: Account & {
      readonly description?: string;
      readonly name?: string;
      readonly org_unit: string;
    },
    most
  ) =>
    `Change the org unit ${whole(org_unit)}: ${said({ name: exact("new name"), description: text("description") }, changes, most)}`
);

export const deleteOrgUnitLine = lineOf(
  ({ org_unit }: Account & { readonly org_unit: string }) =>
    `DELETE the empty org unit ${whole(org_unit)} for good. Google does not say what becomes of the settings made for it. If new shared drives are made there, nobody can make any then`
);

interface Field {
  readonly displayName?: string;
  readonly fieldName: string;
  readonly fieldType: string;
  readonly indexed?: boolean;
  readonly multiValued?: boolean;
  readonly numericIndexingSpec?: {
    readonly maxValue?: number;
    readonly minValue?: number;
  };
  readonly readAccessType: "ADMINS_AND_SELF" | "ALL_DOMAIN_USERS";
}

const READERS = {
  ADMINS_AND_SELF: "read by admins and the person",
  ALL_DOMAIN_USERS: "read by EVERYONE",
} as const;

/** Google makes a field searchable unless told. */
const fieldSaid = ({ indexed = true, ...field }: Field, most: number) =>
  said(
    {
      fieldName: whole,
      fieldType: (type: string) => type,
      displayName: text("shown as", whole),
      readAccessType: (readers: Field["readAccessType"]) => READERS[readers],
      multiValued: either("several values", "one value"),
      indexed: either("searchable", "not searchable"),
      numericIndexingSpec: ({ maxValue, minValue }) =>
        joined([
          "searched as a number",
          minValue === undefined ? undefined : `from ${minValue}`,
          maxValue === undefined ? undefined : `to ${maxValue}`,
        ]),
    },
    { ...field, indexed },
    most
  );

export const createSchemaLine = lineOf(
  (
    {
      display_name,
      fields,
      name,
    }: Account & {
      readonly display_name?: string | undefined;
      readonly fields: readonly Field[];
      readonly name: string;
    },
    most
  ) =>
    `Give every user new fields, empty at first, as ${whole(name)}${display_name === undefined ? "" : ` (${quoted(display_name, most, whole)})`}: ${fields.map((field) => fieldSaid(field, most)).join("; ")}`
);

interface Address {
  readonly addressLines?: readonly string[];
  readonly administrativeArea?: string;
  readonly languageCode?: string;
  readonly locality?: string;
  readonly postalCode?: string;
  readonly regionCode: string;
  readonly sublocality?: string;
}

/** What a list the call gives leaves out of the one there is, and what follows. */
const goes = (what: string, gone: readonly string[], then = "") =>
  gone.length === 0 ? "" : `; ${what} ${gone.map(whole).join(", ")}${then}`;

const addressSaid = (address: Address) =>
  `address ${said(
    {
      addressLines: (lines: readonly string[]) => lines.map(whole).join(", "),
      sublocality: plain,
      postalCode: plain,
      locality: plain,
      administrativeArea: plain,
      regionCode: plain,
      languageCode: exact("in the language"),
    },
    address,
    0
  )}`;

interface BuildingFields {
  readonly address?: Address;
  readonly buildingName?: string;
  readonly coordinates?: {
    readonly latitude: number;
    readonly longitude: number;
  };
  readonly description?: string;
  readonly floorNames?: readonly string[];
}

export type Source =
  | "CLIENT_SPECIFIED"
  | "RESOLVED_FROM_ADDRESS"
  | "SOURCE_UNSPECIFIED";
/**
 * Where Google takes a building's coordinates from, its own choice included; undefined when they
 * are not touched.
 * https://developers.google.com/workspace/admin/directory/reference/rest/v1/CoordinatesSource
 */
export const placedBy = (
  {
    address,
    coordinates,
  }: { readonly address?: unknown; readonly coordinates?: unknown },
  source: Source | undefined
) => {
  if (source !== undefined && source !== "SOURCE_UNSPECIFIED") {
    return source;
  }
  if (address !== undefined) {
    return "RESOLVED_FROM_ADDRESS" as const;
  }
  return coordinates === undefined ? undefined : ("CLIENT_SPECIFIED" as const);
};

const buildingSaid = (
  building: BuildingFields,
  source: Source | undefined,
  most: number,
  floorsNew?: readonly string[]
) =>
  `${said(
    {
      buildingName: exact("name"),
      floorNames: (floors: readonly string[]) =>
        `floors${floorsNew === undefined ? ` ${floors.map(whole).join(", ")}` : `: ${newSaid(floors.map(whole), floorsNew.map(whole))}`}`,
      address: addressSaid,
      coordinates: ({ latitude, longitude }) => `at ${latitude}, ${longitude}`,
      description: text("description"),
    },
    building,
    most
  )}${placedBy(building, source) === "RESOLVED_FROM_ADDRESS" ? ", placed where its address is" : ""}`;

export const createBuildingLine = lineOf(
  (
    {
      building: { buildingId, ...building },
      coordinates_source,
    }: Account & {
      readonly building: BuildingFields & { readonly buildingId: string };
      readonly coordinates_source?: Source | undefined;
    },
    most
  ) =>
    `Add the building ${whole(buildingId)}, for everyone who books rooms: ${buildingSaid(building, coordinates_source, most)}`
);

interface OnBuilding extends Account {
  readonly building: string;
  readonly building_name_now: string | null;
}

export const updateBuildingLine = lineOf(
  (
    {
      address_lines_gone = [],
      building,
      building_name_now,
      changes,
      coordinates_source,
      floors_gone = [],
      floors_new,
    }: OnBuilding & {
      readonly address_lines_gone?: readonly string[] | undefined;
      readonly changes: BuildingFields;
      readonly coordinates_source?: Source | undefined;
      readonly floors_gone?: readonly string[] | undefined;
      readonly floors_new?: readonly string[] | undefined;
    },
    most
  ) =>
    `Change the building ${named(building_name_now)} (${whole(building)}): ${buildingSaid(changes, coordinates_source, most, floors_new)}${goes("TAKES AWAY the floors", floors_gone, ", and Google does not say what becomes of rooms there")}${goes("TAKES AWAY the address lines", address_lines_gone)}`
);

export const deleteBuildingLine = lineOf(
  ({ building, building_name_now }: OnBuilding) =>
    `DELETE the building ${named(building_name_now)} (${whole(building)}) for good. Google does not say what becomes of its rooms`
);

interface RoomFields {
  readonly buildingId?: string;
  readonly capacity?: number;
  readonly featureInstances?: readonly {
    readonly feature: { readonly name: string };
  }[];
  readonly floorName?: string;
  readonly floorSection?: string;
  readonly resourceCategory?: "CATEGORY_UNKNOWN" | "CONFERENCE_ROOM" | "OTHER";
  readonly resourceDescription?: string;
  readonly resourceName?: string;
  readonly resourceType?: string;
  readonly userVisibleDescription?: string;
}

const CATEGORY = {
  CATEGORY_UNKNOWN: "of no kind",
  CONFERENCE_ROOM: "a meeting room",
  OTHER: "no meeting room",
} as const;

const roomSaid = (
  room: RoomFields,
  most: number,
  featuresNew?: readonly string[]
) =>
  said(
    {
      resourceName: exact("name"),
      resourceCategory: (category: keyof typeof CATEGORY) => CATEGORY[category],
      resourceType: exact("type"),
      capacity: (people: number) => `for ${people} people`,
      buildingId: exact("in the building"),
      floorName: exact("floor"),
      floorSection: exact("section"),
      featureInstances: (all) => {
        const names = all.map(({ feature }) => whole(feature.name));
        if (featuresNew !== undefined) {
          return `features: ${newSaid(names, featuresNew.map(whole))}`;
        }
        return names.length === 0 ? "no features" : `has ${names.join(", ")}`;
      },
      userVisibleDescription: text("description"),
      resourceDescription: text("description for admins"),
    },
    room,
    most
  );

export const createRoomLine = lineOf(
  (
    {
      resource: { resourceId, ...room },
    }: Account & {
      readonly resource: RoomFields & { readonly resourceId: string };
    },
    most
  ) =>
    `Add ${whole(resourceId)} to what everyone can book: ${roomSaid(room, most)}`
);

interface OnRoom extends Account {
  readonly resource: string;
  readonly resource_name_now: string | null;
}

export const updateRoomLine = lineOf(
  (
    {
      changes,
      features_gone = [],
      features_new,
      resource,
      resource_name_now,
    }: OnRoom & {
      readonly changes: RoomFields;
      readonly features_gone?: readonly string[] | undefined;
      readonly features_new?: readonly string[] | undefined;
    },
    most
  ) =>
    `Change ${named(resource_name_now)} (${whole(resource)}), which everyone can book: ${roomSaid(changes, most, features_new)}${goes("no longer has", features_gone)}`
);

export const deleteRoomLine = lineOf(
  ({ resource, resource_name_now }: OnRoom) =>
    `DELETE ${named(resource_name_now)} (${whole(resource)}), which everyone can book, for good. Google does not say what becomes of its bookings`
);

export const createFeatureLine = lineOf(
  ({ name }: Account & { readonly name: string }) =>
    `Add ${whole(name)} to what rooms can have`
);

export const renameFeatureLine = lineOf(
  ({
    feature,
    name,
  }: Account & { readonly feature: string; readonly name: string }) =>
    `Rename ${whole(feature)}, which rooms can have, to ${whole(name)}, in every room that has it`
);

export const deleteFeatureLine = lineOf(
  ({ feature }: Account & { readonly feature: string }) =>
    `DELETE ${whole(feature)} from what rooms can have, for good. Google does not say what the rooms that have it show then`
);
