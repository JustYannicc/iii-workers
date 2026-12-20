// Which vault references may sign an account in. web-sessions can read every session it keeps
// and every login granted to it, and a sign-in types what it reads into the site's form. A
// caller that registered a site on its own host could otherwise name another site's session or
// login as "the password" and receive it typed into its page. So a login reference:
//
// - is given only by an account manager (Connect, acting for the person on its page), never by a
//   service worker;
// - is `secret://` (the vault), never `env://` (web-sessions' own environment);
// - never names a secret under web-sessions' own names, where sessions and its registry are;
// - is bound to the account that first used it, in the registry (not `state`), and refused for
//   any other until that account is forgotten.
//
// The binding is made when a manager signs an account in, and checked, never made, before every
// sign-in from the vault: an account record in `state` that names another login is refused.
import { Effect, Option } from "effect";

import manifest from "../package.json" with { type: "json" };
import { NotAllowed } from "./contracts.ts";
import type { Login, Site } from "./contracts.ts";
import { bindLogin, loginHolder, unbindLogin } from "./registry.ts";
import { hostsOf } from "./rules.ts";

const parts = (login: Login): [string, string][] => [
  ["username", login.username],
  ["password", login.password],
  ...(login.one_time_code === undefined
    ? []
    : [["one_time_code", login.one_time_code] as [string, string]]),
];

/** The secret's name a reference points at, in lower case; undefined for anything but the vault. */
export const vaultName = (ref: string): string | undefined => {
  const match = /^secret:\/\/(?<name>.+)$/iu.exec(ref);
  return match?.groups?.name?.toLowerCase();
};

const refuse = (site: string, reason: string) =>
  Effect.fail(new NotAllowed({ reason, site }));

/**
 * Lets `login` sign `account` in to `site`. With `bind` (a manager's sign-in), a reference nobody
 * holds is bound to the account; without it (a renewal), each must already be bound to it.
 * NotAllowed names which part of the login was refused, never the reference itself.
 */
export const loginAllowed = (
  described: Site,
  account: string,
  login: Login,
  bind: boolean
) =>
  Effect.gen(function* allowed() {
    const site = described.id;
    const hosts = [...hostsOf(described)];
    for (const [part, ref] of parts(login)) {
      const name = vaultName(ref);
      if (name === undefined) {
        return yield* refuse(
          site,
          `the ${part} is not a vault reference (secret://NAME)`
        );
      }
      if (name.startsWith(manifest.name.toLowerCase())) {
        return yield* refuse(
          site,
          `the ${part} names a secret web-sessions keeps for itself`
        );
      }
      const holder = yield* loginHolder(name, site);
      if (Option.isNone(holder) && !bind) {
        return yield* refuse(
          site,
          `the ${part} was never given for this account by Connect`
        );
      }
      const bound =
        Option.isNone(holder) &&
        (yield* bindLogin(name, { account, hosts, site }));
      // Not bound now: someone holds it (or took it at the same moment); is it this account?
      const seen = Option.isSome(holder)
        ? holder
        : yield* loginHolder(name, site);
      const now = bound ? Option.none() : seen;
      const mine =
        bound ||
        Option.exists(
          now,
          (h) => h.value.site === site && h.value.account === account
        );
      if (!mine) {
        return yield* refuse(
          site,
          `the ${part} already signs in another account; forget that account first`
        );
      }
      // Never typed into a host the site did not name when Connect gave the login.
      const given = Option.getOrUndefined(now)?.value.hosts ?? hosts;
      const strays = hosts.filter((h) => !given.includes(h));
      if (strays.length > 0) {
        return yield* refuse(
          site,
          `the site now names ${strays.join(", ")}, which the ${part} was not given for; forget the account and sign it in again`
        );
      }
    }
    return yield* Effect.void;
  });

/** Releases the references an account held, when it is forgotten. */
const namesOf = (login: Login | undefined) =>
  login === undefined
    ? []
    : parts(login).flatMap(([, ref]) =>
        Option.toArray(Option.fromUndefinedOr(vaultName(ref)))
      );

/** Gives back the references of `login` that none of `kept` names, one reference at a time. */
export const releaseUnused = (
  site: string,
  account: string,
  login: Login | undefined,
  kept: readonly (Login | undefined)[]
) => {
  const used = new Set(kept.flatMap(namesOf));
  return releaseNames(
    site,
    account,
    namesOf(login).filter((name) => !used.has(name))
  );
};

export const releaseLogin = (site: string, account: string, login: Login) =>
  releaseNames(site, account, namesOf(login));

const releaseNames = (
  site: string,
  account: string,
  names: readonly string[]
) =>
  Effect.forEach(
    names,
    (name) =>
      loginHolder(name, site).pipe(
        Effect.flatMap((holder) =>
          Option.exists(
            holder,
            (h) => h.value.site === site && h.value.account === account
          )
            ? unbindLogin(name)
            : Effect.void
        ),
        Effect.ignore
      ),
    { discard: true }
  );
