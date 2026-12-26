// The question a person answers on connect's deliver page, kept until they answer it: one random,
// one-time token per showing of the page, bound to exactly what the page showed and to the
// Tailscale login it was shown to. An allow without a token, with one already used, with one for
// something else or answered by another login, allows nothing. Questions are few: three at most
// per delivery and fifty in all, the oldest going first, and each expires with sign_in_minutes.
import { randomBytes } from "node:crypto";

import { Clock, Effect, Option, Schema } from "effect";

import { Review } from "./declared-copy-records.ts";
import { TargetSchema } from "./delivery-rules.ts";
import type { Target } from "./delivery-rules.ts";
import { collection } from "./records.ts";
import { settings } from "./settings.ts";

const MOST_PER_DELIVERY = 3;
const MOST_IN_ALL = 50;

const OfferSchema = Schema.Struct({
  at: Schema.Finite,
  bindings: Schema.Array(Schema.String),
  expires_at: Schema.Finite,
  login: Schema.String,
  service: Schema.String,
  target: TargetSchema,
  token: Schema.String,
  /**
   * The id of the account the page showed: an answer after that account was removed, and another
   * stored under its name, allows nothing. Missing on a question from before connect kept it, which
   * is asked again.
   */
  account_id: Schema.optionalKey(Schema.String),
  /**
   * For a declared copy kept only on the person's allow: the account the page showed, by its
   * account_id and who it was signed in as. An answer for an account made again, or signed in as
   * someone else since, allows nothing.
   */
  on_allow: Schema.optionalKey(
    Schema.Struct({ ...Review.fields, scopes: Schema.String })
  ),
});
export type Offer = typeof OfferSchema.Type;

const offers = collection("connect.delivery-offers", OfferSchema);

const sameDelivery = (
  a: Offer,
  service: string,
  target: Target,
  login: string
) =>
  a.service === service &&
  a.target.account === target.account &&
  a.login === login;

/** A new question for `login`, good for as long as a sign-in is (sign_in_minutes). */
export const offer = Effect.fn("connect.offer")(function* offer(
  service: string,
  target: Target,
  bindings: readonly string[],
  login: string,
  about: Pick<Offer, "account_id" | "on_allow">
) {
  const { sign_in_minutes: minutes } = yield* settings.get;
  const at = yield* Clock.currentTimeMillis;
  // Expired ones go; then the oldest of this delivery's, and of all, beyond the caps.
  const live = (yield* offers.list).toSorted((a, b) => a.at - b.at);
  const expired = live.filter((each) => each.expires_at < at);
  const kept = live.filter((each) => each.expires_at >= at);
  const mine = kept.filter((each) =>
    sameDelivery(each, service, target, login)
  );
  const overMine = mine.slice(
    0,
    Math.max(0, mine.length - (MOST_PER_DELIVERY - 1))
  );
  const rest = kept.filter((each) => !overMine.includes(each));
  const overAll = rest.slice(0, Math.max(0, rest.length - (MOST_IN_ALL - 1)));
  yield* Effect.forEach(
    [...expired, ...overMine, ...overAll],
    (each) => offers.remove(each.token),
    { discard: true }
  );
  const token = randomBytes(24).toString("base64url");
  const asked: Offer = {
    ...about,
    at,
    bindings: [...bindings],
    expires_at: at + minutes * 60_000,
    login,
    service,
    target,
    token,
  };
  yield* offers.set(token, asked);
  return token;
});

/** The login a question was asked of, without answering it. */
export const askedOf = Effect.fn("connect.askedOf")(function* askedOf(
  token: string
) {
  if (!/^[A-Za-z0-9_-]{32}$/u.test(token)) {
    return Option.none<string>();
  }
  const asked = yield* offers.get(token);
  return Option.isSome(asked)
    ? Option.some(asked.value.login)
    : Option.none<string>();
});

/**
 * The question this token stands for, once, answered by the login it was asked of: taken, it is
 * gone. None when unknown, expired or asked of another login, which leaves it as it was.
 */
export const takeOffer = Effect.fn("connect.takeOffer")(function* takeOffer(
  token: string,
  login: string
) {
  if (!/^[A-Za-z0-9_-]{32}$/u.test(token)) {
    return Option.none<Offer>();
  }
  const asked = yield* offers.get(token);
  if (Option.isNone(asked) || asked.value.login !== login) {
    return Option.none<Offer>();
  }
  // Taken with compare-and-set: of two answers with the same token, only one finds it.
  const found = yield* offers.take(token);
  if (Option.isNone(found)) {
    return found;
  }
  return found.value.expires_at < (yield* Clock.currentTimeMillis)
    ? Option.none<Offer>()
    : found;
});
