// What an issue is called on every page: `issue:host/scope#key`, in lower case.
import { invalid } from "item-pages";

export interface Address {
  readonly host: string;
  /** As Jira writes it: SHOP-7. */
  readonly key: string;
}

/** The project's key, which an issue's begins with. */
export const scopeOf = (key: string) => key.slice(0, key.lastIndexOf("-"));

export const idOf = ({ host, key }: Address) =>
  `issue:${host}/${scopeOf(key)}#${key}`.toLowerCase();

const ID =
  /^issue:(?<host>[^/#\s]+)\/(?<scope>[a-z][a-z0-9_]*)#(?<key>\k<scope>-[1-9]\d{0,9})$/iu;

/** The parts of an id, or undefined for what is none. */
export const addressIn = (id: string): Address | undefined => {
  const { host, key } = ID.exec(id)?.groups ?? {};
  return host === undefined || key === undefined
    ? undefined
    : { host: host.toLowerCase(), key: key.toUpperCase() };
};

export const notAnId = invalid(
  "This is no id of a Jira issue: one is issue:host/KEY#KEY-12, as jira::items::list gives it."
);

/** What names an issue on a page. */
export const named = (address: Address) => ({
  host: address.host,
  id: idOf(address),
  key: address.key,
  kind: "issue" as const,
  label: address.key,
  provider: "jira",
  scope: scopeOf(address.key),
});
