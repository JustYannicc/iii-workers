// What a read last answered, and when, without React. A list stays shown while it is read again and
// when a later read fails.
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";

export const lastOf = <A, E>(
  result: AsyncResult.AsyncResult<A, E>
): { readonly at: Date; readonly value: A } | undefined => {
  const last = AsyncResult.isFailure(result)
    ? Option.getOrUndefined(result.previousSuccess)
    : result;
  return last !== undefined && AsyncResult.isSuccess(last)
    ? { at: new Date(last.timestamp), value: last.value }
    : undefined;
};
