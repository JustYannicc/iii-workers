import { defineService, suites } from "connect/service";

// Connect registers one origin per service, so Google's two APIs are services of their own, split
// again by what iii does with them. Each description is written out, so the Connections coverage
// check counts all four.
const RESOURCE_MANAGER = "https://cloudresourcemanager.googleapis.com";
const SERVICE_USAGE = "https://serviceusage.googleapis.com";
// Google's one scope for all of Google Cloud, which every method here takes
// (https://developers.google.com/identity/protocols/oauth2/scopes). What the account may do in a
// project is still decided by its roles there.
const SCOPES = ["https://www.googleapis.com/auth/cloud-platform"];

// A Google Workspace can limit how long any app holding a Google Cloud scope stays signed in
// (https://knowledge.workspace.google.com/admin/security/set-session-length-for-google-cloud-services),
// so the four have a grant apart from Gmail's and the rest: when it ends, only it does.
const apart = "google-cloud";

export const projects = defineService(
  suites.google({
    limits: {
      headers: [],
      published:
        "allows 240 project lists and 600 other requests a minute for each project",
    },
    base_url: RESOURCE_MANAGER,
    about: "List projects",
    id: "google-cloud",
    apart,
    vendor_reads: [
      "google-cloud::projects::list",
      "google-cloud::projects::get",
    ],
    vendor_sites: ["console.cloud.google.com"],
    name: "Google Cloud (read projects)",
    opt_in: true,
    scopes: SCOPES,
  })
);
export const creation = defineService(
  suites.google({
    limits: {
      headers: [],
      published:
        "allows 240 project lists and 600 other requests a minute for each project",
    },
    base_url: RESOURCE_MANAGER,
    about: "Create projects",
    id: "google-cloud-create",
    apart,
    vendor_reads: [],
    vendor_sites: ["console.cloud.google.com"],
    name: "Google Cloud (create projects)",
    opt_in: true,
    scopes: SCOPES,
  })
);
export const services = defineService(
  suites.google({
    limits: {
      headers: [],
      published:
        "allows 600 lists of enabled APIs and 120 changes a minute for each project",
    },
    base_url: SERVICE_USAGE,
    about: "See which APIs a project uses",
    id: "google-cloud-services",
    apart,
    vendor_reads: [
      "google-cloud::services::list",
      "google-cloud::services::get",
    ],
    vendor_sites: ["console.cloud.google.com"],
    name: "Google Cloud (list enabled APIs)",
    opt_in: true,
    scopes: SCOPES,
  })
);
export const enabling = defineService(
  suites.google({
    limits: {
      headers: [],
      published:
        "allows 600 lists of enabled APIs and 120 changes a minute for each project",
    },
    base_url: SERVICE_USAGE,
    about: "Turn on APIs in a project",
    id: "google-cloud-enable",
    apart,
    vendor_reads: [],
    vendor_sites: ["console.cloud.google.com"],
    name: "Google Cloud (enable APIs)",
    opt_in: true,
    scopes: SCOPES,
  })
);
