// Arguments that say where something goes, told by the last word of their name.

/** A person, or where one is reached. */
const PEOPLE = [
  "address",
  "addresses",
  "assignee",
  "assignees",
  "attendees?",
  "bcc",
  "boards?",
  "cc",
  "chats?",
  "emails?",
  "groups?",
  "conversations?",
  "guests?",
  "invitees?",
  "logins?",
  "members?",
  "participants?",
  "people",
  "person",
  "phones?",
  "phone_numbers?",
  "receivers?",
  "recipients?",
  "rooms?",
  "threads?",
  "to",
  "users?",
  "usernames?",
];
/** What a call opens or connects to. */
const PLACES = [
  "(?:callback|feed|host|ip|server|site|web)_address(?:es)?",
  "callbacks?",
  "channels?",
  "destinations?",
  "domains?",
  "endpoints?",
  "feeds?",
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

/** The places of these that a call opens over the network; a site or a channel is often only chosen. */
const OPENED = [
  "(?:callback|feed|host|ip|server|web)_address(?:es)?",
  "callbacks?",
  "endpoints?",
  "feeds?",
  "hosts?",
  "host_?names?",
  "href",
  "links?",
  "prox(?:y|ies)",
  "redirects?",
  "src",
  "uris?",
  "(?:uri|url)s?_(?:list|string|template|to_[a-z]+)",
  "urls?\\d*",
  "webhooks?",
  "websites?",
];

const endsIn = (words: readonly string[], after = "(?:_ids?)?") =>
  new RegExp(`(?:^|_|-)(?:${words.join("|")})${after}$`, "u");
const PLACE = endsIn(PLACES);
/** The id of a link is no link. */
const OPENS = endsIn(OPENED, "");
const PEOPLE_OR_PLACE = endsIn([...PEOPLE, ...PLACES]);

const snake = (name: string) =>
  name.replaceAll(/(?<=[a-z0-9])(?=[A-Z])/gu, "_").toLowerCase();

/** Whether an argument of that name is a recipient or an address. */
export const saysWhere = (name: string): boolean =>
  PEOPLE_OR_PLACE.test(snake(name));

/** Whether it is an address something is fetched from or connected to, whoever it is for. */
export const saysPlace = (name: string): boolean => PLACE.test(snake(name));

/** Whether it is an address the call opens, so that whoever runs it hears of the call. */
export const saysOpened = (name: string): boolean => OPENS.test(snake(name));
