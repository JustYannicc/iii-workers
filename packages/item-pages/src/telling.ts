// Whether a write is worth telling the pages of: one that changed something, or of which nobody knows
// whether it did. One the service refused changed nothing, and is told to nobody.
import {
  AccountNotFound,
  ServiceRefused,
  SignInRequired,
} from "connect/service";
import { Effect } from "effect";

/** The service refused it, and changed nothing. */
export const isRefusal = (status: number) => status >= 400 && status < 500;
/** Nothing happened for certain: it was refused, or never sent for want of a sign-in. */
const isNothing = (failure: Error) =>
  failure instanceof SignInRequired ||
  failure instanceof AccountNotFound ||
  (failure instanceof ServiceRefused && isRefusal(failure.status));

/** Tells of a request of which nobody knows whether it changed something there. */
export const tellingIfOpen =
  <R2>(tell: Effect.Effect<void, never, R2>) =>
  <A, E extends Error, R>(act: Effect.Effect<A, E, R>) =>
    act.pipe(
      Effect.tapError((failure) => (isNothing(failure) ? Effect.void : tell)),
      Effect.onInterrupt(() => tell)
    );

/** Tells of a request that changed something there, or may have. */
export const telling =
  <R2>(tell: Effect.Effect<void, never, R2>) =>
  <A, E extends Error, R>(act: Effect.Effect<A, E, R>) =>
    act.pipe(
      Effect.tap(() => tell),
      tellingIfOpen(tell)
    );
