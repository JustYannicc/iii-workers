// Which Google APIs each of connect's Google services needs switched on in the OAuth app's project,
// by the service's id in connect. The names are Google's own, as `gcloud services enable` takes them
// (https://developers.google.com/workspace/guides/enable-apis, and for the rest the API Library's
// page of each): the host a worker calls is not always the name, as Calendar and Drive show. A new
// Google service needs a line here; tests/needed-apis.test.ts fails until it has one.

const HEALTH = ["health.googleapis.com"];
const PEOPLE = ["people.googleapis.com"];
const RESOURCE_MANAGER = ["cloudresourcemanager.googleapis.com"];
const SERVICE_USAGE = ["serviceusage.googleapis.com"];
const YOUTUBE = ["youtube.googleapis.com"];

export const NEEDED_APIS: ReadonlyMap<string, readonly string[]> = new Map([
  ["gmail", ["gmail.googleapis.com"]],
  // Directory, Reports and Data Transfer are one API to switch on, the Admin SDK.
  ["google-admin", ["admin.googleapis.com"]],
  ["google-calendar", ["calendar-json.googleapis.com"]],
  ["google-cloud", RESOURCE_MANAGER],
  ["google-cloud-create", RESOURCE_MANAGER],
  ["google-cloud-enable", SERVICE_USAGE],
  ["google-cloud-services", SERVICE_USAGE],
  ["google-contacts", PEOPLE],
  ["google-contacts-directory", PEOPLE],
  ["google-docs", ["docs.googleapis.com"]],
  ["google-drive", ["drive.googleapis.com"]],
  ["google-forms", ["forms.googleapis.com"]],
  ["google-health", HEALTH],
  ["google-health-cycle", HEALTH],
  ["google-health-heart-rhythm", HEALTH],
  ["google-health-location", HEALTH],
  ["google-health-mind", HEALTH],
  ["google-health-nutrition", HEALTH],
  ["google-health-profile", HEALTH],
  ["google-meet", ["meet.googleapis.com"]],
  ["google-photos", ["photospicker.googleapis.com"]],
  ["google-photos-library", ["photoslibrary.googleapis.com"]],
  ["google-sheets", ["sheets.googleapis.com"]],
  ["google-slides", ["slides.googleapis.com"]],
  ["youtube", YOUTUBE],
  ["youtube-manage", YOUTUBE],
]);

/** What Google calls each API on its pages, for a sentence a person reads. */
const API_NAMES: ReadonlyMap<string, string> = new Map([
  ["admin.googleapis.com", "Admin SDK API"],
  ["calendar-json.googleapis.com", "Google Calendar API"],
  ["cloudresourcemanager.googleapis.com", "Cloud Resource Manager API"],
  ["docs.googleapis.com", "Google Docs API"],
  ["drive.googleapis.com", "Google Drive API"],
  ["forms.googleapis.com", "Google Forms API"],
  ["gmail.googleapis.com", "Gmail API"],
  ["health.googleapis.com", "Google Health API"],
  ["meet.googleapis.com", "Google Meet API"],
  ["people.googleapis.com", "People API"],
  ["photoslibrary.googleapis.com", "Photos Library API"],
  ["photospicker.googleapis.com", "Google Photos Picker API"],
  ["serviceusage.googleapis.com", "Service Usage API"],
  ["sheets.googleapis.com", "Google Sheets API"],
  ["slides.googleapis.com", "Google Slides API"],
  ["youtube.googleapis.com", "YouTube Data API"],
]);

export const apiName = (api: string): string => API_NAMES.get(api) ?? api;

/** The APIs these services of connect need, each once, by name. A service of another provider needs none. */
export const apisFor = (services: readonly string[]): readonly string[] =>
  [
    ...new Set(services.flatMap((service) => NEEDED_APIS.get(service) ?? [])),
  ].toSorted((a, b) => a.localeCompare(b));

const NAMES = "names=projects/{project}/services";
/**
 * Reads the state of every API of the table at once, by connect's path template: Google takes up to
 * 30 names, each a parameter of its own called `names`, which connect's query (one value a name)
 * cannot carry. Written out, so the path holds only what stands here; the test holds it to the table.
 */
export const STATES_PATH = `/v1/projects/{project}/services:batchGet?${NAMES}/admin.googleapis.com&${NAMES}/calendar-json.googleapis.com&${NAMES}/cloudresourcemanager.googleapis.com&${NAMES}/docs.googleapis.com&${NAMES}/drive.googleapis.com&${NAMES}/forms.googleapis.com&${NAMES}/gmail.googleapis.com&${NAMES}/health.googleapis.com&${NAMES}/meet.googleapis.com&${NAMES}/people.googleapis.com&${NAMES}/photoslibrary.googleapis.com&${NAMES}/photospicker.googleapis.com&${NAMES}/serviceusage.googleapis.com&${NAMES}/sheets.googleapis.com&${NAMES}/slides.googleapis.com&${NAMES}/youtube.googleapis.com`;

const CLIENT_ID =
  /^(?<project>[1-9]\d*)(?:-[^.]+)?\.apps\.googleusercontent\.com$/u;

/** The number of the project a Google OAuth client belongs to, which its client ID begins with. */
export const projectOf = (clientId: string): string | undefined =>
  CLIENT_ID.exec(clientId)?.groups?.project;
