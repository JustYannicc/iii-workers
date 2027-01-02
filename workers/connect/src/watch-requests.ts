// Each watch asks for the fields it needs to report changes, at the service's original address.
import type { request, Service } from "./contracts.ts";

interface WatchRequest {
  readonly service: string;
  readonly origin: string;
  /** The path's template, its placeholders in `params`. */
  readonly path: string;
  readonly params?: readonly string[];
  /** Of the query, what is always sent and as it is: the answer's fields among it. */
  readonly fixed: Readonly<Record<string, string>>;
  /** Of the query, what may be sent, whatever its value: where the last look ended, how much. */
  readonly free?: readonly string[];
}

const GMAIL = {
  origin: "https://gmail.googleapis.com",
  service: "gmail",
} as const;
const DRIVE = {
  origin: "https://www.googleapis.com",
  service: "google-drive",
} as const;
const CALENDAR = {
  origin: "https://www.googleapis.com",
  service: "google-calendar",
} as const;
const MESSAGE = "message(id,labelIds,threadId)";

export const WATCH_REQUESTS: readonly WatchRequest[] = [
  {
    ...GMAIL,
    fixed: { fields: "historyId" },
    path: "/gmail/v1/users/me/profile",
  },
  {
    ...GMAIL,
    fixed: {
      fields: `historyId,nextPageToken,history(id,labelsAdded(labelIds,${MESSAGE}),labelsRemoved(labelIds,${MESSAGE}),messagesAdded(${MESSAGE}),messagesDeleted(${MESSAGE}))`,
    },
    free: ["historyTypes", "maxResults", "pageToken", "startHistoryId"],
    path: "/gmail/v1/users/me/history",
  },
  {
    ...GMAIL,
    fixed: { fields: "internalDate,labelIds", format: "minimal" },
    params: ["id"],
    path: "/gmail/v1/users/me/messages/{id}",
  },
  {
    ...GMAIL,
    fixed: {
      fields:
        "historyId,nextPageToken,history(id,messagesAdded(message(id,threadId,labelIds)),messagesDeleted(message(id,threadId)))",
    },
    free: ["startHistoryId"],
    path: "/gmail/v1/users/me/history",
  },
  {
    ...GMAIL,
    fixed: { fields: "messages(id,labelIds)", format: "minimal" },
    params: ["id"],
    path: "/gmail/v1/users/me/threads/{id}",
  },
  {
    ...DRIVE,
    fixed: { fields: "startPageToken", supportsAllDrives: "true" },
    path: "/drive/v3/changes/startPageToken",
  },
  {
    ...DRIVE,
    fixed: {
      fields:
        "nextPageToken,newStartPageToken,changes(changeType,time,removed,fileId,file(createdTime,driveId,lastModifyingUser(me),mimeType,modifiedTime,sharedWithMeTime,trashed))",
      includeCorpusRemovals: "true",
      includeItemsFromAllDrives: "true",
      includeRemoved: "true",
      supportsAllDrives: "true",
    },
    free: ["pageSize", "pageToken"],
    path: "/drive/v3/changes",
  },
  {
    ...CALENDAR,
    fixed: {
      fields:
        "updated,nextPageToken,nextSyncToken,items(id,status,created,updated,recurringEventId)",
    },
    free: ["maxResults", "pageToken", "syncToken"],
    params: ["calendarId"],
    path: "/calendar/v3/calendars/{calendarId}/events",
  },
  {
    ...CALENDAR,
    fixed: {
      fields:
        "status,start,end,updated,recurrence,attendees(responseStatus,self)",
    },
    params: ["calendarId", "eventId"],
    path: "/calendar/v3/calendars/{calendarId}/events/{eventId}",
  },
];

/** What a watch's request may name; anything else of a request's input makes it another one. */
const NAMED = new Set([
  "account",
  "instead_of_tools",
  "method",
  "params",
  "path",
  "query",
  "service",
]);

const isSame = (given: readonly string[], wanted: readonly string[]) =>
  given.length === wanted.length &&
  given.every((each) => wanted.includes(each));

/** Whether a request is one of a watch's, exactly. */
export const isWatchRequest = (
  service: Pick<Service, "id"> & {
    readonly api: Pick<Service["api"], "base_url">;
  },
  input: typeof request.input.Type
): boolean =>
  input.method === "GET" &&
  Object.entries(input).every(
    ([key, value]) => value === undefined || NAMED.has(key)
  ) &&
  WATCH_REQUESTS.some(({ fixed, free = [], origin, params = [], ...each }) => {
    const query = input.query ?? {};
    return (
      each.service === service.id &&
      each.path === input.path &&
      origin === new URL(service.api.base_url).origin &&
      isSame(Object.keys(input.params ?? {}), params) &&
      Object.entries(fixed).every(([key, value]) => query[key] === value) &&
      Object.keys(query).every(
        (key) => Object.hasOwn(fixed, key) || free.includes(key)
      )
    );
  });
