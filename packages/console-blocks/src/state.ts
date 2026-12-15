// An Effect atom's AsyncResult as a block's own state props. Every block takes `status`
// ('loading' or 'error') and `errorMessage`, and draws its skeleton or its "Couldn't load" in
// place; data it has is drawn as data, while it is read again too.
import type { BlockStateProps } from "console-blocks/blocks/block-state";
import * as AsyncResult from "effect/reactivity/AsyncResult";

/**
 * `status` and `errorMessage` for a block from `result`: loading before the first value, the
 * failure in words (one sentence for a person, `message` of the failure) once it fails, and
 * nothing once there is a value.
 */
export const blockState = <A, E>(
  result: AsyncResult.AsyncResult<A, E>,
  message: (failure: AsyncResult.Failure<A, E>) => string
): BlockStateProps => {
  if (AsyncResult.isInitial(result)) {
    return { status: "loading" };
  }
  if (AsyncResult.isFailure(result)) {
    return { errorMessage: message(result), status: "error" };
  }
  return {};
};
