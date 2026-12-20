import { defineService, suites } from "connect/service";

// Connect registers one origin and one scope set per service. Keep both writes
// optional, so reading projects never requires a write grant.
const cloud = (id: string, name: string, base_url: string, scope: string) =>
  defineService(
    suites.google({
      base_url,
      id,
      name: `Google Cloud (${name})`,
      opt_in: true,
      scopes: [`https://www.googleapis.com/auth/${scope}`],
    })
  );

const RESOURCE_MANAGER = "https://cloudresourcemanager.googleapis.com";
const SERVICE_USAGE = "https://serviceusage.googleapis.com";

export const projects = cloud(
  "google-cloud",
  "read projects",
  RESOURCE_MANAGER,
  "cloudplatformprojects.readonly"
);
export const creation = cloud(
  "google-cloud-create",
  "create projects",
  RESOURCE_MANAGER,
  "cloudplatformprojects"
);
export const services = cloud(
  "google-cloud-services",
  "list enabled APIs",
  SERVICE_USAGE,
  "cloud-platform.read-only"
);
export const enabling = cloud(
  "google-cloud-enable",
  "enable APIs",
  SERVICE_USAGE,
  "service.management"
);
