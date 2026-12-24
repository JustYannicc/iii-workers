// The lines about groups and who is in them.
import { whole } from "../words.ts";
import { exact, joined, lineOf, named, said, text } from "./said.ts";

interface OnGroup {
  readonly account?: string | undefined;
  readonly group: string;
  readonly group_name_now: string | null;
}

const groupCalled = ({
  group,
  group_name_now,
}: Pick<OnGroup, "group" | "group_name_now">) =>
  `the group ${whole(group)} (${named(group_name_now)})`;

const DETAILS = { description: text("description"), name: exact("name") };

export const createGroupLine = lineOf(
  (
    {
      account: _account,
      email,
      ...details
    }: {
      readonly account?: string | undefined;
      readonly description?: string;
      readonly email: string;
      readonly name?: string;
    },
    most
  ) => {
    const more = said(DETAILS, details, most);
    return `Make the group ${whole(email)}${more === "" ? "" : `, ${more}`}`;
  }
);

export const updateGroupLine = lineOf(
  (
    {
      account: _account,
      group,
      group_name_now,
      ...changes
    }: OnGroup & {
      readonly description?: string;
      readonly email?: string;
      readonly name?: string;
    },
    most
  ) =>
    `Change ${groupCalled({ group, group_name_now })} for everyone in it: ${said({ email: (address: string) => `new address ${whole(address)} (Google does not say if mail to the old one still arrives)`, ...DETAILS }, changes, most)}`
);

export const deleteGroupLine = lineOf(
  ({
    direct_members_now,
    ...group
  }: OnGroup & { readonly direct_members_now: number }) =>
    `DELETE ${groupCalled(group)} for good, direct members: ${direct_members_now}. It cannot be brought back, mail to it is not delivered, and its members lose whatever was shared with it`
);

export const addGroupAliasLine = lineOf(
  ({ alias, ...group }: OnGroup & { readonly alias: string }) =>
    `Give ${groupCalled(group)} the address ${whole(alias)} too: mail to it reaches the group`
);

export const removeGroupAliasLine = lineOf(
  ({ alias, ...group }: OnGroup & { readonly alias: string }) =>
    `Take the address ${whole(alias)} from ${groupCalled(group)}: mail to it no longer reaches the group`
);

const ROLE = {
  MANAGER: "a MANAGER, who can do all but name owners or delete it",
  MEMBER: "a member",
  OWNER: "an OWNER, who can do anything with it",
} as const;
type Role = keyof typeof ROLE;

// https://developers.google.com/workspace/admin/directory/reference/rest/v1/members
const MAIL = {
  ALL_MAIL: "gets every mail",
  DAILY: "gets one summary a day",
  DIGEST: "gets mails in bundles of 25",
  DISABLED: "is unsubscribed from its mail",
  NONE: "gets no mail",
} as const;
type Mail = keyof typeof MAIL;

const KIND = {
  group: "everyone in the group ",
  outside: "someone OUTSIDE the Workspace, or whom Google does not show, ",
  user: "",
} as const;
export type MemberKind = keyof typeof KIND;

const memberCalled = (member: string, kind: MemberKind, isAmple = true) =>
  `${kind === "outside" && !isAmple ? "someone OUTSIDE, or not shown by Google, " : KIND[kind]}${whole(member)}`;

export const addMemberLine = lineOf(
  (
    {
      delivery_settings,
      member,
      member_kind,
      role = "MEMBER",
      ...group
    }: OnGroup & {
      readonly delivery_settings?: Mail | undefined;
      readonly member: string;
      readonly member_kind: MemberKind;
      readonly role?: Role | undefined;
    },
    _most,
    isAmple
  ) =>
    `Add ${memberCalled(member, member_kind, isAmple)} to ${groupCalled(group)} as ${ROLE[role]}${delivery_settings === undefined ? "" : `, ${MAIL[delivery_settings]}`}: they get what is shared with it`
);

interface OnMember extends OnGroup {
  readonly member: string;
  readonly member_kind: MemberKind;
  readonly role_now: Role;
}

export const updateMemberLine = lineOf(
  ({
    delivery_settings,
    member,
    member_kind,
    role,
    role_now,
    ...group
  }: OnMember & {
    readonly delivery_settings?: Mail | undefined;
    readonly role?: Role | undefined;
  }) => {
    const changes = joined([
      role && `becomes ${ROLE[role]}`,
      delivery_settings && MAIL[delivery_settings],
    ]);
    return `In ${groupCalled(group)}, ${memberCalled(member, member_kind)} (${role_now.toLowerCase()} now) ${changes}`;
  }
);

// https://knowledge.workspace.google.com/admin/groups/remove-or-ban-users-from-a-group
export const removeMemberLine = lineOf(
  ({ member, member_kind, role_now, ...group }: OnMember, _most, isAmple) =>
    `Take ${memberCalled(member, member_kind)} (${role_now.toLowerCase()} now) out of ${groupCalled(group)}: they lose its mail and ${isAmple ? "what is shared with it" : "shares"}`
);
