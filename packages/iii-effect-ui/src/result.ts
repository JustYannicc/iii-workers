// Reading an atom's AsyncResult on a page, without React.
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";

/** The typed failure a result holds, if it failed with one: what a page words for the person. */
export const failureOf = <A, E>(
  result: AsyncResult.AsyncResult<A, E>
): E | undefined => Option.getOrUndefined(AsyncResult.error(result));
