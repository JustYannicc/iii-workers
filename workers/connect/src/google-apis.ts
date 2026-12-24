// The API each Google service needs switched on in the OAuth app's project, by the service's id, and
// a small read that tells whether it is. Google keeps every API off until somebody switches it on,
// and says so only when it is called (reason SERVICE_DISABLED): the sign-in itself works all the
// same. The names are Google's own, as its page and `gcloud services enable` take them
// (https://developers.google.com/workspace/guides/enable-apis); the host a worker calls is not always
// the name, as Calendar and Drive show. google-cloud's needed-apis.test.ts holds every Google service
// to a line here.
import type { ApiSwitch } from "./contracts.ts";

/**
 * Google's page that switches several APIs on at once: `apiid` takes their names with commas between
 * (https://developers.google.com/workspace/admin/reseller/v1/codelab/end-to-end).
 */
export const GOOGLE_APIS_PAGE =
  "https://console.cloud.google.com/flows/enableapi?apiid={apis}&project={project}";

type Needed = Pick<ApiSwitch, "name" | "read">;

// Nothing has the id 0: Google answers 400 or 404 where the API is on.
const HEALTH: Needed = {
  name: "health.googleapis.com",
  read: { path: "/v4/users/me/identity" },
};
const PROJECTS: Needed = {
  name: "cloudresourcemanager.googleapis.com",
  read: { path: "/v3/projects:search", query: { pageSize: "1" } },
};
const SERVICE_USAGE: Needed = {
  name: "serviceusage.googleapis.com",
  read: { path: "/v1/operations", query: { pageSize: "1" } },
};
const YOUTUBE: Needed = {
  name: "youtube.googleapis.com",
  read: { path: "/youtube/v3/channels", query: { mine: "true", part: "id" } },
};

const NEEDED: ReadonlyMap<string, Needed> = new Map([
  [
    "gmail",
    {
      name: "gmail.googleapis.com",
      read: { path: "/gmail/v1/users/me/profile" },
    },
  ],
  [
    "google-admin",
    {
      name: "admin.googleapis.com",
      read: {
        path: "/admin/directory/v1/users",
        query: { customer: "my_customer", maxResults: "1" },
      },
    },
  ],
  [
    "google-calendar",
    {
      name: "calendar-json.googleapis.com",
      read: {
        path: "/calendar/v3/users/me/calendarList",
        query: { maxResults: "1" },
      },
    },
  ],
  ["google-cloud", PROJECTS],
  ["google-cloud-create", PROJECTS],
  ["google-cloud-enable", SERVICE_USAGE],
  ["google-cloud-services", SERVICE_USAGE],
  [
    "google-contacts",
    {
      name: "people.googleapis.com",
      read: {
        path: "/v1/people/me/connections",
        query: { pageSize: "1", personFields: "metadata" },
      },
    },
  ],
  [
    "google-contacts-directory",
    {
      name: "people.googleapis.com",
      read: {
        path: "/v1/people:listDirectoryPeople",
        query: {
          pageSize: "1",
          readMask: "metadata",
          sources: "DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE",
        },
      },
    },
  ],
  [
    "google-docs",
    { name: "docs.googleapis.com", read: { path: "/v1/documents/0" } },
  ],
  [
    "google-drive",
    {
      name: "drive.googleapis.com",
      read: { path: "/drive/v3/about", query: { fields: "kind" } },
    },
  ],
  [
    "google-forms",
    { name: "forms.googleapis.com", read: { path: "/v1/forms/0" } },
  ],
  ["google-health", HEALTH],
  ["google-health-cycle", HEALTH],
  ["google-health-heart-rhythm", HEALTH],
  ["google-health-location", HEALTH],
  ["google-health-mind", HEALTH],
  ["google-health-nutrition", HEALTH],
  ["google-health-profile", HEALTH],
  [
    "google-meet",
    {
      name: "meet.googleapis.com",
      read: { path: "/v2/conferenceRecords", query: { pageSize: "1" } },
    },
  ],
  [
    "google-photos",
    { name: "photospicker.googleapis.com", read: { path: "/v1/sessions/0" } },
  ],
  [
    "google-photos-library",
    {
      name: "photoslibrary.googleapis.com",
      read: { path: "/v1/albums", query: { pageSize: "1" } },
    },
  ],
  [
    "google-sheets",
    { name: "sheets.googleapis.com", read: { path: "/v4/spreadsheets/0" } },
  ],
  [
    "google-slides",
    { name: "slides.googleapis.com", read: { path: "/v1/presentations/0" } },
  ],
  ["youtube", YOUTUBE],
  ["youtube-manage", YOUTUBE],
]);

/** What a Google service needs switched on; nothing for one this table does not name. */
export const googleApiOf = (id: string): Needed | undefined => NEEDED.get(id);
