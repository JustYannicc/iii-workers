import { defineService, suites } from "connect/service";

// Connect registers one origin and one scope set per service. Keep both writes
// optional, so reading projects never requires a write grant. Each description
// is written out, so the Connections coverage check counts all four.
const RESOURCE_MANAGER = "https://cloudresourcemanager.googleapis.com";
const SERVICE_USAGE = "https://serviceusage.googleapis.com";
const scope = (name: string) => [`https://www.googleapis.com/auth/${name}`];

/**
 * A Google Workspace can limit how long any app holding a Google Cloud scope stays signed in
 * (https://knowledge.workspace.google.com/admin/security/set-session-length-for-google-cloud-services),
 * and connect has one sign-in per account: when it ends, Gmail and the rest stop with it. So none
 * of the four starts ticked on connect's page. This is the one place that says so.
 */
const UNTICKED =
  "Off by default. With a work account, Google may make you sign in again every day, for Gmail and Calendar too";

export const projects = defineService(
  suites.google({
    base_url: RESOURCE_MANAGER,
    about: "List projects",
    id: "google-cloud",
    unticked_because: UNTICKED,
    name: "Google Cloud (read projects)",
    opt_in: true,
    scopes: scope("cloudplatformprojects.readonly"),
  })
);
export const creation = defineService(
  suites.google({
    base_url: RESOURCE_MANAGER,
    about: "Create projects",
    id: "google-cloud-create",
    unticked_because: UNTICKED,
    name: "Google Cloud (create projects)",
    opt_in: true,
    scopes: scope("cloudplatformprojects"),
  })
);
export const services = defineService(
  suites.google({
    base_url: SERVICE_USAGE,
    about: "See which APIs a project uses",
    id: "google-cloud-services",
    unticked_because: UNTICKED,
    name: "Google Cloud (list enabled APIs)",
    opt_in: true,
    scopes: scope("cloud-platform.read-only"),
  })
);
export const enabling = defineService(
  suites.google({
    base_url: SERVICE_USAGE,
    about: "Turn on APIs in a project",
    id: "google-cloud-enable",
    unticked_because: UNTICKED,
    name: "Google Cloud (enable APIs)",
    opt_in: true,
    scopes: scope("service.management"),
  })
);
