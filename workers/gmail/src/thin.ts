import type { ServiceCall } from "connect/service";
// Thin functions: one Gmail method each, its answer passed on in Google's own field names. The
// settings, send-as, client-side encryption, history and watch functions are built this way.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import type { WriteFailure } from "./asks.ts";
import { service } from "./service.ts";
import { takesAll } from "./takes.ts";

/** What any Gmail function can fail with. */
type Failure = typeof service.Failure.Type;

/** An address that goes into a path, such as a send-as address: no slash, nothing to escape. */
export const AddressInPath = Schema.String.check(
  Schema.isPattern(/^[^\s/\\?#%]+@[^\s/\\?#%]+$/u)
).annotate({ description: "An email address, such as ada@example.com." });

/** An id Google makes that may hold more than letters and digits, but no slash, and not `.` or `..`. */
export const KeyInPath = Schema.String.check(
  Schema.isPattern(/^(?!\.{1,2}$)[^\s/\\?#%]+$/u)
).annotate({ description: "An id, as Gmail gave it." });

/**
 * Implement `spec` as one request; Gmail's answer is decoded with `answer` (Google's shape) and
 * turned into the output by `into`, or passed on as it is.
 */
export const thin = <
  I extends { readonly account?: string | undefined },
  O,
  A = O,
>(
  spec: FunctionSpec<I, O, Failure>,
  request: (input: I) => Omit<ServiceCall, "account">,
  answer: Schema.Codec<A, unknown>,
  into: (answer: A, input: I) => O
) =>
  implement(spec, (input) =>
    service.send({ ...request(input), account: input.account }).pipe(
      service.as(answer),
      Effect.map((decoded) => into(decoded, input))
    )
  );

type Request<I> = (input: I) => Omit<ServiceCall, "account">;
type WriteFails = typeof WriteFailure.Type;

/** The same for a write, which refuses a field it does not take. */
export const thinWrite = <
  I extends { readonly account?: string | undefined },
  O,
  A = O,
>(
  spec: FunctionSpec<I, O, WriteFails>,
  request: Request<I>,
  answer: Schema.Codec<A, unknown>,
  into: (answer: A, input: I) => O
) =>
  implement(spec, (input) =>
    takesAll(spec, input).pipe(
      Effect.andThen(
        service.send({ ...request(input), account: input.account })
      ),
      service.as(answer),
      Effect.map((decoded) => into(decoded, input))
    )
  );

/** A write that hands back what it replaces, which `look` reads just before the request is made of both. */
export const replacing = <
  I extends { readonly account?: string | undefined },
  O,
  A,
  B,
>(
  spec: FunctionSpec<I, O, WriteFails>,
  look: Request<I>,
  now: Schema.Codec<B, unknown>,
  request: (input: I, before: B) => ReturnType<Request<I>>,
  answer: Schema.Codec<A, unknown>,
  into: (answer: A, before: B, input: I) => O
) =>
  implement(spec, (input) =>
    Effect.gen(function* replace() {
      yield* takesAll(spec, input);
      const { account } = input;
      const before = yield* service
        .send({ ...look(input), account })
        .pipe(service.as(now));
      const changed = yield* service
        .send({ ...request(input, before), account })
        .pipe(service.as(answer));
      return into(changed, before, input);
    })
  );

/** The answer as Google gave it, when the output is Google's own shape. */
export const asIs = <O>(answer: O): O => answer;

/** An empty answer (a delete) as `{ ok: true }`. */
export const Done = Schema.Struct({ done: Schema.Literal(true) });
export const done = () => ({ done: true as const });
