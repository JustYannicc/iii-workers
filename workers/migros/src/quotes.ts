/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What spends money, and only once a person allowed exactly that. A function that spends (placing
// an order, changing one, moving it to a slot with another fee) first offers a quote: what will
// happen and for how much, kept in iii's state worker. The spending function takes that quote as
// its input, so the approval a person sees in iii's approval-gate shows exactly it.
//
// It runs only when the gate's own record of that call says a person allowed it: approval-gate
// keeps the record of a held call, with its arguments, until the call it released returns, and
// stamps the person's decision on it before releasing (see README, "Checkout spends money"). A
// record still waiting for the person, a call the gate never held (an allow rule, an "approve
// always" grant, a session in full mode, another worker calling directly) and a gate that does not
// stamp decisions are all refused. The quote is then used up with a compare-and-set, once.
import { DateTime, Duration, Effect, Option, Schema } from "effect";
import { call, CurrentInvocation } from "iii-effect";

import { Changed, NotThroughApproval, QuoteGone } from "./contracts.ts";
import { listPending } from "./gate.ts";
import type { PendingRecord } from "./gate.ts";
import { settings } from "./settings.ts";
import { all, raw, remove, save, swap } from "./store.ts";

type Part = Changed["what"][number];

/**
 * A quote as kept: which function may use it, for which account, until when, what the person
 * approves (`shown`, as encoded), and what only the worker needs (`kept`, such as the cart's id
 * and a fingerprint of the payment method, never the method itself).
 */
export const Offer = Schema.Struct({
  account: Schema.optionalKey(Schema.String),
  expires: Schema.String,
  function: Schema.String,
  kept: Schema.Record(Schema.String, Schema.String),
  shown: Schema.Record(Schema.String, Schema.Unknown),
  total: Schema.Int,
  type: Schema.Literal("offer"),
  used: Schema.Boolean,
});
export type Offer = typeof Offer.Type;

export const keyOf = (quote: string) => `offer:${quote}`;

/** Keep a new quote; its id and expiry go back to the caller. */
export const offer = (input: {
  readonly account: string | undefined;
  readonly function: string;
  readonly shown: Readonly<Record<string, unknown>>;
  readonly kept?: Readonly<Record<string, string>>;
  readonly total: number;
}) =>
  Effect.gen(function* offering() {
    const { quoteMinutes } = yield* settings.get;
    const now = yield* DateTime.now;
    const expires = DateTime.formatIso(
      DateTime.addDuration(now, Duration.minutes(quoteMinutes))
    );
    const quote = crypto.randomUUID();
    yield* save(keyOf(quote), Offer, {
      ...(input.account === undefined ? {} : { account: input.account }),
      expires,
      function: input.function,
      kept: { ...input.kept },
      shown: { ...input.shown, quote },
      total: input.total,
      type: "offer",
      used: false,
    });
    return { expires, quote };
  });

/** The harness names its session on every call an agent makes. */
const sessionOfCall = Effect.gen(function* sessionOf() {
  const invocation = yield* CurrentInvocation;
  const metadata: unknown = invocation?.metadata;
  const session: unknown =
    typeof metadata === "object" && metadata !== null
      ? Object.entries(metadata).find(
          ([key]) => key === "__harness_session"
        )?.[1]
      : undefined;
  return typeof session === "string" && session !== "" ? session : undefined;
});

const Asked = Schema.Struct({ quote: Schema.String, total: Schema.Int });

/** A person allowed this very call: this function, quote and total, in this session. */
const allowed = (
  record: PendingRecord,
  session: string,
  functionId: string,
  quote: { readonly quote: string; readonly total: number }
) => {
  const asked = Schema.decodeUnknownOption(Asked)(record.arguments_excerpt);
  return (
    record.session_id === session &&
    record.function_id === functionId &&
    record.decision?.outcome === "allow" &&
    Option.isSome(asked) &&
    asked.value.quote === quote.quote &&
    asked.value.total === quote.total
  );
};

/** Refuse unless approval-gate's record says a person allowed this very call. */
export const approvedByPerson = (
  functionId: string,
  quote: { readonly quote: string; readonly total: number }
) =>
  Effect.gen(function* approved() {
    const refused = new NotThroughApproval({ quote: quote.quote });
    const session = yield* sessionOfCall;
    if (session === undefined) {
      return yield* refused;
    }
    // The gate not running is a refusal too: nothing would have asked the person.
    const { pending } = yield* call(listPending, {
      limit: 500,
      session_id: session,
    }).pipe(Effect.mapError(() => refused));
    if (
      !pending.some((record) => allowed(record, session, functionId, quote))
    ) {
      return yield* refused;
    }
    return session;
  });

/** JSON with object keys sorted, so two equal values compare equal whatever order they came in. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, child: unknown) =>
    typeof child === "object" && child !== null && !Array.isArray(child)
      ? Object.fromEntries(
          Object.entries(child).toSorted(([a], [b]) => a.localeCompare(b))
        )
      : child
  );

/** Which parts of what was approved differ from what was offered, by the caller's names. */
const changedParts = (
  given: Readonly<Record<string, unknown>>,
  shown: Readonly<Record<string, unknown>>,
  parts: Readonly<Record<string, Part>>
) => {
  const what = new Set<Part>();
  for (const [key, part] of Object.entries(parts)) {
    if (canonical(given[key]) !== canonical(shown[key])) {
      what.add(part);
    }
  }
  return [...what];
};

/**
 * Spend a quote: a person allowed this call, the quote is the one offered to this function and
 * account, unchanged, unused and unexpired, and it is used up now. The swap expects exactly what
 * was read, unused, so of two calls with one quote only the first gets it.
 */
export const spend = (
  functionId: string,
  given: {
    readonly account?: string | undefined;
    readonly quote: string;
    readonly total: number;
  },
  shown: Readonly<Record<string, unknown>>,
  parts: Readonly<Record<string, Part>>
) =>
  Effect.gen(function* spending() {
    yield* approvedByPerson(functionId, given);
    const key = keyOf(given.quote);
    const stored = yield* raw(key);
    const found = Option.getOrUndefined(
      Schema.decodeUnknownOption(Offer)(stored)
    );
    if (
      found === undefined ||
      found.function !== functionId ||
      found.account !== given.account
    ) {
      return yield* new QuoteGone({ quote: given.quote, why: "unknown" });
    }
    if (found.used) {
      return yield* new QuoteGone({ quote: given.quote, why: "used" });
    }
    if (
      DateTime.isGreaterThan(
        yield* DateTime.now,
        DateTime.makeUnsafe(found.expires)
      )
    ) {
      return yield* new QuoteGone({ quote: given.quote, why: "expired" });
    }
    const edited = changedParts(shown, found.shown, parts);
    if (edited.length > 0) {
      return yield* new Changed({
        detail: "the quote given is not the one that was offered",
        what: edited,
      });
    }
    const usedUp = Schema.encodeSync(Offer)({ ...found, used: true });
    if (!(yield* swap(key, stored, usedUp))) {
      return yield* new QuoteGone({ quote: given.quote, why: "used" });
    }
    return found;
  });

/** Forget quotes past their expiry, so the scope does not grow. */
export const sweepQuotes = Effect.gen(function* sweeping() {
  const now = yield* DateTime.now;
  for (const kept of yield* all(Offer)) {
    if (DateTime.isGreaterThan(now, DateTime.makeUnsafe(kept.expires))) {
      const { quote } = kept.shown;
      if (typeof quote === "string") {
        yield* remove(keyOf(quote));
      }
    }
  }
});
