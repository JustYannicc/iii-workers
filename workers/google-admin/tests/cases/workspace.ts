// The Workspace's shape: org units, domains, roles, schemas, the customer, rooms and buildings.
import * as admin from "../../src/contracts.ts";
import type { Case } from "./case.ts";

const D = "/admin/directory/v1";
const C = `${D}/customer/my_customer`;
const emea = {
  name: "EMEA",
  orgUnitId: "id:03ph8a2z1",
  orgUnitPath: "/Sales/EMEA",
  parentOrgUnitId: "id:03ph8a2z0",
  parentOrgUnitPath: "/Sales",
};
const domain = { domainName: "example.org", isPrimary: false, verified: true };
const alias = {
  domainAliasName: "example.net",
  parentDomainName: "example.com",
  verified: false,
};
const role = {
  isSystemRole: false,
  roleId: "9170",
  roleName: "Helpdesk",
  rolePrivileges: [
    { privilegeName: "USERS_RETRIEVE", serviceId: "00haapch16h1ysv" },
  ],
};
const assignment = {
  assignedTo: "1001",
  roleAssignmentId: "777",
  roleId: "9170",
  scopeType: "CUSTOMER",
};
const employee = {
  fields: [{ fieldId: "f1", fieldName: "number", fieldType: "INT64" }],
  schemaId: "s1",
  schemaName: "Employee",
};
const customer = {
  customerDomain: "example.com",
  id: "C01abc",
  language: "en",
};
const hq = {
  buildingId: "hq",
  buildingName: "Head office",
  floorNames: ["1", "2"],
};
const room = {
  capacity: 8,
  resourceEmail: "room-1@example.com",
  resourceId: "r1",
  resourceName: "Room 1",
};

export const workspace: readonly Case[] = [
  {
    answer: { organizationUnits: [emea] },
    contract: admin.listOrgUnits,
    input: { under: "/Sales", which: "children" },
    output: { org_units: [emea] },
    sent: {
      method: "GET",
      path: `${C}/orgunits`,
      query: { orgUnitPath: "/Sales", type: "children" },
    },
  },
  {
    answer: emea,
    contract: admin.getOrgUnit,
    input: { org_unit: "/Sales/EMEA" },
    output: emea,
    sent: { method: "GET", path: `${C}/orgunits/Sales/EMEA` },
  },
  {
    answer: emea,
    contract: admin.createOrgUnit,
    input: { name: "EMEA", parent: "/Sales" },
    output: emea,
    sent: {
      body: { name: "EMEA", parentOrgUnitPath: "/Sales" },
      method: "POST",
      path: `${C}/orgunits`,
    },
  },
  {
    answer: { ...emea, description: "Europe" },
    contract: admin.updateOrgUnit,
    input: { description: "Europe", org_unit: "id:03ph8a2z1" },
    output: { ...emea, description: "Europe" },
    sent: {
      body: { description: "Europe" },
      method: "PATCH",
      path: `${C}/orgunits/id:03ph8a2z1`,
    },
  },
  {
    contract: admin.deleteOrgUnit,
    input: { org_unit: "/Sales/EMEA" },
    sent: { method: "DELETE", path: `${C}/orgunits/Sales/EMEA` },
  },
  {
    answer: { domains: [domain] },
    contract: admin.listDomains,
    input: {},
    output: { domains: [domain] },
    sent: { method: "GET", path: `${C}/domains` },
  },
  {
    answer: domain,
    contract: admin.getDomain,
    input: { domain: "example.org" },
    output: domain,
    sent: { method: "GET", path: `${C}/domains/example.org` },
  },
  {
    answer: domain,
    contract: admin.createDomain,
    input: { domain: "example.org" },
    output: domain,
    sent: {
      body: { domainName: "example.org" },
      method: "POST",
      path: `${C}/domains`,
    },
  },
  {
    contract: admin.deleteDomain,
    input: { domain: "example.org" },
    sent: { method: "DELETE", path: `${C}/domains/example.org` },
  },
  {
    answer: { domainAliases: [alias] },
    contract: admin.listDomainAliases,
    input: { parent: "example.com" },
    output: { domain_aliases: [alias] },
    sent: {
      method: "GET",
      path: `${C}/domainaliases`,
      query: { parentDomainName: "example.com" },
    },
  },
  {
    answer: alias,
    contract: admin.getDomainAlias,
    input: { alias: "example.net" },
    output: alias,
    sent: { method: "GET", path: `${C}/domainaliases/example.net` },
  },
  {
    answer: alias,
    contract: admin.createDomainAlias,
    input: { alias: "example.net", parent: "example.com" },
    output: alias,
    sent: {
      body: { domainAliasName: "example.net", parentDomainName: "example.com" },
      method: "POST",
      path: `${C}/domainaliases`,
    },
  },
  {
    contract: admin.deleteDomainAlias,
    input: { alias: "example.net" },
    sent: { method: "DELETE", path: `${C}/domainaliases/example.net` },
  },
  {
    answer: { items: [role], nextPageToken: "r2" },
    contract: admin.listRoles,
    input: { limit: 10 },
    output: { next_page_token: "r2", roles: [role] },
    sent: { method: "GET", path: `${C}/roles`, query: { maxResults: "10" } },
  },
  {
    answer: role,
    contract: admin.getRole,
    input: { role: "9170" },
    output: role,
    sent: { method: "GET", path: `${C}/roles/9170` },
  },
  {
    answer: role,
    contract: admin.createRole,
    input: { name: "Helpdesk", privileges: role.rolePrivileges },
    output: role,
    sent: {
      body: { roleName: "Helpdesk", rolePrivileges: role.rolePrivileges },
      method: "POST",
      path: `${C}/roles`,
    },
  },
  {
    answer: { ...role, roleDescription: "First line" },
    contract: admin.updateRole,
    input: { description: "First line", role: "9170" },
    output: { ...role, roleDescription: "First line" },
    sent: {
      body: { roleDescription: "First line" },
      method: "PATCH",
      path: `${C}/roles/9170`,
    },
  },
  {
    contract: admin.deleteRole,
    input: { role: "9170" },
    sent: { method: "DELETE", path: `${C}/roles/9170` },
  },
  {
    answer: { items: [assignment] },
    contract: admin.listRoleAssignments,
    input: { include_indirect: true, user: "1001" },
    output: { next_page_token: null, role_assignments: [assignment] },
    sent: {
      method: "GET",
      path: `${C}/roleassignments`,
      query: { includeIndirectRoleAssignments: "true", userKey: "1001" },
    },
  },
  {
    answer: assignment,
    contract: admin.getRoleAssignment,
    input: { role_assignment: "777" },
    output: assignment,
    sent: { method: "GET", path: `${C}/roleassignments/777` },
  },
  {
    answer: assignment,
    contract: admin.createRoleAssignment,
    input: { assigned_to: "1001", role: "9170", scope: "CUSTOMER" },
    output: assignment,
    sent: {
      body: { assignedTo: "1001", roleId: "9170", scopeType: "CUSTOMER" },
      method: "POST",
      path: `${C}/roleassignments`,
    },
  },
  {
    contract: admin.deleteRoleAssignment,
    input: { role_assignment: "777" },
    sent: { method: "DELETE", path: `${C}/roleassignments/777` },
  },
  {
    answer: {
      items: [
        {
          childPrivileges: [
            {
              privilegeName: "USERS_RETRIEVE",
              serviceId: "s1",
              serviceName: "users",
            },
          ],
          isOuScopable: true,
          privilegeName: "USERS_ALL",
          serviceId: "s1",
          serviceName: "users",
        },
      ],
    },
    contract: admin.listPrivileges,
    input: {},
    output: {
      privileges: [
        {
          isOuScopable: true,
          parent: null,
          privilegeName: "USERS_ALL",
          serviceId: "s1",
          serviceName: "users",
        },
        {
          parent: "USERS_ALL",
          privilegeName: "USERS_RETRIEVE",
          serviceId: "s1",
          serviceName: "users",
        },
      ],
    },
    sent: { method: "GET", path: `${C}/roles/ALL/privileges` },
  },
  {
    answer: { schemas: [employee] },
    contract: admin.listSchemas,
    input: {},
    output: { schemas: [employee] },
    sent: { method: "GET", path: `${C}/schemas` },
  },
  {
    answer: employee,
    contract: admin.getSchema,
    input: { schema: "Employee" },
    output: employee,
    sent: { method: "GET", path: `${C}/schemas/Employee` },
  },
  {
    answer: employee,
    contract: admin.createSchema,
    input: {
      fields: [{ fieldName: "number", fieldType: "INT64" }],
      name: "Employee",
    },
    output: employee,
    sent: {
      body: {
        fields: [{ fieldName: "number", fieldType: "INT64" }],
        schemaName: "Employee",
      },
      method: "POST",
      path: `${C}/schemas`,
    },
  },
  {
    answer: { ...employee, displayName: "Staff" },
    contract: admin.updateSchema,
    input: { display_name: "Staff", schema: "s1" },
    output: { ...employee, displayName: "Staff" },
    sent: {
      body: { displayName: "Staff" },
      method: "PATCH",
      path: `${C}/schemas/s1`,
    },
  },
  {
    contract: admin.deleteSchema,
    input: { schema: "s1" },
    sent: { method: "DELETE", path: `${C}/schemas/s1` },
  },
  {
    answer: customer,
    contract: admin.getCustomer,
    input: {},
    output: customer,
    sent: { method: "GET", path: `${D}/customers/my_customer` },
  },
  {
    answer: { ...customer, language: "de" },
    contract: admin.updateCustomer,
    input: { changes: { language: "de" } },
    output: { ...customer, language: "de" },
    sent: {
      body: { language: "de" },
      method: "PATCH",
      path: `${D}/customers/my_customer`,
    },
  },
  {
    answer: { buildings: [hq] },
    contract: admin.listBuildings,
    input: {},
    output: { buildings: [hq], next_page_token: null },
    sent: { method: "GET", path: `${C}/resources/buildings`, query: {} },
  },
  {
    answer: hq,
    contract: admin.getBuilding,
    input: { building: "hq" },
    output: hq,
    sent: { method: "GET", path: `${C}/resources/buildings/hq` },
  },
  {
    answer: hq,
    contract: admin.createBuilding,
    input: { building: hq, coordinates_source: "CLIENT_SPECIFIED" },
    output: hq,
    sent: {
      body: hq,
      method: "POST",
      path: `${C}/resources/buildings`,
      query: { coordinatesSource: "CLIENT_SPECIFIED" },
    },
  },
  {
    answer: { ...hq, description: "Main" },
    contract: admin.updateBuilding,
    input: { building: "hq", changes: { description: "Main" } },
    output: { ...hq, description: "Main" },
    sent: {
      body: { description: "Main" },
      method: "PATCH",
      path: `${C}/resources/buildings/hq`,
    },
  },
  {
    contract: admin.deleteBuilding,
    input: { building: "hq" },
    sent: { method: "DELETE", path: `${C}/resources/buildings/hq` },
  },
  {
    answer: { items: [room] },
    contract: admin.listCalendarResources,
    input: { query: "capacity>=8" },
    output: { next_page_token: null, resources: [room] },
    sent: {
      method: "GET",
      path: `${C}/resources/calendars`,
      query: { query: "capacity>=8" },
    },
  },
  {
    answer: room,
    contract: admin.getCalendarResource,
    input: { resource: "r1" },
    output: room,
    sent: { method: "GET", path: `${C}/resources/calendars/r1` },
  },
  {
    answer: room,
    contract: admin.createCalendarResource,
    input: {
      resource: { capacity: 8, resourceId: "r1", resourceName: "Room 1" },
    },
    output: room,
    sent: {
      body: { capacity: 8, resourceId: "r1", resourceName: "Room 1" },
      method: "POST",
      path: `${C}/resources/calendars`,
    },
  },
  {
    answer: { ...room, capacity: 10 },
    contract: admin.updateCalendarResource,
    input: { changes: { capacity: 10 }, resource: "r1" },
    output: { ...room, capacity: 10 },
    sent: {
      body: { capacity: 10 },
      method: "PATCH",
      path: `${C}/resources/calendars/r1`,
    },
  },
  {
    contract: admin.deleteCalendarResource,
    input: { resource: "r1" },
    sent: { method: "DELETE", path: `${C}/resources/calendars/r1` },
  },
  {
    answer: { features: [{ name: "Projector" }] },
    contract: admin.listFeatures,
    input: {},
    output: { features: [{ name: "Projector" }], next_page_token: null },
    sent: { method: "GET", path: `${C}/resources/features` },
  },
  {
    answer: { name: "Projector" },
    contract: admin.getFeature,
    input: { feature: "Projector" },
    output: { name: "Projector" },
    sent: { method: "GET", path: `${C}/resources/features/Projector` },
  },
  {
    answer: { name: "Video wall" },
    contract: admin.createFeature,
    input: { name: "Video wall" },
    output: { name: "Video wall" },
    sent: {
      body: { name: "Video wall" },
      method: "POST",
      path: `${C}/resources/features`,
    },
  },
  {
    contract: admin.renameFeature,
    input: { feature: "Video wall", name: "Screen" },
    sent: {
      body: { newName: "Screen" },
      method: "POST",
      path: `${C}/resources/features/Video%20wall/rename`,
    },
  },
  {
    contract: admin.deleteFeature,
    input: { feature: "Screen" },
    sent: { method: "DELETE", path: `${C}/resources/features/Screen` },
  },
];
