// What a refusal says of an API that somebody has to switch on at the provider (api.switch), and the
// address of the page that does. Pure, so a worker's kit reads a refusal as connect does.
import type { Service } from "./contracts.ts";
import { codeIn } from "./error-code.ts";
import type { Refusal } from "./error-code.ts";

type Switched = Pick<Service, "api" | "errors">;

/** Whether a refusal's code says that the service's API is switched off. */
export const saysApiOff = (
  { api }: Pick<Service, "api">,
  status: number,
  code: string | undefined
): boolean =>
  status === 403 &&
  code !== undefined &&
  api.switch?.off.includes(code) === true;

/**
 * Whether an answer says that the service's API is switched off. Its body is read only where its
 * status leaves that open: most answers are none, and may be large.
 */
export const isApiOff = (service: Switched, answer: Refusal): boolean =>
  answer.status === 403 &&
  saysApiOff(service, answer.status, codeIn(service, answer));

/**
 * What the read of a service's API says of it: `off` by the provider's own code alone, `on` by any
 * answer the API itself gave, one that finds nothing included. `unknown` is a 403 for another cause:
 * the account may not read there, or its quota is spent, which says no longer that the API is off,
 * nor that it is on. A 401, a 429 and trouble at the service may come before the API is reached, and say nothing.
 */
export const apiStateIn = (
  service: Switched,
  answer: Refusal
): "off" | "on" | "unknown" | undefined => {
  const { status } = answer;
  if (status === 403) {
    return isApiOff(service, answer) ? "off" : "unknown";
  }
  const reached =
    (status >= 200 && status < 300) || status === 400 || status === 404;
  return reached ? "on" : undefined;
};

/** The number of the project an OAuth client belongs to, where its ID begins with one, as Google's do. */
export const projectOf = (clientId: string | undefined) =>
  /^(?<project>[1-9]\d{0,24})[-.]/u.exec(clientId ?? "")?.groups?.project;

/** The page that switches on exactly these services' APIs; none where the app's project is not known. */
export const switchOnAt = (
  services: readonly Pick<Service, "api">[],
  clientId: string | undefined
): string | undefined => {
  const switches = services.flatMap(({ api }) => api.switch ?? []);
  const page = switches[0]?.page;
  const project = projectOf(clientId);
  if (
    page === undefined ||
    (project === undefined && page.includes("{project}"))
  ) {
    return undefined;
  }
  const names = [...new Set(switches.map(({ name }) => name))].toSorted();
  return page
    .replaceAll("{apis}", names.join(","))
    .replaceAll("{project}", project ?? "");
};
