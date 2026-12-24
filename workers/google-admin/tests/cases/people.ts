// Users, their aliases, photos and sign-in security; groups and their members.
import * as admin from "../../src/contracts.ts";
import type { Case } from "./case.ts";

const D = "/admin/directory/v1";
const ada = {
  creationTime: "2024-01-02T03:04:05.000Z",
  id: "1001",
  isAdmin: false,
  isDelegatedAdmin: false,
  lastLoginTime: "2026-12-01T09:00:00.000Z",
  name: { familyName: "Lovelace", fullName: "Ada Lovelace", givenName: "Ada" },
  orgUnitPath: "/",
  primaryEmail: "ada@example.com",
  suspended: false,
};
const adaOut = {
  created_at: "2024-01-02T03:04:05.000Z",
  email: "ada@example.com",
  id: "1001",
  is_admin: false,
  is_delegated_admin: false,
  last_login_at: "2026-12-01T09:00:00.000Z",
  name: "Ada Lovelace",
  org_unit: "/",
  suspended: false,
};
const sales = {
  directMembersCount: "2",
  email: "sales@example.com",
  id: "g1",
  name: "Sales",
};
const salesOut = {
  description: null,
  direct_members: 2,
  email: "sales@example.com",
  id: "g1",
  name: "Sales",
};
const owner = {
  delivery_settings: "ALL_MAIL",
  email: "ada@example.com",
  id: "1001",
  role: "OWNER",
  status: "ACTIVE",
  type: "USER",
};
const ownerOut = {
  delivery_settings: "ALL_MAIL",
  email: "ada@example.com",
  id: "1001",
  role: "OWNER",
  status: "ACTIVE",
  type: "USER",
};

/** Where the worker looks at a user, or a group, before it changes them. */
const ADA = `GET ${D}/users/ada%40example.com`;
const SALES = `GET ${D}/groups/sales%40example.com`;
/** A group in no other one, that holds no admin role. */
const NO_ROLES = {
  [`GET ${D}/customer/my_customer/roleassignments`]: {
    kind: "admin#directory#roleAssignments",
  },
  [`GET ${D}/groups`]: { kind: "admin#directory#groups" },
};

export const people: readonly Case[] = [
  {
    answer: { users: [ada] },
    contract: admin.listUsers,
    input: { show_deleted: true },
    output: { next_page_token: null, users: [adaOut] },
    sent: {
      method: "GET",
      path: `${D}/users`,
      query: {
        customer: "my_customer",
        maxResults: "100",
        orderBy: "givenName",
        showDeleted: "true",
      },
    },
  },
  {
    answer: ada,
    contract: admin.getUser,
    input: { user: "1001" },
    output: adaOut,
    sent: { method: "GET", path: `${D}/users/1001` },
  },
  {
    answer: ada,
    contract: admin.createUser,
    input: {
      user: {
        name: { familyName: "Lovelace", givenName: "Ada" },
        primaryEmail: "ada@example.com",
      },
    },
    output: adaOut,
    sent: {
      body: {
        name: { familyName: "Lovelace", givenName: "Ada" },
        password: { $input: "user-password" },
        primaryEmail: "ada@example.com",
      },
      method: "POST",
      path: `${D}/users`,
    },
  },
  {
    answer: { ...ada, suspended: true },
    contract: admin.updateUser,
    input: {
      admin_now: "no",
      changes: { suspended: true },
      name_now: "Ada Lovelace",
      user: "ada@example.com",
    },
    output: { ...adaOut, before: { suspended: false }, suspended: true },
    there: { [ADA]: ada },
    sent: {
      body: { suspended: true },
      method: "PATCH",
      path: `${D}/users/1001`,
    },
  },
  {
    answer: ada,
    contract: admin.setArchived,
    input: {
      admin_now: "no",
      archived: true,
      name_now: "Ada Lovelace",
      user: "ada@example.com",
    },
    output: { ...adaOut, before: { archived: false } },
    there: { [ADA]: { ...ada, archived: false } },
    sent: {
      body: { archived: true },
      method: "PATCH",
      path: `${D}/users/1001`,
    },
  },
  {
    contract: admin.deleteUser,
    input: {
      admin_now: "no",
      name_now: "Ada Lovelace",
      user: "ada@example.com",
    },
    there: { [ADA]: ada },
    sent: { method: "DELETE", path: `${D}/users/1001` },
  },
  {
    contract: admin.undeleteUser,
    input: {
      admin_now: "no",
      org_unit: "/Sales",
      id: "1001",
      name_now: "Ada Lovelace",
      user: "ada@example.com",
    },
    there: { [`GET ${D}/users`]: { users: [ada] } },
    sent: {
      body: { orgUnitPath: "/Sales" },
      method: "POST",
      path: `${D}/users/1001/undelete`,
    },
  },
  {
    contract: admin.signOut,
    input: { name_now: "Ada Lovelace", user: "ada@example.com" },
    there: { [ADA]: ada },
    sent: { method: "POST", path: `${D}/users/1001/signOut` },
  },
  {
    answer: { id: "1009", primaryEmail: "guest@example.org" },
    contract: admin.createGuest,
    input: { email: "guest@example.org" },
    output: {
      created_at: null,
      email: "guest@example.org",
      id: "1009",
      is_admin: null,
      is_delegated_admin: null,
      last_login_at: null,
      name: null,
      org_unit: null,
      suspended: false,
    },
    sent: {
      body: { primaryGuestEmail: "guest@example.org" },
      method: "POST",
      path: `${D}/users:createGuest`,
    },
  },
  {
    answer: {
      aliases: [
        {
          alias: "a@example.com",
          id: "1001",
          kind: "admin#directory#alias",
          primaryEmail: "ada@example.com",
        },
      ],
    },
    contract: admin.listUserAliases,
    input: { user: "1001" },
    output: { aliases: ["a@example.com"] },
    sent: { method: "GET", path: `${D}/users/1001/aliases` },
  },
  {
    answer: {
      alias: "a@example.com",
      id: "1001",
      primaryEmail: "ada@example.com",
    },
    contract: admin.addUserAlias,
    input: {
      alias: "a@example.com",
      name_now: "Ada Lovelace",
      user: "ada@example.com",
    },
    output: { alias: "a@example.com" },
    there: { [ADA]: ada },
    sent: {
      body: { alias: "a@example.com" },
      method: "POST",
      path: `${D}/users/1001/aliases`,
    },
  },
  {
    contract: admin.removeUserAlias,
    input: {
      alias: "a@example.com",
      name_now: "Ada Lovelace",
      user: "ada@example.com",
    },
    there: { [ADA]: ada },
    sent: { method: "DELETE", path: `${D}/users/1001/aliases/a%40example.com` },
  },
  {
    answer: {
      height: 96,
      mimeType: "image/jpeg",
      photoData: "_9j_4A**",
      width: 96,
    },
    contract: admin.getPhoto,
    input: { user: "1001" },
    output: {
      data: "/9j/4A==",
      height: 96,
      mime_type: "image/jpeg",
      width: 96,
    },
    sent: { method: "GET", path: `${D}/users/1001/photos/thumbnail` },
  },
  {
    answer: { photoData: "_9j_4A==" },
    contract: admin.setPhoto,
    input: {
      data: "/9j/4A==",
      mime_type: "JPEG",
      name_now: "Ada Lovelace",
      user: "ada@example.com",
    },
    output: { data: "/9j/4A==", height: null, mime_type: null, width: null },
    there: { [ADA]: ada },
    sent: {
      body: { mimeType: "JPEG", photoData: "_9j_4A==" },
      method: "PATCH",
      path: `${D}/users/1001/photos/thumbnail`,
    },
  },
  {
    contract: admin.deletePhoto,
    input: { name_now: "Ada Lovelace", user: "ada@example.com" },
    there: { [ADA]: ada },
    sent: { method: "DELETE", path: `${D}/users/1001/photos/thumbnail` },
  },
  {
    answer: {
      items: [
        {
          clientId: "123.apps.googleusercontent.com",
          displayText: "Notes",
          scopes: ["openid"],
        },
      ],
    },
    contract: admin.listTokens,
    input: { user: "1001" },
    output: {
      tokens: [
        {
          clientId: "123.apps.googleusercontent.com",
          displayText: "Notes",
          scopes: ["openid"],
        },
      ],
    },
    sent: { method: "GET", path: `${D}/users/1001/tokens` },
  },
  {
    answer: { clientId: "123.apps.googleusercontent.com" },
    contract: admin.getToken,
    input: { client_id: "123.apps.googleusercontent.com", user: "1001" },
    output: { clientId: "123.apps.googleusercontent.com" },
    sent: {
      method: "GET",
      path: `${D}/users/1001/tokens/123.apps.googleusercontent.com`,
    },
  },
  {
    contract: admin.deleteToken,
    input: {
      app_now: "Notes",
      client_id: "123.apps.googleusercontent.com",
      name_now: "Ada Lovelace",
      user: "ada@example.com",
    },
    there: {
      [ADA]: ada,
      [`GET ${D}/users/1001/tokens/123.apps.googleusercontent.com`]: {
        clientId: "123.apps.googleusercontent.com",
        displayText: "Notes",
      },
    },
    sent: {
      method: "DELETE",
      path: `${D}/users/1001/tokens/123.apps.googleusercontent.com`,
    },
  },
  {
    answer: {
      items: [{ codeId: 7, creationTime: "1700000000000", name: "Mail app" }],
    },
    contract: admin.listAsps,
    input: { user: "1001" },
    output: {
      asps: [{ codeId: 7, creationTime: "1700000000000", name: "Mail app" }],
    },
    sent: { method: "GET", path: `${D}/users/1001/asps` },
  },
  {
    answer: { codeId: 7 },
    contract: admin.getAsp,
    input: { code_id: 7, user: "1001" },
    output: { codeId: 7 },
    sent: { method: "GET", path: `${D}/users/1001/asps/7` },
  },
  {
    contract: admin.deleteAsp,
    input: {
      code_id: 7,
      password_name_now: "Mail app",
      name_now: "Ada Lovelace",
      user: "ada@example.com",
    },
    there: {
      [ADA]: ada,
      [`GET ${D}/users/1001/asps/7`]: { codeId: 7, name: "Mail app" },
    },
    sent: { method: "DELETE", path: `${D}/users/1001/asps/7` },
  },
  {
    answer: { items: [{ userId: "1001", verificationCode: "12345678" }] },
    contract: admin.listVerificationCodes,
    input: { user: "1001" },
    output: { codes: ["12345678"] },
    sent: { method: "GET", path: `${D}/users/1001/verificationCodes` },
  },
  {
    contract: admin.invalidateVerificationCodes,
    input: { name_now: "Ada Lovelace", user: "ada@example.com" },
    there: { [ADA]: ada },
    sent: {
      method: "POST",
      path: `${D}/users/1001/verificationCodes/invalidate`,
    },
  },
  {
    answer: { groups: [sales] },
    contract: admin.listGroups,
    input: {},
    output: { groups: [salesOut], next_page_token: null },
    sent: {
      method: "GET",
      path: `${D}/groups`,
      query: { customer: "my_customer", maxResults: "100" },
    },
  },
  {
    answer: sales,
    contract: admin.getGroup,
    input: { group: "g1" },
    output: salesOut,
    sent: { method: "GET", path: `${D}/groups/g1` },
  },
  {
    answer: sales,
    contract: admin.createGroup,
    input: { email: "sales@example.com", name: "Sales" },
    output: salesOut,
    sent: {
      body: { email: "sales@example.com", name: "Sales" },
      method: "POST",
      path: `${D}/groups`,
    },
  },
  {
    answer: { ...sales, description: "Everyone selling" },
    contract: admin.updateGroup,
    input: {
      description: "Everyone selling",
      group: "sales@example.com",
      group_name_now: "Sales",
    },
    output: {
      ...salesOut,
      before: { description: null },
      description: "Everyone selling",
    },
    there: { [SALES]: sales },
    sent: {
      body: { description: "Everyone selling" },
      method: "PATCH",
      path: `${D}/groups/g1`,
    },
  },
  {
    contract: admin.deleteGroup,
    input: {
      direct_members_now: 2,
      group: "sales@example.com",
      group_name_now: "Sales",
    },
    there: { [SALES]: sales, ...NO_ROLES },
    sent: { method: "DELETE", path: `${D}/groups/g1` },
  },
  {
    answer: { aliases: [{ alias: "sell@example.com" }] },
    contract: admin.listGroupAliases,
    input: { group: "g1" },
    output: { aliases: ["sell@example.com"] },
    sent: { method: "GET", path: `${D}/groups/g1/aliases` },
  },
  {
    answer: { alias: "sell@example.com" },
    contract: admin.addGroupAlias,
    input: {
      alias: "sell@example.com",
      group: "sales@example.com",
      group_name_now: "Sales",
    },
    output: { alias: "sell@example.com" },
    there: { [SALES]: sales },
    sent: {
      body: { alias: "sell@example.com" },
      method: "POST",
      path: `${D}/groups/g1/aliases`,
    },
  },
  {
    contract: admin.removeGroupAlias,
    input: {
      alias: "sell@example.com",
      group: "sales@example.com",
      group_name_now: "Sales",
    },
    there: { [SALES]: sales },
    sent: {
      method: "DELETE",
      path: `${D}/groups/g1/aliases/sell%40example.com`,
    },
  },
  {
    answer: { members: [owner] },
    contract: admin.listMembers,
    input: { group: "g1" },
    output: { members: [ownerOut], next_page_token: null },
    sent: { method: "GET", path: `${D}/groups/g1/members` },
  },
  {
    answer: owner,
    contract: admin.getMember,
    input: { group: "g1", member: "1001" },
    output: ownerOut,
    sent: { method: "GET", path: `${D}/groups/g1/members/1001` },
  },
  {
    answer: { isMember: true },
    contract: admin.hasMember,
    input: { group: "g1", member: "ada@example.com" },
    output: { is_member: true },
    sent: { method: "GET", path: `${D}/groups/g1/hasMember/ada%40example.com` },
  },
  {
    answer: owner,
    contract: admin.addMember,
    input: {
      group: "sales@example.com",
      group_name_now: "Sales",
      member: "ada@example.com",
      member_kind: "user",
      role: "OWNER",
    },
    output: ownerOut,
    there: { [ADA]: ada, [SALES]: sales, ...NO_ROLES },
    sent: {
      body: { email: "ada@example.com", role: "OWNER" },
      method: "POST",
      path: `${D}/groups/g1/members`,
    },
  },
  {
    answer: { ...owner, delivery_settings: "DIGEST", role: "MANAGER" },
    contract: admin.updateMember,
    input: {
      delivery_settings: "DIGEST",
      group: "sales@example.com",
      group_name_now: "Sales",
      member: "ada@example.com",
      member_kind: "user",
      role_now: "OWNER",
      role: "MANAGER",
    },
    output: {
      ...ownerOut,
      before: { delivery_settings: "ALL_MAIL", role: "OWNER" },
      delivery_settings: "DIGEST",
      role: "MANAGER",
    },
    there: {
      [`GET ${D}/groups/g1/members/ada%40example.com`]: owner,
      [SALES]: sales,
      ...NO_ROLES,
    },
    sent: {
      body: { delivery_settings: "DIGEST", role: "MANAGER" },
      method: "PUT",
      path: `${D}/groups/g1/members/1001`,
    },
  },
  {
    contract: admin.removeMember,
    input: {
      group: "sales@example.com",
      group_name_now: "Sales",
      member: "ada@example.com",
      member_kind: "user",
      role_now: "OWNER",
    },
    there: {
      [`GET ${D}/groups/g1/members/ada%40example.com`]: owner,
      [SALES]: sales,
      ...NO_ROLES,
    },
    sent: { method: "DELETE", path: `${D}/groups/g1/members/1001` },
  },
];
