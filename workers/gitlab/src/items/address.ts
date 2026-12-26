// What an item is called on every page: `kind:host/scope#key`, in lower case.
import type { Kind } from "../contracts/items-format.ts";
import { isNamedProject } from "../paths.ts";
import { invalid } from "./problems.ts";

export interface Address {
  readonly host: string;
  readonly iid: number;
  readonly kind: Kind;
  readonly scope: string;
}

export const idOf = ({ host, iid, kind, scope }: Address) =>
  `${kind}:${host}/${scope}#${iid}`.toLowerCase();

const ID =
  /^(?<kind>pull_request|issue):(?<host>[^/#\s]+)\/(?<scope>[^#\s]+)#(?<iid>[1-9]\d{0,9})$/u;

/** The parts of an id, or undefined for what is none. */
export const addressIn = (id: string): Address | undefined => {
  const { host, iid, kind, scope } = ID.exec(id)?.groups ?? {};
  return host === undefined ||
    scope === undefined ||
    !isNamedProject(scope) ||
    (kind !== "issue" && kind !== "pull_request")
    ? undefined
    : { host: host.toLowerCase(), iid: Number(iid), kind, scope };
};

export const notAnId = invalid(
  "This is no id of a GitLab item: one is kind:host/group/project#12, as gitlab::items::list gives it."
);

/** How GitLab writes the number: !12 for a merge request, #12 for an issue. */
export const labelOf = (kind: Kind, iid: number | string) =>
  `${kind === "issue" ? "#" : "!"}${iid}`;

/** What names an item on a page. */
export const named = (address: Address) => ({
  host: address.host,
  id: idOf(address),
  key: String(address.iid),
  kind: address.kind,
  label: labelOf(address.kind, address.iid),
  provider: "gitlab" as const,
  scope: address.scope,
});
