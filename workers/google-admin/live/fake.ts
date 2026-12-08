// A fake of the Directory API for the stand-in (packages/google-suite/live): one made-up
// Workspace, the same for every account, in the shapes Google documents.
import type { Fake } from "../../../packages/google-suite/live/fake.ts";

const users = [
  {
    id: "1001",
    isAdmin: true,
    name: { fullName: "Ada Lovelace" },
    orgUnitPath: "/",
    primaryEmail: "ada@example.com",
    suspended: false,
  },
  {
    id: "1002",
    isAdmin: false,
    name: { fullName: "Bo Lin" },
    orgUnitPath: "/Sales",
    primaryEmail: "bo@example.com",
    suspended: true,
  },
];
const groups = [
  {
    directMembersCount: "2",
    email: "sales@example.com",
    id: "g1",
    name: "Sales",
  },
];
const members = [
  {
    email: "ada@example.com",
    id: "1001",
    role: "OWNER",
    status: "ACTIVE",
    type: "USER",
  },
  {
    email: "bo@example.com",
    id: "1002",
    role: "MEMBER",
    status: "ACTIVE",
    type: "USER",
  },
];
const ok = (body: unknown) => ({ body, status: 200 });
const missing = {
  body: { error: { code: 404, message: "Resource Not Found: userKey" } },
  status: 404,
};

const fake: Fake = {
  answer: (sent) => {
    const path = decodeURIComponent(sent.path);
    if (path === "/admin/directory/v1/users") {
      return ok({ users });
    }
    if (path.startsWith("/admin/directory/v1/users/")) {
      const key = path.slice("/admin/directory/v1/users/".length);
      const found = users.find(
        (each) => each.id === key || each.primaryEmail === key
      );
      return found === undefined ? missing : ok(found);
    }
    if (path === "/admin/directory/v1/groups") {
      return ok({ groups });
    }
    const inGroups =
      /^\/admin\/directory\/v1\/groups\/(?<key>[^/]+)(?<members>\/members)?$/u.exec(
        path
      );
    if (inGroups?.groups !== undefined) {
      const { key, members: wantsMembers } = inGroups.groups;
      const found = groups.find(
        (each) => each.id === key || each.email === key
      );
      if (found === undefined) {
        return missing;
      }
      return wantsMembers === undefined ? ok(found) : ok({ members });
    }
    return {
      body: { error: { code: 404, message: `The fake has no ${sent.path}.` } },
      status: 404,
    };
  },
  service: "google-admin",
};
export default fake;
