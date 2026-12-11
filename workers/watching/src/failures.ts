// Connect's failures in the watching layer's words, written once for every service: a viewer
// over every service reads one shape, who must act (a sign-in link), what was refused, what
// could not be reached. It reads a failure by its tag and fields, so the layer does not depend on
// connect.
import { Effect } from "effect";

import { NotOffered, NotPossible, ServiceFailed } from "./shapes.ts";

/** What connect's failures carry, as far as the mapping reads them. */
export interface ConnectLike {
  readonly _tag: string;
  readonly message: string;
  readonly sign_in_url?: string;
  readonly status?: number;
}

const codes: Record<string, ServiceFailed["code"]> = {
  AccountNotFound: "account_not_found",
  ServiceUnavailable: "unavailable",
  SignInRequired: "sign_in_required",
};

/** A service's refusal by its status: a busy or broken service is not a refusal of the request. */
const refusalCode = (status: number): ServiceFailed["code"] => {
  if (status === 404) {
    return "not_found";
  }
  return status === 429 || status >= 500 ? "unavailable" : "refused";
};

/** One of connect's failures (SignInRequired, ServiceRefused, …) as ServiceFailed. */
export const asServiceFailed =
  (service: string) =>
  (failure: ConnectLike): ServiceFailed => {
    const refused = refusalCode(failure.status ?? 0);
    const code =
      failure._tag === "ServiceRefused"
        ? refused
        : (codes[failure._tag] ?? "unexpected");
    return new ServiceFailed({
      code,
      reason: failure.message,
      service,
      ...(failure.sign_in_url === undefined
        ? {}
        : { sign_in_url: failure.sign_in_url }),
    });
  };

/** A provider handler's failures: NotOffered, NotPossible and ServiceFailed as they are, the rest mapped. */
export const providerFailures =
  (service: string) =>
  <A, E extends ConnectLike, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError((failure) =>
        failure instanceof NotOffered ||
        failure instanceof NotPossible ||
        failure instanceof ServiceFailed
          ? failure
          : asServiceFailed(service)(failure)
      )
    );
