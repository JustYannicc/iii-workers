// How Google Admin signs people in and where its APIs live. Admin is one service of the Google
// suite, and only an account with a Workspace admin role can use it: another account may be able
// to consent, but Google then answers every call with 403. connect's page says so beside its tick
// (`limited_to`). The Directory, Reports and Data Transfer
// APIs all live under admin.googleapis.com.
import { defineService, suites } from "connect/service";
import { functionsOf } from "google-suite";

import { WITH_TOOL } from "./with-tool.ts";

const scope = (name: string) => `https://www.googleapis.com/auth/${name}`;

const google = suites.google({
  limits: {
    headers: [],
    published: "allows 2,400 requests a minute for each person",
  },
  about: "Manage the users, groups and devices of a Workspace",
  limited_to: "Only for Workspace administrators",
  workspace_only: true,
  base_url: "https://admin.googleapis.com",
  id: "google-admin",
  vendor_reads: [
    "google-admin::users::list",
    "google-admin::groups::list",
    "google-admin::users::get",
  ],
  vendor_sites: ["admin.google.com"],
  name: "Google Admin",
  // An import turns it on only when it names it.
  opt_in: true,
  // The narrowest scope that covers each resource's reads and writes, per the scopes Google
  // lists on each method (https://developers.google.com/workspace/admin/directory/v1/guides/authorizing,
  // …/reports/v1/guides/authorizing, …/data-transfer/v1/guides/authorizing). Changing this list
  // makes every account with Admin turned on sign in again.
  scopes: [
    // users, their aliases and photos, undelete, make-admin, create-guest
    scope("admin.directory.user"),
    // sign-out, tokens, app-specific passwords, verification codes, two-step verification
    scope("admin.directory.user.security"),
    // groups, their aliases and members
    scope("admin.directory.group"),
    scope("admin.directory.orgunit"),
    // domains and domain aliases
    scope("admin.directory.domain"),
    // roles, role assignments, privileges
    scope("admin.directory.rolemanagement"),
    scope("admin.directory.userschema"),
    scope("admin.directory.customer"),
    // ChromeOS devices and their commands
    scope("admin.directory.device.chromeos"),
    // mobile devices: device.mobile.action does not cover delete
    scope("admin.directory.device.mobile"),
    // printers, print servers, printer models
    scope("admin.chrome.printers"),
    // buildings, calendar resources, features
    scope("admin.directory.resource.calendar"),
    scope("admin.reports.audit.readonly"),
    scope("admin.reports.usage.readonly"),
    scope("admin.datatransfer"),
  ],
});

export const service = defineService(
  {
    ...google,
    api: {
      ...google.api,
      // A user's password: the person gives it on the Connections page under the account, and
      // connect puts it in the one request that creates the user, then forgets it. No
      // caller, and no function input, sees it.
      inputs: [
        {
          kind: "text",
          label: "A first password for the user you create next",
          name: "user-password",
          needed: "on_demand",
          once: true,
          purpose:
            "Only for Workspace administrators, when iii creates a user. 8 to 100 characters.",
          // Only the body's top-level password: a marker in a caller's customSchemas or any other
          // field is refused unsent by connect.
          fills: [
            {
              doing: "create a user in Google Admin",
              path: "/admin/directory/v1/users",
              pointers: ["/password"],
            },
          ],
        },
      ],
    },
  },
  {
    withoutTool: {
      allBut: WITH_TOOL,
      of: functionsOf(
        "google-admin",
        async () => await import("./contracts.ts")
      ),
    },
  }
);
