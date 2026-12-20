import { defineService, suites } from "connect/service";

// Connect registers one origin and one scope set per service. Keep both writes
// optional, so reading projects never requires a write grant. Each description
// is written out, so the Connections coverage check counts all four.
const RESOURCE_MANAGER = "https://cloudresourcemanager.googleapis.com";
const SERVICE_USAGE = "https://serviceusage.googleapis.com";
const scope = (name: string) => [`https://www.googleapis.com/auth/${name}`];

export const projects = defineService(
  suites.google({
    base_url: RESOURCE_MANAGER,
    id: "google-cloud",
    name: "Google Cloud (read projects)",
    opt_in: true,
    scopes: scope("cloudplatformprojects.readonly"),
  })
);
export const creation = defineService(
  suites.google({
    base_url: RESOURCE_MANAGER,
    id: "google-cloud-create",
    name: "Google Cloud (create projects)",
    opt_in: true,
    scopes: scope("cloudplatformprojects"),
  })
);
export const services = defineService(
  suites.google({
    base_url: SERVICE_USAGE,
    id: "google-cloud-services",
    name: "Google Cloud (list enabled APIs)",
    opt_in: true,
    scopes: scope("cloud-platform.read-only"),
  })
);
export const enabling = defineService(
  suites.google({
    base_url: SERVICE_USAGE,
    id: "google-cloud-enable",
    name: "Google Cloud (enable APIs)",
    opt_in: true,
    scopes: scope("service.management"),
  })
);
