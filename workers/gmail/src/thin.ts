// Thin functions: one Gmail method each, its answer passed on in Google's own field names. The
// settings, send-as, client-side encryption, history and watch functions are built this way.
import { Effect, Schema } from "effect";
import type { FunctionSpec } from "iii-effect";
import { implement } from "iii-effect";
import type { ServiceCall } from "signalbox-connect/service";

import { service } from "./service.ts";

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

/** The path of an address or id, escaped. */
export const pathOf = (address: string) => encodeURIComponent(address);

/**
 * Implement `spec` as one request; Gmail's answer is decoded with `answer` (Google's shape) and
 * shaped by `shape`, or passed on as it is.
 */
export const thin = <
  I extends { readonly account?: string | undefined },
  O,
  A = O,
>(
  spec: FunctionSpec<I, O, Failure>,
  request: (input: I) => Omit<ServiceCall, "account">,
  answer: Schema.Codec<A, unknown>,
  shape: (answer: A, input: I) => O
) =>
  implement(spec, (input) =>
    service.send({ ...request(input), account: input.account }).pipe(
      service.as(answer),
      Effect.map((decoded) => shape(decoded, input))
    )
  );

/** The answer as Google gave it, when the output is Google's own shape. */
export const asIs = <O>(answer: O): O => answer;

/** An empty answer (a delete) as `{ ok: true }`. */
export const Done = Schema.Struct({ done: Schema.Literal(true) });
export const done = () => ({ done: true as const });
