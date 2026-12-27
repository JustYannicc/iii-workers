// The lines about one person of the Workspace: their account, addresses, photo and apps.
import { Schema } from "effect";

import { partsOf } from "../custom-values.ts";
import { quoted, whole } from "../words.ts";
import {
  either,
  ending,
  exact,
  joined,
  lineOf,
  named,
  newSaid,
  said,
} from "./said.ts";

export type Admin = "admin" | "no" | "super_admin";

interface OnUser {
  readonly account?: string | undefined;
  readonly name_now: string | null;
  readonly user: string;
}

const ADMIN = { admin: "the ADMIN ", no: "", super_admin: "the SUPER ADMIN " };

/** A person by their address and name, and whether they administer the Workspace. */
const person = (
  { name_now, user }: Pick<OnUser, "name_now" | "user">,
  admin: Admin = "no"
) => `${ADMIN[admin]}${whole(user)} (${named(name_now)})`;

interface Name {
  readonly familyName: string;
  readonly givenName: string;
}

type Json = typeof Schema.Json.Type;
type CustomValues = Readonly<Record<string, Readonly<Record<string, Json>>>>;

/** What can be set on a user, but their sign-in. */
export interface UserFields {
  readonly changePasswordAtNextLogin?: boolean;
  readonly customSchemas?: CustomValues;
  readonly includeInGlobalAddressList?: boolean;
  readonly orgUnitPath?: string;
  readonly suspended?: boolean;
}

type SomeValues = Readonly<
  Record<string, Readonly<Record<string, readonly Json[]>>>
>;

const isList = Schema.is(Schema.Array(Schema.Json));
/** Free text, and nothing that finds somebody or something: an address or a link stays whole. */
const isWords = Schema.is(
  Schema.String.check(Schema.isPattern(/^(?!.*(?:@|:\/\/)).*\s/su))
);
/** One of the several values of a field, with its type; whole, since it can be an address. */
const oneSaid = (item: Json) => {
  const one = partsOf(item);
  if (one === undefined) {
    return whole(item);
  }
  const { customType, type, value } = one;
  const kind = joined([
    type,
    customType === undefined ? undefined : whole(customType),
  ]);
  return `${whole(value)}${kind === "" ? "" : ` (${kind})`}`;
};

/** A value that goes: a text of several words may be cut, where it can be seen, with its length. */
const goesSaid = (item: Json, most: number) =>
  isWords(item) ? quoted(item, most, whole) : oneSaid(item);

const valueSaid = (
  value: Json,
  added: readonly Json[] | undefined,
  isAmple: boolean
) => {
  if (value === null) {
    return " emptied";
  }
  if (!isList(value)) {
    return ` = ${whole(value)}`;
  }
  const values = value.map(oneSaid);
  if (added !== undefined) {
    return `: ${newSaid(values, added.map(oneSaid), isAmple)}`;
  }
  return values.length === 0 ? " emptied" : ` = ${values.join(", ")}`;
};

/** Each value of the Workspace's own fields, by schema and field, with what goes from it. */
const customSaid =
  (isAmple: boolean, added: SomeValues = {}, gone: SomeValues = {}) =>
  (values: CustomValues, most: number) =>
    Object.entries(values)
      .flatMap(([schema, fields]) =>
        Object.entries(fields).map(([field, value]) => {
          const goes = (gone[schema]?.[field] ?? []).map((item) =>
            goesSaid(item, most)
          );
          return `${whole(`${schema}.${field}`)}${valueSaid(value, added[schema]?.[field], isAmple)}${goes.length === 0 ? "" : ` (LOSES ${goes.join(", ")})`}`;
        })
      )
      .join(", ");

/**
 * How each field of an account that is there is said; the short wording says the same.
 * https://knowledge.workspace.google.com/admin/billing/about-automatic-licensing-for-organizational-units
 */
const fieldsSaid = (isAmple: boolean) => ({
  orgUnitPath: (path: string) =>
    `org unit ${whole(path)}${isAmple ? ", with its services and settings, and maybe another licence at another price" : ", its services, maybe another licence and price"}`,
  changePasswordAtNextLogin: isAmple
    ? either(
        "must change their password at the next sign-in",
        "need not change their password at the next sign-in"
      )
    : either("must change password", "need not change password"),
  customSchemas: customSaid(isAmple),
  includeInGlobalAddressList: either(
    "shown in the directory",
    "hidden from the directory"
  ),
  suspended: either(
    isAmple
      ? "SUSPENDED: they cannot sign in and get no new mail or invitations, and the account costs the same as before"
      : "SUSPENDED: no sign-in, no new mail, still costs",
    "no longer suspended"
  ),
});

const nameSaid = ({ familyName, givenName }: Name) =>
  `name ${whole(givenName)} ${whole(familyName)}`;

const COSTS = "may cost a licence every month; Google names no price";
const MAY_COST = "may cost money monthly, no price known";

/** Where Google puts a new account that names no org unit. */
const TOP = "/";

export const createUserLine = lineOf(
  (
    {
      user,
    }: {
      readonly account?: string | undefined;
      readonly user: UserFields & {
        readonly name: Name;
        readonly primaryEmail: string;
        readonly recoveryEmail?: string;
        readonly recoveryPhone?: string;
      };
    },
    most,
    isAmple
  ) => {
    const given = { ...user, orgUnitPath: user.orgUnitPath ?? TOP };
    if (isAmple) {
      const fields = {
        primaryEmail: whole,
        name: nameSaid,
        recoveryEmail: exact("recovery address"),
        recoveryPhone: exact("recovery phone"),
        ...fieldsSaid(isAmple),
        orgUnitPath: (path: string) =>
          `org unit ${whole(path)}, with its services and settings`,
      };
      return `Create the account ${said(fields, given, most)}; its password is the one given on the Connections page. It ${COSTS}`;
    }
    const fields = {
      primaryEmail: whole,
      name: ({ familyName, givenName }: Name) =>
        `${whole(givenName)} ${whole(familyName)}`,
      recoveryEmail: exact("recovery"),
      recoveryPhone:
        user.recoveryEmail === undefined
          ? exact("recovery")
          : (phone: string) => whole(phone),
      ...fieldsSaid(isAmple),
      changePasswordAtNextLogin: either("to be changed", "need not change"),
      orgUnitPath: (path: string) => `in ${whole(path)}`,
    };
    const { changePasswordAtNextLogin, ...others } = given;
    const password = joined([
      "password from Connections",
      changePasswordAtNextLogin === undefined
        ? undefined
        : fields.changePasswordAtNextLogin(changePasswordAtNextLogin),
    ]);
    return `Create ${said<typeof given>(fields, others, most)}; ${password}; ${MAY_COST}`;
  }
);

/**
 * What somebody loses with another name or address, said once for both, at the end.
 * https://knowledge.workspace.google.com/admin/users/impact-on-google-apps-when-changing-a-users-email-address
 */
const lossSaid = (
  {
    name,
    primaryEmail,
  }: { readonly name?: Name; readonly primaryEmail?: string },
  isAmple: boolean
) => {
  if (primaryEmail !== undefined) {
    return isAmple
      ? "; they LOSE their ChromeOS profile and what is in it, their Android work profile, some apps' data"
      : "; they LOSE ChromeOS and Android work profiles, some app data";
  }
  if (name === undefined) {
    return "";
  }
  // Another page of Google's says that nothing is lost with another name.
  return isAmple
    ? "; Google says they LOSE their ChromeOS profile and what is saved in it"
    : "; they may LOSE their ChromeOS profile's data";
};

export const updateUserLine = lineOf(
  (
    {
      admin_now,
      changes,
      values_gone = {},
      values_new,
      ...user
    }: OnUser & {
      readonly values_gone?: SomeValues | undefined;
      readonly values_new?: SomeValues | undefined;
      readonly admin_now: Admin;
      readonly changes: UserFields & {
        readonly name?: Name;
        readonly primaryEmail?: string;
      };
    },
    most,
    isAmple
  ) =>
    `Change the account of ${person(user, admin_now)}: ${said(
      {
        name: nameSaid,
        ...fieldsSaid(isAmple),
        customSchemas: customSaid(isAmple, values_new, values_gone),
        primaryEmail: (address: string) =>
          isAmple
            ? `new address ${whole(address)} to sign in with, the old one stays an alias`
            : `sign-in address ${whole(address)}, old one an alias`,
      },
      changes,
      most
    )}${lossSaid(changes, isAmple)}`
);

// https://knowledge.workspace.google.com/admin/billing/add-archived-user-licenses
// https://knowledge.workspace.google.com/admin/users/archive-former-employee-accounts
export const setArchivedLine = lineOf(
  (
    {
      admin_now,
      archived,
      ...user
    }: OnUser & { readonly admin_now: Admin; readonly archived: boolean },
    _most,
    isAmple
  ) => {
    const whose = `the account of ${person(user, admin_now)}`;
    if (archived) {
      return isAmple
        ? `ARCHIVE ${whose}: they cannot sign in and get no new mail. It takes an Archived User licence, which on a flexible plan COSTS MONEY every month from then on`
        : `ARCHIVE ${whose}: no sign-in, no new mail. Takes an archive licence: on a flexible plan it COSTS MONEY every month`;
    }
    return isAmple
      ? `Bring ${whose} back from the archive, as it was before, suspended if it was. It needs a free licence of their edition, then assigned by hand, which may cost money every month`
      : `Unarchive ${whose}, as it was before. Needs a free licence of their edition, then assigned by hand; ${MAY_COST}`;
  }
);

export const deleteUserLine = lineOf(
  (
    { admin_now, ...user }: OnUser & { readonly admin_now: Admin },
    _most,
    isAmple
  ) =>
    isAmple
      ? `DELETE the account of ${person(user, admin_now)}: they lose it at once. It can be brought back for 20 days; then its mail, files and calendars, shared ones too, are gone for good unless handed over before`
      : `DELETE the account of ${person(user, admin_now)}. Back for 20 days only; then its mail, files and calendars, shared ones too, are GONE unless handed over before`
);

export const undeleteUserLine = lineOf(
  (
    {
      admin_now,
      id,
      org_unit,
      ...user
    }: OnUser & {
      readonly admin_now: Admin | null;
      readonly id: string;
      readonly org_unit?: string | undefined;
    },
    _most,
    isAmple
  ) => {
    const which = `${person(user, admin_now ?? "no")}, no. ${ending(id)}, in ${org_unit === undefined ? "an org unit Google picks" : `the org unit ${whole(org_unit)}`}`;
    const isUntold = admin_now === null;
    return isAmple
      ? `Bring back the deleted account of ${which}, with its data and access, maybe suspended${isUntold ? "; if they were an ADMIN, Google does not say" : ""}. It needs a free licence, which may cost money every month`
      : `Restore deleted ${which}, with data and access, maybe suspended${isUntold ? ", maybe an ADMIN" : ""}. Needs a free licence, may cost money monthly`;
  }
);

export const signOutLine = lineOf(
  (user: OnUser) =>
    `Sign ${person(user)} out of every browser and device. Google says apps such as Gmail and Drive for desktop can stay signed in`
);

export const createGuestLine = lineOf(
  ({
    email,
  }: {
    readonly account?: string | undefined;
    readonly email: string;
  }) =>
    `Make ${whole(email)} a guest of the Workspace. Google invites them by email`
);

const KILO = 1024;
/** How big an image is, from its base64. */
const sized = (base64: string) => {
  const bytes = Math.floor((base64.replaceAll("=", "").length * 3) / 4);
  return bytes < KILO ? `${bytes} bytes` : `${Math.round(bytes / KILO)} KB`;
};

export const setPhotoLine = lineOf(
  ({
    data,
    mime_type,
    ...user
  }: OnUser & {
    readonly data: string;
    readonly mime_type?: string | undefined;
  }) =>
    `Give ${person(user)} another photo, which everyone sees: an image (${joined([mime_type, sized(data)])}) this line cannot show`
);

export const deletePhotoLine = lineOf(
  (user: OnUser) => `Delete the photo of ${person(user)}, for everyone`
);

export const addUserAliasLine = lineOf(
  ({ alias, ...user }: OnUser & { readonly alias: string }) =>
    `Give ${person(user)} the address ${whole(alias)} too: mail to it reaches them`
);

export const removeUserAliasLine = lineOf(
  ({ alias, ...user }: OnUser & { readonly alias: string }) =>
    `Take the address ${whole(alias)} from ${person(user)}: mail to it no longer reaches them`
);

export const deleteTokenLine = lineOf(
  (
    {
      app_now,
      client_id,
      ...user
    }: OnUser & { readonly app_now: string | null; readonly client_id: string },
    most
  ) =>
    `Take the app ${named(app_now)} (${quoted(client_id, most, whole)}) its access to the account of ${person(user)}, until they allow it again`
);

export const deleteAspLine = lineOf(
  ({
    code_id,
    password_name_now,
    ...user
  }: OnUser & {
    readonly code_id: number;
    readonly password_name_now: string | null;
  }) =>
    `Revoke the app password ${named(password_name_now)} (no. ${code_id}) of ${person(user)}: what signs in with it stops working`
);

export const invalidateCodesLine = lineOf(
  (user: OnUser) =>
    `Make every backup code of ${person(user)} stop working FOR GOOD: nobody can sign in with one again, and they need new ones`
);
