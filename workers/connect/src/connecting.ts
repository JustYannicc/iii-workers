// What a service's description tells a person about connecting it (`connecting`): where each thing
// it asks for comes from, why it cannot be connected yet, or the service whose row it is drawn on.
// Checked at registration: an address is an https page with no user in it, words are words with no
// address in them, and a field named is one the key asks for.
import type { Service } from "./contracts.ts";

/** Words that hold an address: a scheme, or anything the page would turn into a link. */
const HOLDS_ADDRESS = /:\/\/|www\./iu;

/** Why one `GetIt` cannot be taken, if it cannot. */
const whyNotGetIt = (
  at: string,
  given: { readonly how?: string; readonly url?: string }
): string | undefined => {
  if (given.how === undefined && given.url === undefined) {
    return `connecting.${at} says where with url, how or both`;
  }
  if (given.how !== undefined && HOLDS_ADDRESS.test(given.how)) {
    return `connecting.${at}.how is words; an address goes in url`;
  }
  if (given.url === undefined) {
    return undefined;
  }
  const url = URL.canParse(given.url) ? new URL(given.url) : undefined;
  return url === undefined ||
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== ""
    ? `connecting.${at}.url is an https page with no user or password in it`
    : undefined;
};

/** Why a service's `connecting` cannot be taken, if it cannot. */
export const whyNotConnecting = (service: Service): string | undefined => {
  const { connecting } = service;
  if (connecting === undefined) {
    return undefined;
  }
  if (
    connecting.not_yet !== undefined &&
    HOLDS_ADDRESS.test(connecting.not_yet)
  ) {
    return "connecting.not_yet is words, with no address in them";
  }
  if (connecting.part_of === service.id) {
    return "connecting.part_of names another service, not this one";
  }
  const asked =
    service.auth.type === "api_key"
      ? (service.auth.fields ?? []).map(({ name }) => name)
      : [];
  const unasked = Object.keys(connecting.fields_from ?? {}).find(
    (name) => !asked.includes(name)
  );
  if (unasked !== undefined) {
    return `connecting.fields_from names ${unasked}, which auth.fields does not ask for`;
  }
  const places = [
    ["app_from", connecting.app_from],
    ["key_from", connecting.key_from],
    ["site_from", connecting.site_from],
    ...Object.entries(connecting.fields_from ?? {}).map(
      ([name, from]) => [`fields_from.${name}`, from] as const
    ),
  ] as const;
  for (const [at, from] of places) {
    const why = from === undefined ? undefined : whyNotGetIt(at, from);
    if (why !== undefined) {
      return why;
    }
  }
  return undefined;
};
