// Arguments that say where something goes, told by the last word of their name.
const WHERE = [
  "address",
  "addresses",
  "assignee",
  "assignees",
  "attendees?",
  "bcc",
  "cc",
  "channels?",
  "chats?",
  "destinations?",
  "domains?",
  "emails?",
  "endpoints?",
  "groups?",
  "guests?",
  "hosts?",
  "hostname",
  "href",
  "invitees?",
  "links?",
  "members?",
  "participants?",
  "people",
  "person",
  "phones?",
  "phone_numbers?",
  "receivers?",
  "recipients?",
  "servers?",
  "sites?",
  "targets?",
  "threads?",
  "to",
  "uris?",
  "urls?",
  "users?",
  "usernames?",
  "webhooks?",
].join("|");
const SAYS_WHERE = new RegExp(`(?:^|_|-)(?:${WHERE})(?:_ids?)?$`, "u");

const snake = (name: string) =>
  name.replaceAll(/(?<=[a-z0-9])(?=[A-Z])/gu, "_").toLowerCase();

/** Whether an argument of that name is a recipient or an address. */
export const saysWhere = (name: string): boolean =>
  SAYS_WHERE.test(snake(name));
