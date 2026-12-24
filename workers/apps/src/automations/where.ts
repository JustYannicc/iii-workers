// Arguments that say where something goes, told by the last word of their name.

/** A person, or where one is reached. */
const PEOPLE = [
  "address",
  "addresses",
  "assignee",
  "assignees",
  "attendees?",
  "bcc",
  "cc",
  "chats?",
  "emails?",
  "groups?",
  "guests?",
  "invitees?",
  "members?",
  "participants?",
  "people",
  "person",
  "phones?",
  "phone_numbers?",
  "receivers?",
  "recipients?",
  "threads?",
  "to",
  "users?",
  "usernames?",
];
/** What a call opens or connects to. */
const PLACES = [
  "channels?",
  "destinations?",
  "domains?",
  "endpoints?",
  "hosts?",
  "hostname",
  "href",
  "links?",
  "servers?",
  "sites?",
  "targets?",
  "uris?",
  "urls?",
  "webhooks?",
];

const endsIn = (words: readonly string[]) =>
  new RegExp(`(?:^|_|-)(?:${words.join("|")})(?:_ids?)?$`, "u");
const PLACE = endsIn(PLACES);
const PEOPLE_OR_PLACE = endsIn([...PEOPLE, ...PLACES]);

const snake = (name: string) =>
  name.replaceAll(/(?<=[a-z0-9])(?=[A-Z])/gu, "_").toLowerCase();

/** Whether an argument of that name is a recipient or an address. */
export const saysWhere = (name: string): boolean =>
  PEOPLE_OR_PLACE.test(snake(name));

/** Whether it is an address something is fetched from or connected to, whoever it is for. */
export const saysPlace = (name: string): boolean => PLACE.test(snake(name));
