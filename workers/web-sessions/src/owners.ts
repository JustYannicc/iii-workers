// Which worker a site belongs to, and who may act on it.
//
// Any worker can call web-sessions, and the site id comes in the payload. Without owners, one
// worker could run steps, call endpoints or sign in as another worker's accounts, or register
// that worker's site again with more pages, endpoints or hosts. So a site id belongs to one
// worker, by the name the engine knows the caller by (read from the invocation, never from the
// payload), kept with the site's description in the registry (registry.ts):
//
// - a site id is the registering worker's own name, as a service worker is named for its
//   service, unless whoever runs the engine pins it to that worker in WEB_SESSIONS_SITE_OWNERS
//   (JSON by site id, the environment no worker can write); nobody squats another's id;
// - of two registrations at the same moment, the first compare-and-set wins;
// - after that every call about the site comes from its owner, except the account functions,
//   which the workers named in WEB_SESSIONS_MANAGERS (connect, by default) may call too: a person
//   connects and forgets accounts through connect's page;
// - a call that names no worker owns nothing and may act on nothing.
//
// A name is not an identity: once a site's worker has stopped, another program can connect under
// its name (the engine refuses a second live worker under one name). Owners are as strong as the
// engine's worker port; see the README's Trust section.
import { Context, Effect, Option, Schema } from "effect";
import { CurrentInvocation } from "iii-effect";

import { NotAllowed } from "./contracts.ts";
import type { Site } from "./contracts.ts";
import { putSite, siteEntry } from "./registry.ts";
import type { Entry } from "./registry.ts";

/** Reads a JSON object of strings from the environment; anything else is no entries at all. */
export const parseOwners = (
  given: string | undefined
): Readonly<Record<string, string>> => {
  try {
    const parsed: unknown = JSON.parse(given ?? "{}");
    return typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? Object.fromEntries(
          Object.entries(parsed).filter(
            (entry): entry is [string, string] =>
              typeof entry[1] === "string" && entry[1] !== ""
          )
        )
      : {};
  } catch {
    return {};
  }
};

const LOOPBACK_BRIDGE_HOSTS = new Set(["127.0.0.1", "[::1]", "localhost"]);

/** Whether an exact bridge origin uses HTTPS or literal loopback HTTP. */
export const isHandOverOrigin = (value: string): boolean => {
  try {
    const url = new URL(value);
    return (
      url.origin === value &&
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === "" &&
      url.username === "" &&
      url.password === "" &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" && LOOPBACK_BRIDGE_HOSTS.has(url.hostname)))
    );
  } catch {
    return false;
  }
};

/** Parses exact bridge origins, refusing an unsafe value without echoing it. */
export const parseHandOver = (
  given: string | undefined
): Readonly<Record<string, readonly string[]>> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(given ?? "{}");
  } catch {
    return {};
  }
  const entries = Schema.decodeUnknownOption(
    Schema.Record(Schema.String, Schema.Unknown)
  )(parsed);
  if (Option.isNone(entries)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(entries.value).flatMap(([worker, origins], entryIndex) => {
      if (!Array.isArray(origins)) {
        throw new TypeError(
          `WEB_SESSIONS_HAND_OVER entry ${entryIndex} must be an array of origins`
        );
      }
      const exact = origins.map((value, originIndex) => {
        const origin = Option.getOrUndefined(
          Schema.decodeUnknownOption(Schema.String)(value)
        );
        if (origin === undefined || !isHandOverOrigin(origin)) {
          throw new Error(
            `WEB_SESSIONS_HAND_OVER entry ${entryIndex} origin ${originIndex} must be HTTPS or HTTP on a loopback host`
          );
        }
        return origin;
      });
      return exact.length === 0 ? [] : [[worker, [...new Set(exact)]]];
    })
  );
};

/** Who runs the engine and what it decided: pinned owners and the account managers. */
export const Operator = Context.Reference<{
  readonly handOver: Readonly<Record<string, readonly string[]>>;
  readonly owners: Readonly<Record<string, string>>;
  readonly managers: readonly string[];
}>("web-sessions/Operator", {
  defaultValue: () => ({
    managers: (process.env.WEB_SESSIONS_MANAGERS ?? "connect")
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== ""),
    handOver: parseHandOver(process.env.WEB_SESSIONS_HAND_OVER),
    owners: parseOwners(process.env.WEB_SESSIONS_SITE_OWNERS),
  }),
});

/** The calling worker's name, as the engine gives it; undefined for a call that names none. */
export const callerName = Effect.gen(function* caller() {
  const named = (yield* CurrentInvocation)?.caller?.worker;
  return named === undefined || named === "" ? undefined : named;
});

/** Whether the calling worker is one of the account managers (connect). */
export const isManager = Effect.gen(function* manager() {
  const caller = yield* callerName;
  const { managers } = yield* Operator;
  return caller !== undefined && managers.includes(caller);
});

/** A site's owner: the operator's pin, else the worker that registered it. */
export const ownerOf = (site: string) =>
  Effect.gen(function* owner() {
    const pinned = (yield* Operator).owners[site];
    if (pinned !== undefined) {
      return Option.some(pinned);
    }
    return (yield* siteEntry(site)).pipe(Option.map((e) => e.value.owner));
  });

const refuse = (site: string, reason: string) =>
  Effect.fail(new NotAllowed({ reason, site }));

/**
 * Registers `site` for the calling worker: a new id only under the caller's own name or the
 * operator's pin, an existing one only by its owner. `check` sees what was kept before (to refuse
 * a move to other hosts); the entry is written by compare-and-set against what was read.
 */
export const registerAs = <E, R>(
  site: Site,
  check: (before: Option.Option<Entry>) => Effect.Effect<void, E, R>
) =>
  Effect.gen(function* registering() {
    const caller = yield* callerName;
    if (caller === undefined) {
      return yield* refuse(
        site.id,
        "a site is registered by the worker that serves it; this call names no worker"
      );
    }
    const pinned = (yield* Operator).owners[site.id];
    const before = yield* siteEntry(site.id);
    const owner = pinned ?? Option.getOrUndefined(before)?.value.owner;
    if (owner === undefined && caller !== site.id) {
      return yield* refuse(
        site.id,
        `a site id is its worker's own name: ${caller} may register ${caller}, or whoever runs the engine pins ${site.id} to it in WEB_SESSIONS_SITE_OWNERS`
      );
    }
    if (owner !== undefined && owner !== caller) {
      return yield* refuse(
        site.id,
        `${site.id} belongs to the worker ${owner}`
      );
    }
    yield* check(before.pipe(Option.map((e) => e.value)));
    const accounts = Option.getOrUndefined(before)?.value.accounts;
    const swapped = yield* putSite(
      Option.getOrNull(before.pipe(Option.map((e) => e.raw))),
      { ...(accounts === undefined ? {} : { accounts }), owner: caller, site }
    );
    return yield* swapped
      ? Effect.void
      : refuse(
          site.id,
          `${site.id} was registered by another call at the same moment; register again`
        );
  });

/**
 * Lets the calling worker act on `site`: its owner always; the account managers (connect) for
 * the account functions only. Fails NotAllowed for anyone else, a call that names no worker
 * included.
 */
export const authorise = (site: string, kind: "site" | "account") =>
  Effect.gen(function* authorising() {
    const caller = yield* callerName;
    if (caller === undefined) {
      return yield* refuse(
        site,
        "this call names no worker; only the worker that registered the site may act on it"
      );
    }
    if (kind === "account" && (yield* isManager)) {
      return yield* Effect.void;
    }
    const owner = yield* ownerOf(site);
    return yield* Option.contains(owner, caller)
      ? Effect.void
      : refuse(site, `${caller} does not own ${site}`);
  });

/** Which sites the calling worker may see the accounts of: all for a manager, else its own. */
export const visibleTo = Effect.gen(function* visible() {
  const caller = yield* callerName;
  if (yield* isManager) {
    return (_site: string) => Effect.succeed(true);
  }
  return (site: string) =>
    caller === undefined
      ? Effect.succeed(false)
      : ownerOf(site).pipe(
          Effect.map((owner) => Option.contains(owner, caller)),
          Effect.orElseSucceed(() => false)
        );
});
