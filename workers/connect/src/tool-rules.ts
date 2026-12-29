// What a description's api.tools must be for connect to take it.
import * as Predicate from "effect/Predicate";

import { safeAddress } from "./addresses.ts";
import type { Service } from "./contracts.ts";
import { say } from "./said.ts";
import type { Said } from "./said.ts";
import type { ServiceTools } from "./service-tools.ts";

const POINTER = /^(?:\/(?:[^~/]|~[01])*)+$/u;

/** One plain address: nothing in it to fill in, no credentials, and nothing after its path. */
const isServer = (address: string): boolean => {
  if (!URL.canParse(address) || !safeAddress(address)) {
    return false;
  }
  const { hash, href, password, search, username } = new URL(address);
  return href === address && `${hash}${password}${search}${username}` === "";
};

const isTimeZone = (zone: string): boolean => {
  try {
    return Intl.DateTimeFormat("en", { timeZone: zone }) !== undefined;
  } catch {
    return false;
  }
};

const areErrors = (errors: ServiceTools["errors"]): boolean => {
  if (errors === undefined) {
    return true;
  }
  const { administrator, at, codes, limit, person, status_at } = errors;
  return (
    at.every((each) => POINTER.test(each)) &&
    (status_at === undefined || POINTER.test(status_at)) &&
    [administrator, limit, person].every(
      (says) =>
        says === undefined || says.codes.every((code) => codes.includes(code))
    )
  );
};

const isDay = ({ day, names }: ServiceTools): boolean =>
  day === undefined ||
  (isTimeZone(day.time_zone) &&
    Object.keys(day.counts ?? {}).every((name) => names.includes(name)));

/** Why `api.tools` cannot be taken, if it cannot. */
export const whyNotTools = ({ api, auth, site }: Service): Said | undefined => {
  const { discovered, secret_answers: secret, tools, withhold } = api;
  if (tools === undefined) {
    return undefined;
  }
  return auth.type === "oauth2" &&
    isServer(tools.url) &&
    new Set(tools.scopes).size === (tools.scopes ?? []).length &&
    new Set(tools.names).size === tools.names.length &&
    areErrors(tools.errors) &&
    isDay(tools) &&
    // One address for every account cannot be each account's own.
    site === undefined &&
    // Key material and listed items' tokens are kept from callers by path, which no tool has.
    (secret ?? []).length === 0 &&
    discovered === undefined &&
    // A field withheld from every answer cannot be found in the text a tool answers with.
    (withhold ?? []).every((entry) => !Predicate.isString(entry))
    ? undefined
    : say("tools.description");
};
