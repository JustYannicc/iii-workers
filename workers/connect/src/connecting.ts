// What a service's description tells a person about connecting it (`connecting`): where each thing
// it asks for comes from, why it cannot be connected yet, whether each account needs an OAuth app of
// its own, what works without an account, or the service whose row it is drawn on.
// Checked at registration: an address is an https page with no user in it, words are words with no
// address in them (the way to a redirect address, and what a sign-in adds, go on in a sentence, so they
// have no full stop), and
// a field named is one the key asks for.
import type { Service } from "./contracts.ts";
import { newAppProblem } from "./new-app-link.ts";
import { say } from "./said.ts";
import type { Said } from "./said.ts";
import { isProvidersPage } from "./service-choice.ts";

/** Words that hold an address: a scheme, or anything the page would turn into a link. */
const HOLDS_ADDRESS = /:\/\/|www\./iu;

/** A page on the account's own address: that address is the whole host. */
const SITE_HOST = /^https:\/\/\{site\}(?=\/)/u;

/** Why one `GetIt` cannot be taken, if it cannot. */
const whyNotGetIt = (
  /** Which part it is, in connect's words: never a field's own name. */
  at: Said,
  given: { readonly how?: string; readonly url?: string },
  /** The key's page of a service whose accounts each have an address, where the page may be. */
  onSite = false
): Said | undefined => {
  if (given.how === undefined && given.url === undefined) {
    return say("connecting.where", { at });
  }
  if (given.how !== undefined && HOLDS_ADDRESS.test(given.how)) {
    return say("connecting.how-words", { at });
  }
  if (given.url === undefined) {
    return undefined;
  }
  const page = onSite
    ? given.url.replace(SITE_HOST, "https://example.com")
    : given.url;
  const url = URL.canParse(page) ? new URL(page) : undefined;
  return url === undefined ||
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    page.includes("{")
    ? say("connecting.url-https", { at })
    : undefined;
};

/** Whether words that go on in a sentence hold an address or end one. */
const breaksSentence = (words: string | undefined): boolean =>
  words !== undefined &&
  (HOLDS_ADDRESS.test(words) || words.trimEnd().endsWith("."));

/**
 * Why the way to an app's redirect address, or a prefilled page for a new app, cannot be taken, if
 * one cannot.
 */
const whyNotAppFrom = ({ connecting }: Service): Said | undefined => {
  const way = connecting?.app_from?.redirect_in;
  if (breaksSentence(way)) {
    return say("connecting.redirect-in-words");
  }
  const given = connecting?.app_from?.new_app;
  if (given === undefined) {
    return undefined;
  }
  const problem = newAppProblem(given);
  if (problem === "address") {
    return say("connecting.new-app-address");
  }
  if (problem === "long") {
    return say("connecting.new-app-long");
  }
  return problem === "placeholder"
    ? say("connecting.new-app-placeholder")
    : whyNotGetIt(say("connecting.at.new-app"), given);
};

/**
 * What a name is not drawn with: a control or format character, which a person cannot see, and a dot
 * inside a word, as a host name without a scheme has.
 */
const NOT_PLAIN = /\p{C}|[\p{L}\p{N}]\.[\p{L}\p{N}]/u;

/** Why what a service says works without an account cannot be taken, its read's owner aside. */
const whyNotWithout = ({ connecting, suite }: Service): Said | undefined => {
  if (connecting?.without === undefined) {
    return undefined;
  }
  const { has } = connecting.without;
  if (has.trim() === "" || breaksSentence(has) || NOT_PLAIN.test(has)) {
    return say("connecting.without-words");
  }
  // Its row is the suite's, where the entry would speak for services it says nothing of.
  if (suite !== undefined) {
    return say("connecting.without-suite");
  }
  if (connecting.part_of !== undefined) {
    return say("connecting.without-part-of");
  }
  return connecting.adds === undefined
    ? say("connecting.without-adds")
    : undefined;
};

/** Why the page that keeps a sign-in from ending cannot be drawn as a link, if it cannot. */
export const whyNotEndsEarly = (service: Service): Said | undefined => {
  if (service.ends_early === undefined) {
    return undefined;
  }
  const url = service.ends_early.at.replaceAll("{project}", "1");
  return (
    whyNotGetIt(say("connecting.at.ends-early"), { url }) ??
    // Any worker may describe a service, and the page is one people trust with their sign-ins.
    (isProvidersPage(service, url) ? undefined : say("connecting.not-its-page"))
  );
};

/** Why a service's `connecting` cannot be taken, if it cannot. */
export const whyNotConnecting = (service: Service): Said | undefined => {
  const { connecting } = service;
  if (connecting === undefined) {
    return undefined;
  }
  if (
    connecting.not_yet !== undefined &&
    HOLDS_ADDRESS.test(connecting.not_yet)
  ) {
    return say("connecting.not-yet-words");
  }
  if (breaksSentence(connecting.adds)) {
    return say("connecting.adds-words");
  }
  if (connecting.part_of === service.id) {
    return say("connecting.part-of");
  }
  const without = whyNotWithout(service);
  if (without !== undefined) {
    return without;
  }
  if (
    connecting.app_per_account === true &&
    !(service.auth.type === "oauth2" && service.auth.client.type === "operator")
  ) {
    return say("connecting.app-per-account");
  }
  const asked =
    service.auth.type === "api_key"
      ? (service.auth.fields ?? []).map(({ name }) => name)
      : [];
  const unasked = Object.keys(connecting.fields_from ?? {}).find(
    (name) => !asked.includes(name)
  );
  if (unasked !== undefined) {
    return say("connecting.fields-from-unasked");
  }
  const places = [
    [say("connecting.at.app-from"), connecting.app_from],
    [say("connecting.at.key-from"), connecting.key_from],
    [say("connecting.at.site-from"), connecting.site_from],
    ...Object.values(connecting.fields_from ?? {}).map(
      (from) => [say("connecting.at.field"), from] as const
    ),
  ] as const;
  for (const [at, from] of places) {
    const why =
      from === undefined
        ? undefined
        : whyNotGetIt(
            at,
            from,
            from === connecting.key_from && service.site?.kind === "host"
          );
    if (why !== undefined) {
      return why;
    }
  }
  return whyNotAppFrom(service);
};
