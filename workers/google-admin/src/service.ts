// How Google Admin signs people in and where its API lives. Admin is one service of the Google
// suite, and only a Workspace administrator's account can use it: Google refuses its scopes to
// anyone else, so turn it on for that one account only.
import { defineService, suites } from "signalbox-connect/service";

export const service = defineService(
  suites.google({
    base_url: "https://admin.googleapis.com",
    id: "google-admin",
    name: "Google Admin",
    // Left unticked on connect's page: only an administrator's account can use it.
    opt_in: true,
    // Reading users, groups and members only (https://developers.google.com/workspace/admin/directory/v1/guides/authorizing).
    // Changing them asks for more, and the account signs in again.
    scopes: [
      "https://www.googleapis.com/auth/admin.directory.user.readonly",
      "https://www.googleapis.com/auth/admin.directory.group.readonly",
    ],
  })
);
