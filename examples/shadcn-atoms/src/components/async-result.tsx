// Shows an Effect AsyncResult with shadcn's own parts: a Skeleton before the first value, an
// Alert with the failure's message, and the value through `children` once there is one. While a
// value is read again (`waiting`), the last one stays shown, as iii-effect-ui's `query` intends.
// The item `async-result` in this example's shadcn registry (registry/), which is not published.
import { Cause } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";

/** The message a person reads for a failure: the error's own message, else its tag. */
export const failureMessage = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause);
  if (typeof error === "object" && error !== null) {
    if (
      "message" in error &&
      typeof error.message === "string" &&
      error.message !== ""
    ) {
      return error.message;
    }
    if ("_tag" in error && typeof error._tag === "string") {
      return error._tag;
    }
  }
  return String(error);
};

export const AsyncResultView = <A, E>({
  result,
  children,
  failureTitle = "Something went wrong",
  skeletonClassName = "h-6 w-full",
}: {
  /** What a `query` or `action` atom holds. */
  readonly result: AsyncResult.AsyncResult<A, E>;
  /** Draws the value; `waiting` is true while it is read again. */
  readonly children: (value: A, waiting: boolean) => ReactNode;
  readonly failureTitle?: string;
  readonly skeletonClassName?: string;
}): ReactNode =>
  AsyncResult.match(result, {
    onFailure: (failure) => (
      <Alert variant="destructive">
        <AlertTitle>{failureTitle}</AlertTitle>
        <AlertDescription>{failureMessage(failure.cause)}</AlertDescription>
      </Alert>
    ),
    onInitial: () => (
      <Skeleton aria-busy="true" className={skeletonClassName} />
    ),
    onSuccess: (success): ReactNode => children(success.value, success.waiting),
  });
