// How Google Drive signs people in and where its API lives. Drive is one service of the Google
// suite: one Google sign-in serves Gmail, Drive and any other Google service a person turns on.
import { defineService, suites } from "connect/service";
import { googleTools } from "google-suite";

import { WITHOUT_TOOL } from "./without-tool.ts";

const google = suites.google({
  limits: {
    // The account's storage, which Drive shares with Gmail and Photos: the one figure a Google
    // answer holds. https://developers.google.com/workspace/drive/api/reference/rest/v3/about
    answers: [
      {
        limit: "/storageQuota/limit",
        name: "storage",
        path: "/drive/v3/about",
        unit: "bytes",
        used: "/storageQuota/usage",
      },
    ],
    headers: [],
    published: "allows 325,000 units a minute for each person",
  },
  about: "Find, read, change and share files",
  base_url: "https://www.googleapis.com",
  id: "google-drive",
  vendor_reads: [
    "google-drive::files::search",
    "google-drive::files::list",
    "google-drive::files::get",
  ],
  vendor_sites: ["drive.google.com"],
  name: "Google Drive",
  // drive (restricted): every file the person can reach, to read, share, comment on and
  // change; the narrower drive.file covers only files this app created or opened.
  // drive.apps.readonly: apps.list and apps.get accept no other scope. Changing these makes
  // every connected account sign in again.
  scopes: [
    "https://www.googleapis.com/auth/drive",
    "https://www.googleapis.com/auth/drive.apps.readonly",
  ],
  // A client-side encryption token is a credential for the key service: connect blanks it in
  // the answer, so it never leaves connect.
  withhold: [{ fields: ["jwt"], path: "/drive/v3/files/generateCseToken" }],
});

export const TOOL_MARKS = {
  get_file_metadata: "reads",
  get_file_permissions: "reads",
  get_shared_drive_metadata: "reads",
  list_file_revisions: "reads",
  list_shared_drives: "reads",
  read_file_content: "reads",
  search_files: "reads",
} as const;

export const service = defineService(
  {
    ...google,
    api: {
      ...google.api,
      // https://developers.google.com/workspace/guides/configure-mcp-servers
      // Drive counts each tool as one request (drive/api/guides/limits).
      tools: googleTools({
        names: Object.keys(TOOL_MARKS),
        scopes: ["https://www.googleapis.com/auth/drive.readonly"],
        url: "https://drivemcp.googleapis.com/mcp/v1",
      }),
      // Part of a file: a request may ask for a byte range, and the answer says which bytes it is.
      // date: Google's own time, from which the file event tells new files from old ones.
      pass_headers: ["content-range", "date"],
      send_headers: ["range"],
    },
  },
  { withoutTool: WITHOUT_TOOL }
);
