// What a login offers and gives for a page, the same whichever way 1Password is reached.
import { Option, Redacted, Result } from "effect";
import { totp } from "iii-effect-adapters/one-time-code";

import type { findLogins, LoginPart, releaseLogin } from "./contracts.ts";
import { TAG } from "./item.ts";
import type { Login, LoginOverview } from "./login-item.ts";
import { reaches } from "./sites.ts";

/** More logins for one site than a person picks from in a list. */
export const MOST_OFFERED = 20;

/** Never one of the secrets this worker keeps, should they share a vault. */
export const fits = (login: LoginOverview, page: URL) =>
  !login.tags.includes(TAG) && reaches(login.websites, page);

const partsOf = (login: Login): (typeof LoginPart.Type)[] => [
  ...(login.username === undefined ? [] : (["username"] as const)),
  ...(login.password === undefined ? [] : (["password"] as const)),
  ...(login.code === undefined && login.currentCode === undefined
    ? []
    : (["code"] as const)),
];

type Mutable<A> = { -readonly [K in keyof A]: A[K] };
export type Offer = Extract<
  typeof findLogins.output.Type,
  { readonly logins: unknown }
>["logins"][number];
export type Released = Exclude<
  typeof releaseLogin.output.Type,
  { readonly error: unknown }
>;

/**
 * What the person is shown of a login. One without a password is shown too: it is an account of
 * theirs at this site, signed in with another one.
 */
export const offerOf = (id: string, title: string, login: Login): Offer => {
  const { signInWith, username } = login;
  const offer: Mutable<Offer> = { id, parts: partsOf(login), title };
  if (username !== undefined) {
    offer.username = username;
  }
  if (signInWith !== undefined) {
    const { account, provider } = signInWith;
    offer.sign_in_with =
      account === undefined ? { provider } : { account, provider };
  }
  return offer;
};

/** The current code of a seed; undefined for a seed that is none, which is the item's fault. */
const codeAt = (seed: Redacted.Redacted, now: number) =>
  Result.try(() => totp(Redacted.value(seed), now)).pipe(
    Result.getSuccess,
    Option.getOrUndefined
  );

/** The asked parts of a login, at `now`; undefined when it does not hold them all. */
export const releasedOf = (
  login: Login,
  parts: readonly (typeof LoginPart.Type)[],
  now: number
): Released | undefined => {
  const { code, currentCode, password, username } = login;
  const released: Mutable<Released> = {};
  if (parts.includes("username") && username !== undefined) {
    released.username = username;
  }
  if (parts.includes("password") && password !== undefined) {
    released.password = Redacted.value(password);
  }
  if (parts.includes("code")) {
    const current =
      currentCode === undefined
        ? code && codeAt(code, now)
        : Redacted.value(currentCode);
    if (current !== undefined) {
      released.code = current;
    }
  }
  const whole = parts.every((part) => released[part] !== undefined);
  return parts.length > 0 && whole ? released : undefined;
};
