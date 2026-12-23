// Which of a site's origins a call acts on. A call may name one (`origin`): its pages, paths and
// endpoints without a host of their own then go there, as they go to the first origin otherwise.
// A site whose origins each sign in on a provider of their own (`sign_in_at`) keeps, in each
// session, the origins it was signed in on, and a call on another is refused before any page.
import { Context, Effect, Option, Schema } from "effect";

import { NeedsPerson, NotAllowed } from "./contracts.ts";
import type { Site } from "./contracts.ts";
import { holdsAnything } from "./saved.ts";
import type { Saved } from "./store.ts";

/**
 * The origin a call names as the site's description knows it. Itself on an engine; a test's
 * scripted site serves each origin at a local address and maps the description's names to it.
 */
export const OriginAlias = Context.Reference<(origin: string) => string>(
  "web-sessions/OriginAlias",
  { defaultValue: () => (origin: string) => origin }
);

/**
 * A site as a call on one of its origins sees it: that origin first, and the origins as
 * registered kept beside them. Internal: no schema names `registered_origins`, so it is never sent
 * or stored, and a copy of the site (`{ ...site }`) carries it along.
 */
interface SeenFrom extends Site {
  readonly registered_origins: readonly string[];
}

/** The site's origins as registered, whichever origin a call put first. */
/** What `registeredOf` reads from a site a call sees from another of its origins. */
const Registered = Schema.Struct({
  registered_origins: Schema.Array(Schema.String),
});

const registeredOf = (site: Site): readonly string[] =>
  Option.match(Schema.decodeUnknownOption(Registered)(site), {
    onNone: () => site.origins,
    onSome: (seen) => seen.registered_origins,
  });

/** The site's first origin as registered, whichever origin a call put first. */
export const firstOrigin = (site: Site): string => registeredOf(site)[0] ?? "";

/** The site as a call on `home` sees it: that origin first. `home` is one of its origins. */
export const reorder = (site: Site, home: string): Site => {
  if (home === site.origins[0] || !site.origins.includes(home)) {
    return site;
  }
  const seen: SeenFrom = {
    ...site,
    origins: [home, ...site.origins.filter((o) => o !== home)],
    registered_origins: registeredOf(site),
  };
  return seen;
};

/** The origin a call names, as the description knows it; undefined when it names none. */
export const namedOrigin = (origin: string | undefined) =>
  Effect.gen(function* named() {
    const alias = yield* OriginAlias;
    return origin === undefined ? undefined : alias(origin);
  });

/**
 * The site as a call on `origin` sees it, or NotAllowed, with nothing sent, when `origin` is not
 * exactly one of the site's origins. Without one, the site as registered.
 */
export const atOrigin = (site: Site, origin: string | undefined) =>
  Effect.gen(function* at() {
    const home = yield* namedOrigin(origin);
    if (home === undefined) {
      return site;
    }
    if (!site.origins.includes(home)) {
      return yield* new NotAllowed({
        reason: `${origin} is not one of the site's origins; nothing was sent`,
        site: site.id,
      });
    }
    return reorder(site, home);
  });

/**
 * The site as a JSON call or a download on `origin` sees it. The host of an endpoint the
 * description declares there for this method and path picks that endpoint, as ever, and leaves the
 * site as registered; any other of the site's origins is the call's home, where endpoints without
 * a host of their own go. Any other host is NotAllowed, with nothing sent.
 */
export const forCall = (
  site: Site,
  call: { readonly method: string; readonly path: string },
  origin: string | undefined,
  pathMatches: (pattern: string, path: string) => boolean
) => {
  const declaredThere = site.endpoints.some(
    (e) =>
      e.origin === origin &&
      e.method === call.method &&
      pathMatches(e.path, call.path)
  );
  if (origin === undefined || declaredThere) {
    return Effect.succeed(site);
  }
  return site.origins.includes(origin)
    ? Effect.succeed(reorder(site, origin))
    : Effect.fail(
        new NotAllowed({
          reason: `${origin} is not one of the site's origins; nothing was sent`,
          site: site.id,
        })
      );
};

/** Where the site's first origin signs in, when the site says it signs in elsewhere. */
export const providerOf = (site: Site): string | undefined => {
  const [home] = site.origins;
  return home === undefined ? undefined : site.sign_in_at?.[home];
};

/** Every origin `sign_in_at` names, as one that signs in or as a provider. */
const named = (site: Site) =>
  new Set(Object.entries(site.sign_in_at ?? {}).flat());

/**
 * The origins of the first origin's sign-in: itself, its provider, and every origin `sign_in_at`
 * names neither way. Without `sign_in_at`, all of them.
 */
export const familyOf = (site: Site): readonly string[] => {
  const others = named(site);
  const provider = providerOf(site);
  return site.origins.filter(
    (o) => o === site.origins[0] || o === provider || !others.has(o)
  );
};

/**
 * Whether a page on `origin` can say the account is signed in on the site's first origin: that
 * origin, or another of the site's that `sign_in_at` does not name (a provider, another store).
 */
export const speaksFor = (site: Site, origin: string): boolean =>
  origin === site.origins[0] ||
  (site.origins.includes(origin) && !named(site).has(origin));

/** The origins a sign-in can be for: the first, and each `sign_in_at` names as signing in. */
export const homesOf = (site: Site): readonly string[] => [
  ...new Set([firstOrigin(site), ...Object.keys(site.sign_in_at ?? {})]),
];

/**
 * The origins a session was signed in on: as it records them, or for one saved before it did,
 * the site's first origin (the only one a sign-in went to then).
 */
export const signedInOn = (site: Site, saved: Saved): readonly string[] =>
  saved.signed_in_on ?? (holdsAnything(saved) ? [firstOrigin(site)] : []);

/** A session just signed in on the site's first origin, recorded with the others it holds. */
export const signedInHere = (site: Site, base: Saved, saved: Saved): Saved => ({
  ...saved,
  signed_in_on: [
    ...new Set([...signedInOn(site, base), site.origins[0] ?? ""]),
  ],
});

/**
 * The session a sign-in starts from: empty, as ever, for a site whose origins share one sign-in;
 * the stored one for a site whose origins sign in on their own, so signing in on one store keeps
 * the others.
 */
export const signInBase = (
  site: Site,
  stored: Saved | undefined,
  empty: Saved
) => (site.sign_in_at === undefined || stored === undefined ? empty : stored);

/**
 * NeedsPerson, before any page is opened, when the site's origins sign in on their own and the
 * session was never signed in on the one this call is on. The account itself is not marked: it
 * may be signed in on another.
 */
export const signedInThere = (
  site: Site,
  account: string,
  saved: Saved,
  /** The origin as the call named it, for the message. */
  asNamed: string | undefined
) => {
  const home = site.origins[0] ?? "";
  const there = asNamed ?? home;
  if (site.sign_in_at === undefined || !homesOf(site).includes(home)) {
    return Effect.void;
  }
  const on = signedInOn(site, saved);
  if (on.includes(home)) {
    return Effect.void;
  }
  return Effect.fail(
    new NeedsPerson({
      account,
      fix: `signed in on ${on.length === 0 ? "no origin" : on.join(" and ")} and not on ${there}: sign in on ${there} with web-sessions::accounts::sign-in (origin ${there}), then finish in iii's Browser app`,
      site: site.id,
      why: "never_signed_in",
    })
  );
};

/** The site seen from the first origin the session was signed in on: where it is checked. */
export const atSignedIn = (site: Site, saved: Saved): Site => {
  if (site.sign_in_at === undefined) {
    return site;
  }
  const first = signedInOn(site, saved).find((o) => site.origins.includes(o));
  return first === undefined ? site : reorder(site, first);
};

const hostOf = (origin: string) =>
  URL.parse(origin)?.host.replace(/^www\./u, "");

/**
 * The app's own page is on the site's first origin, with or without www. Another origin of the
 * site can be its sign-in provider, and reading that says nothing of the app.
 */
export const isOwn = (site: Site, origin: string) =>
  site.origins.includes(origin) &&
  hostOf(origin) === hostOf(site.origins[0] ?? "");
