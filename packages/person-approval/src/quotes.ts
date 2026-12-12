/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The quote half: what a spending function will do, and for how much, pinned before the person
// is asked. A worker first offers a quote (a function that changes nothing returns its id, what it
// shows and its total); the spending function then takes the quote id and the total as its
// arguments, so the person approves exactly that, and `spend` checks the person's approval, then
// the quote: offered to this function and account, unused, unexpired, the same as what the call
// gives, and used up now with a compare-and-set, once.
//
// Quotes are kept in iii's state worker, in the worker's own scope, which any worker on the engine
// can write. Each is signed with a key that lives only in this worker's memory, `used` included,
// so a quote changed by anyone else (another cart, another total, a spent quote set back to unused)
// is refused, never spent. The key is one process's: a restart forgets it, and a second copy of the
// worker has its own, so a quote is spent at the copy that offered it, and quotes from before a
// restart are refused: quote again.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { DateTime, Duration, Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import {
  stateGet,
  stateKeys,
  stateSet,
  stateSwap,
  stateTake,
} from "iii-effect/state";

import { requirePersonApproval } from "./approval.ts";
import { QuoteRefused } from "./contract.ts";
import type { QuoteReason } from "./contract.ts";
import type { ApprovalSpec } from "./proofs/person-approved.ts";

/**
 * A quote as kept: which function may use it, for which account, until when, what the person
 * approves (`shown`), the total in the currency's smallest unit, and what only the worker needs
 * (`kept`, such as a cart's id, never a payment method itself).
 */
export const Offer = Schema.Struct({
  account: Schema.optionalKey(Schema.String),
  expires: Schema.String,
  function: Schema.String,
  kept: Schema.Record(Schema.String, Schema.String),
  quote: Schema.String,
  shown: Schema.Record(Schema.String, Schema.Json),
  signature: Schema.String,
  total: Schema.Int,
  type: Schema.Literal("quote"),
  used: Schema.Boolean,
});
export type Offer = typeof Offer.Type;

/** This worker's signing key; never stored, never sent. */
const KEY = randomBytes(32);

/** JSON with object keys sorted, so equal values compare equal whatever order they came in. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, child: unknown) =>
    typeof child === "object" && child !== null && !Array.isArray(child)
      ? Object.fromEntries(
          Object.entries(child).toSorted(([a], [b]) =>
            Buffer.compare(Buffer.from(a), Buffer.from(b))
          )
        )
      : child
  );

const sign = (offer: Omit<Offer, "signature">) =>
  createHmac("sha256", KEY).update(canonical(offer)).digest("base64url");

const signedBy = (offer: Offer) => {
  const { signature, ...signed } = offer;
  const expected = Buffer.from(sign(signed));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
};

const keyOf = (quote: string) => `quote:${quote}`;
/** Where `sweep` remembers the last key it read, so the next run goes on from there. */
const CURSOR = "sweep:cursor";

const refused = (
  quote: string,
  reason: QuoteReason,
  changed: readonly string[] = []
) =>
  new QuoteRefused({
    changed,
    message: {
      changed: `The call does not match quote ${quote} (${changed.join(", ")}); nothing was done. Quote again.`,
      expired: `Quote ${quote} has expired; nothing was done. Quote again.`,
      unknown: `Quote ${quote} was not offered for this function and account, or this worker restarted since; nothing was done. Quote again.`,
      used: `Quote ${quote} was already used; nothing was done. Quote again.`,
    }[reason],
    quote,
    reason,
  });

/**
 * Quotes kept in `scope` of iii's state worker, each good for `minutes` (read per offer, so it
 * can be a setting). A failing state worker fails the call (a defect): nothing here is guessed.
 */
export const quotes = <R>(options: {
  readonly scope: string;
  /** How long a quote holds, read at each offer (a setting, say). */
  readonly minutes: Effect.Effect<number, never, R>;
}) => {
  const { scope } = options;
  const raw = (key: string) =>
    call(stateGet, { key, scope }).pipe(Effect.orDie);

  /** Keep a new quote for `spec`; its id and expiry go back to the caller, with what it shows. */
  const offer = (input: {
    readonly spec: { readonly id: string };
    readonly account?: string | undefined;
    /** What the person approves; JSON only (anything else is a defect). */
    readonly shown: Readonly<Record<string, unknown>>;
    readonly kept?: Readonly<Record<string, string>>;
    readonly total: number;
  }) =>
    Effect.gen(function* offering() {
      const minutes = yield* options.minutes;
      const now = yield* DateTime.now;
      const expires = DateTime.formatIso(
        DateTime.addDuration(now, Duration.minutes(minutes))
      );
      const quote = crypto.randomUUID();
      const signed = {
        ...(input.account === undefined ? {} : { account: input.account }),
        expires,
        function: input.spec.id,
        kept: { ...input.kept },
        quote,
        shown: Schema.decodeUnknownSync(
          Schema.Record(Schema.String, Schema.Json)
        )(input.shown),
        total: input.total,
        type: "quote" as const,
      };
      const value = Schema.encodeSync(Offer)({
        ...signed,
        signature: sign({ ...signed, used: false }),
        used: false,
      });
      yield* call(stateSet, { key: keyOf(quote), scope, value }).pipe(
        Effect.orDie
      );
      return { expires, quote };
    });

  /**
   * In the spending function's handler, first: the person approved exactly this call (see
   * `requirePersonApproval`), then the quote is checked and spent. `shown` is what the call gives
   * for the quote's shown fields; one that differs fails with `QuoteRefused` `changed`, naming it.
   * Returns the quote as offered, with the person's approval of the call as `approval`: the same
   * proof `requirePersonApproval` returns, handed back only once the quote is spent too.
   */
  const spend = <S extends ApprovalSpec>(
    spec: S,
    given: {
      readonly quote: string;
      readonly total: number;
      readonly account?: string | undefined;
    },
    shown: Readonly<Record<string, unknown>>
  ) =>
    Effect.gen(function* spending() {
      const approval = yield* requirePersonApproval(spec);
      const key = keyOf(given.quote);
      const stored = yield* raw(key);
      const found = Option.getOrUndefined(
        Schema.decodeUnknownOption(Offer)(stored)
      );
      if (
        found === undefined ||
        !signedBy(found) ||
        found.quote !== given.quote ||
        found.function !== spec.id ||
        found.account !== given.account
      ) {
        return yield* refused(given.quote, "unknown");
      }
      if (found.used) {
        return yield* refused(given.quote, "used");
      }
      if (
        DateTime.isGreaterThan(
          yield* DateTime.now,
          DateTime.makeUnsafe(found.expires)
        )
      ) {
        return yield* refused(given.quote, "expired");
      }
      const changed = Object.keys(found.shown).filter(
        (field) => canonical(shown[field]) !== canonical(found.shown[field])
      );
      if (given.total !== found.total) {
        changed.push("total");
      }
      if (changed.length > 0) {
        return yield* refused(given.quote, "changed", changed);
      }
      const { signature: _was, ...spent } = { ...found, used: true };
      const usedUp = Schema.encodeSync(Offer)({
        ...spent,
        signature: sign(spent),
      });
      const { swapped } = yield* call(stateSwap, {
        expected: stored,
        key,
        scope,
        value: usedUp,
      }).pipe(Effect.orDie);
      if (!swapped) {
        return yield* refused(given.quote, "used");
      }
      return { ...found, approval };
    });

  /**
   * Forget quotes past their expiry, so the scope does not grow: at most `limit` quotes read per
   * run (500 unless given), so one run stays short however large the scope. Each run starts after
   * the last key the previous one read (kept under `sweep:cursor`, wrapping at the end), so over
   * enough runs every quote is read. The state worker lists keys without paging, so the key list
   * itself is read whole. Returns how many were forgotten.
   */
  const sweep = (limit = 500) =>
    Effect.gen(function* sweeping() {
      const now = yield* DateTime.now;
      const { keys } = yield* call(stateKeys, { scope }).pipe(Effect.orDie);
      const quoted = keys
        .filter((k) => k.startsWith("quote:"))
        .toSorted((a, b) => Number(a > b) - Number(a < b));
      const stored = yield* call(stateGet, { key: CURSOR, scope }).pipe(
        Effect.orDie
      );
      const after = Schema.decodeUnknownOption(Schema.String)(stored);
      const next = Option.match(after, {
        onNone: () => 0,
        onSome: (last) => quoted.findIndex((k) => k > last),
      });
      const start = Math.max(next, 0);
      const batch = [...quoted.slice(start), ...quoted.slice(0, start)].slice(
        0,
        limit
      );
      let gone = 0;
      for (const key of batch) {
        const value = yield* call(stateGet, { key, scope }).pipe(Effect.orDie);
        const found = Option.getOrUndefined(
          Schema.decodeUnknownOption(Offer)(value)
        );
        if (
          found !== undefined &&
          DateTime.isGreaterThan(now, DateTime.makeUnsafe(found.expires))
        ) {
          yield* call(stateTake, { key: keyOf(found.quote), scope }).pipe(
            Effect.orDie
          );
          gone += 1;
        }
      }
      const last = batch.at(-1);
      if (last !== undefined) {
        yield* call(stateSet, { key: CURSOR, scope, value: last }).pipe(
          Effect.orDie
        );
      }
      return gone;
    });

  return { offer, spend, sweep };
};

/** A quote store: `offer`, `spend` and `sweep`. */
export type QuoteStore<R = never> = ReturnType<typeof quotes<R>>;
